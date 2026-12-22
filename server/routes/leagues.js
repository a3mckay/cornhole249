const express = require('express');
const path = require('path');
const fs = require('fs');
const multer = require('multer');
const { randomBytes } = require('crypto');
const router = express.Router();

// ── League field visibility ──────────────────────────────────────────────────
// League rows carry secrets that used to be returned to anyone (even signed
// out) via GET /:slug: the private invite token, the instant-join short code,
// and Stripe billing ids. Visibility now follows the viewer's role:
//   owner/admin (or site admin) → everything
//   member                      → + short_code (to show the Scan to Join QR)
//   anyone else                 → neither
const MANAGER_ONLY_FIELDS = ['invite_token', 'invite_token_expires_at', 'plan_override_reason', 'join_code'];
function redactLeague(league, { role = null, isSiteAdmin = false } = {}) {
  const isManager = isSiteAdmin || ['owner', 'admin'].includes(role);
  const isMember = isManager || !!role;
  const out = { ...league };
  if (!isManager) {
    for (const k of MANAGER_ONLY_FIELDS) delete out[k];
    for (const k of Object.keys(out)) if (k.startsWith('stripe_')) delete out[k];
  }
  if (!isMember) delete out.short_code;
  return out;
}
/** A stored game as this league plays it, for the client's registry. */
const sportConfig = (league) => (isStoredSport(league.sport) ? { sport_config: leagueSport(league) } : {});
const { getDb, sql } = require('../db');
const { requireAuth } = require('../middleware/auth');
const { isPro, hasVenuePlan, leagueHasProAccess, isLeagueAtFreeCap, FREE_MEMBER_CAP } = require('../lib/plan');
const { leaguePreview } = require('../lib/leaguePreview');
const { sendJoinRequestEmail, sendJoinApprovedEmail, sendJoinDeniedEmail } = require('../lib/email');
const { isLiveSport, DEFAULT_SPORT, leagueSport, isStoredSport, storedDefinition } = require('../lib/sports');
const { cleanSettings, cleanHouseRules } = require('../lib/gameDefs');
const { recomputeAllSportRatings } = require('../lib/sportRatings');
const { mergePlayers, recomputeOfficialRatings, isPlaceholder, leagueFootprint } = require('../lib/mergePlayers');

// ── Logo upload (multer) ─────────────────────────────────────────────────────
const UPLOADS_DIR = process.env.UPLOADS_DIR || '/uploads';
const LOGOS_DIR = path.join(UPLOADS_DIR, 'logos');

// Ensure logos directory exists at startup
try { fs.mkdirSync(LOGOS_DIR, { recursive: true }); } catch (_) {}

const logoStorage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, LOGOS_DIR),
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase().replace(/[^.a-z0-9]/g, '') || '.jpg';
    cb(null, `${req.params.slug}${ext}`);
  },
});
const logoUpload = multer({
  storage: logoStorage,
  limits: { fileSize: 2 * 1024 * 1024 }, // 2 MB
  fileFilter: (_req, file, cb) => {
    if (/^image\/(jpeg|png|gif|webp|svg\+xml)$/.test(file.mimetype)) cb(null, true);
    else cb(new Error('Only image files are allowed'));
  },
});

const FREE_LEAGUE_OWNER_CAP = 2;
const SUPERADMIN_COMP_REASON = 'Superadmin-owned league (auto-comp)';
const SHORT_CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O/1/I/L

async function generateUniqueShortCode(db) {
  let code, attempts = 0;
  do {
    code = Array.from({ length: 6 }, () => SHORT_CODE_CHARS[Math.floor(Math.random() * SHORT_CODE_CHARS.length)]).join('');
    const { rows } = await sql`SELECT id FROM leagues WHERE short_code = ${code}`.execute(db);
    if (!rows.length) return code;
  } while (++attempts < 20);
  return code; // last attempt, collision extremely unlikely
}

function slugify(name) {
  return name
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function randomSuffix() {
  return Math.random().toString(36).slice(2, 6);
}

// GET /api/leagues — browse public leagues (search/discover)
router.get('/', async (req, res) => {
  try {
    const db = getDb();
    const { q = '', page = 1, limit = 20 } = req.query;
    const offset = (parseInt(page) - 1) * parseInt(limit);
    const search = `%${q.trim().toLowerCase()}%`;

    const { rows } = await sql`
      SELECT l.id, l.slug, l.name, l.tagline, l.is_public, l.plan, l.theme_json,
        (SELECT COUNT(*) FROM league_memberships WHERE league_id = l.id) AS member_count
      FROM leagues l
      WHERE l.is_public = TRUE
        AND (${q.trim() === ''} OR LOWER(l.name) LIKE ${search} OR LOWER(COALESCE(l.tagline, '')) LIKE ${search})
      ORDER BY member_count DESC, l.name
      LIMIT ${parseInt(limit)} OFFSET ${offset}
    `.execute(db);

    const { rows: countRows } = await sql`
      SELECT COUNT(*) as c FROM leagues
      WHERE is_public = TRUE
        AND (${q.trim() === ''} OR LOWER(name) LIKE ${search} OR LOWER(COALESCE(tagline, '')) LIKE ${search})
    `.execute(db);

    res.json({
      leagues: rows.map((r) => ({ ...r, member_count: parseInt(r.member_count) || 0 })),
      total: parseInt(countRows[0].c) || 0,
      page: parseInt(page),
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// GET /api/leagues/mine — leagues where the current user is a member
router.get('/mine', requireAuth, async (req, res) => {
  try {
    const db = getDb();
    const { rows } = await sql`
      SELECT l.*, lm.role, lm.frozen_at,
        CASE WHEN lm.role IN ('owner', 'admin') THEN
          (SELECT COUNT(*) FROM join_requests jr WHERE jr.league_id = l.id AND jr.status = 'pending')
        ELSE 0 END AS pending_requests_count
      FROM leagues l
      JOIN league_memberships lm ON lm.league_id = l.id AND lm.user_id = ${req.session.userId}
      ORDER BY l.name
    `.execute(db);
    res.json(rows.map(r => ({
      ...redactLeague(r, { role: r.role, isSiteAdmin: !!req.session?.isAdmin }),
      pending_requests_count: parseInt(r.pending_requests_count) || 0,
    })));
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// GET /api/leagues/:slug — public league info
router.get('/:slug', async (req, res) => {
  try {
    const db = getDb();
    const { rows: leagueRows } = await sql`
      SELECT l.*,
        (SELECT COUNT(*) FROM league_memberships WHERE league_id = l.id) as member_count
      FROM leagues l
      WHERE l.slug = ${req.params.slug}
    `.execute(db);
    const league = leagueRows[0];
    if (!league) return res.status(404).json({ error: 'League not found' });

    // Fetch an active join code if the requester is an owner/admin
    let joinCode = null;
    let viewerRole = null;
    if (req.session?.userId) {
      const { rows: memberRows } = await sql`
        SELECT role FROM league_memberships
        WHERE league_id = ${league.id} AND user_id = ${req.session.userId}
      `.execute(db);
      viewerRole = memberRows[0]?.role || null;
      if (memberRows[0] && ['owner', 'admin'].includes(memberRows[0].role)) {
        const { rows: codeRows } = await sql`
          SELECT code FROM join_codes
          WHERE league_id = ${league.id} AND used_by IS NULL
          LIMIT 1
        `.execute(db);
        joinCode = codeRows[0]?.code || null;
      }
    }

    // Check if the logged-in user has a pending join request
    let userPendingRequest = false;
    if (req.session?.userId) {
      const { rows: reqRows } = await sql`
        SELECT 1 FROM join_requests
        WHERE league_id = ${league.id} AND user_id = ${req.session.userId} AND status = 'pending'
      `.execute(db);
      userPendingRequest = reqRows.length > 0;
    }

    res.json({
      ...redactLeague(league, { role: viewerRole, isSiteAdmin: !!req.session?.isAdmin }),
      ...sportConfig(league),
      member_count: parseInt(league.member_count),
      // join_code is only ever looked up for owners/admins (null otherwise).
      join_code: joinCode,
      user_pending_request: userPendingRequest,
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// POST /api/leagues — create a new league
router.post('/', requireAuth, async (req, res) => {
  try {
    const db = getDb();
    const userId = req.session.userId;

    // League cap: a free account may own up to FREE_LEAGUE_OWNER_CAP leagues.
    // Paying customers — anyone who owns at least one Pro league, or holds a
    // Venue plan — get unlimited leagues.
    const ownedLeagues = await db
      .selectFrom('league_memberships')
      .innerJoin('leagues', 'leagues.id', 'league_memberships.league_id')
      .select([
        'leagues.plan', 'leagues.plan_override',
        'leagues.stripe_subscription_id', 'leagues.stripe_current_period_end',
      ])
      .where('league_memberships.user_id', '=', userId)
      .where('league_memberships.role', '=', 'owner')
      .execute();

    if (ownedLeagues.length >= FREE_LEAGUE_OWNER_CAP) {
      const ownsProLeague = ownedLeagues.some((l) => isPro(l));
      const me = await db
        .selectFrom('users')
        .select(['is_admin', 'venue_plan', 'venue_stripe_subscription_id', 'venue_stripe_period_end'])
        .where('id', '=', userId)
        .executeTakeFirst();

      if (!ownsProLeague && !hasVenuePlan(me) && Number(me?.is_admin) !== 1) {
        return res.status(403).json({
          error: `Free accounts can create up to ${FREE_LEAGUE_OWNER_CAP} leagues. Upgrade any league to Pro to create unlimited leagues.`,
          upgrade: true,
        });
      }
    }

    const { name, is_public = true, rules = 'hamilton', tagline, sport = DEFAULT_SPORT } = req.body;
    if (!name || !name.trim()) return res.status(400).json({ error: 'League name required' });

    // Validate sport against the LIVE registry (not the broader DB CHECK list),
    // so a league can't be created for a sport that has no game support yet.
    if (!isLiveSport(sport)) {
      return res.status(400).json({ error: 'Unsupported sport' });
    }

    // Build a unique slug
    let base = slugify(name.trim()) || 'league';
    let slug = base;
    const { rows: existing } = await sql`SELECT id FROM leagues WHERE slug = ${slug}`.execute(db);
    if (existing.length) {
      slug = `${base}-${randomSuffix()}`;
      // Retry once more on the unlikely collision
      const { rows: existing2 } = await sql`SELECT id FROM leagues WHERE slug = ${slug}`.execute(db);
      if (existing2.length) slug = `${base}-${randomSuffix()}`;
    }

    const shortCode = await generateUniqueShortCode(db);

    // Superadmin-created leagues are comped to Pro (see migration 026)
    const compPro = !!req.session.isAdmin;
    const league = await db
      .insertInto('leagues')
      .values({
        name: name.trim(), slug, is_public: is_public ? 1 : 0, rules, tagline: tagline?.trim() || null, short_code: shortCode, sport,
        ...(compPro && { plan_override: 'pro', plan_override_reason: SUPERADMIN_COMP_REASON }),
      })
      .returningAll()
      .executeTakeFirstOrThrow();

    if (compPro) {
      await db
        .insertInto('plan_override_audit')
        .values({ league_id: league.id, changed_by_user_id: userId, from_plan: league.plan, to_plan: 'pro', reason: SUPERADMIN_COMP_REASON })
        .execute();
    }

    // Make creator the owner
    await db
      .insertInto('league_memberships')
      .values({ league_id: league.id, user_id: userId, role: 'owner' })
      .onConflict((oc) => oc.columns(['league_id', 'user_id']).doNothing())
      .execute();

    // Generate a join code (legacy backward compat)
    const code = generateJoinCode();
    await db
      .insertInto('join_codes')
      .values({ code, league_id: league.id, created_by: userId })
      .execute();

    // For private leagues, also generate a stable invite token
    let inviteToken = null;
    if (!is_public) {
      inviteToken = generateInviteToken();
      const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
      await db
        .updateTable('leagues')
        .set({ invite_token: inviteToken, invite_token_expires_at: expiresAt })
        .where('id', '=', league.id)
        .execute();
    }

    res.status(201).json({ league, joinCode: code, inviteToken });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// PATCH /api/leagues/:slug — update league settings (owner/admin only)
router.patch('/:slug', requireAuth, async (req, res) => {
  try {
    const db = getDb();
    const { rows: leagueRows } = await sql`SELECT * FROM leagues WHERE slug = ${req.params.slug}`.execute(db);
    const league = leagueRows[0];
    if (!league) return res.status(404).json({ error: 'League not found' });

    // Check requester is owner or admin
    const { rows: memberRows } = await sql`
      SELECT role FROM league_memberships
      WHERE league_id = ${league.id} AND user_id = ${req.session.userId}
    `.execute(db);
    if (!memberRows[0] || !['owner', 'admin'].includes(memberRows[0].role)) {
      return res.status(403).json({ error: 'Owner or admin role required' });
    }

    const hasPro = await leagueHasProAccess(db, league.id);

    const {
      name, is_public, rules, use_case, tagline, custom_rules_json, theme_json,
      score_submit_policy, tournament_create_policy,
      score_submit_allowed_ids, tournament_create_allowed_ids,
      score_verify_mode, race_to_target, house_rules_json, sport_settings_json,
    } = req.body;
    const updates = {};
    if (name !== undefined) {
      if (!name.trim()) return res.status(400).json({ error: 'Name cannot be empty' });
      updates.name = name.trim();
    }
    if (is_public !== undefined) updates.is_public = is_public ? 1 : 0;
    if (rules !== undefined) {
      if (rules === 'custom' && !hasPro) {
        return res.status(403).json({ error: 'Custom rules require a Pro plan', upgrade: true });
      }
      updates.rules = rules;
    }
    if (use_case !== undefined) updates.use_case = use_case;
    if (tagline !== undefined) updates.tagline = tagline?.trim() || null;
    if (custom_rules_json !== undefined) {
      if (!hasPro) {
        return res.status(403).json({ error: 'Custom rules require a Pro plan', upgrade: true });
      }
      updates.custom_rules_json = custom_rules_json ? JSON.stringify(custom_rules_json) : null;
    }
    if (theme_json !== undefined) {
      if (!hasPro) {
        return res.status(403).json({ error: 'Custom theme requires a Pro plan', upgrade: true });
      }
      updates.theme_json = theme_json ? JSON.stringify(theme_json) : null;
    }
    const validSubmitPolicies = ['all_members', 'admins_only', 'select_players'];
    if (score_submit_policy !== undefined) {
      if (!validSubmitPolicies.includes(score_submit_policy)) return res.status(400).json({ error: 'Invalid score_submit_policy' });
      updates.score_submit_policy = score_submit_policy;
    }
    const validTournamentPolicies = ['admins_only', 'all_members', 'select_players'];
    if (tournament_create_policy !== undefined) {
      if (!validTournamentPolicies.includes(tournament_create_policy)) return res.status(400).json({ error: 'Invalid tournament_create_policy' });
      updates.tournament_create_policy = tournament_create_policy;
    }
    if (score_submit_allowed_ids !== undefined) {
      if (!Array.isArray(score_submit_allowed_ids)) return res.status(400).json({ error: 'score_submit_allowed_ids must be an array' });
      updates.score_submit_allowed_ids = JSON.stringify(score_submit_allowed_ids);
    }
    if (tournament_create_allowed_ids !== undefined) {
      if (!Array.isArray(tournament_create_allowed_ids)) return res.status(400).json({ error: 'tournament_create_allowed_ids must be an array' });
      updates.tournament_create_allowed_ids = JSON.stringify(tournament_create_allowed_ids);
    }
    const validVerifyModes = ['immediate', 'opponent_approve', 'both_submit'];
    if (score_verify_mode !== undefined) {
      if (!validVerifyModes.includes(score_verify_mode)) return res.status(400).json({ error: 'Invalid score_verify_mode' });
      updates.score_verify_mode = score_verify_mode;
    }
    // Race-to-N target: null/empty = off; otherwise an integer 1..99.
    if (race_to_target !== undefined) {
      if (race_to_target === null || race_to_target === '') {
        updates.race_to_target = null;
      } else {
        const n = parseInt(race_to_target, 10);
        if (!Number.isInteger(n) || n < 1 || n > 99) {
          return res.status(400).json({ error: 'race_to_target must be an integer between 1 and 99, or null' });
        }
        updates.race_to_target = n;
      }
    }

    // A stored game's settings (formats, game length). Only affects new games:
    // each game keeps the settings it was logged under. null = the defaults.
    if (sport_settings_json !== undefined) {
      const def = storedDefinition(league.sport);
      if (!def) return res.status(400).json({ error: "This sport doesn't have game settings" });
      if (sport_settings_json === null) {
        updates.sport_settings_json = null;
      } else {
        const { settings, error } = cleanSettings(def, sport_settings_json);
        if (error) return res.status(400).json({ error });
        updates.sport_settings_json = JSON.stringify(settings);
      }
    }

    // House rules: { stick_the_dealer: true, … } — known keys, booleans
    // only, and only for sports that have house rules. null clears them.
    if (house_rules_json !== undefined) {
      const storedHouseRules = storedDefinition(league.sport)?.houseRules;
      if (league.sport !== 'euchre' && !storedHouseRules?.length) {
        return res.status(400).json({ error: "This sport doesn't have house rules" });
      }
      if (house_rules_json === null) {
        updates.house_rules_json = null;
      } else {
        const known = storedHouseRules ? storedHouseRules.map((h) => h.key) : require('../lib/euchre').HOUSE_RULE_KEYS;
        const { rules: clean, error } = cleanHouseRules(known, house_rules_json);
        if (error) return res.status(400).json({ error });
        updates.house_rules_json = JSON.stringify(clean);
      }
    }

    if (!Object.keys(updates).length) return res.status(400).json({ error: 'No fields to update' });

    const updated = await db
      .updateTable('leagues')
      .set(updates)
      .where('id', '=', league.id)
      .returningAll()
      .executeTakeFirstOrThrow();

    res.json({ ...updated, ...sportConfig(updated) });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ── Logo upload ──────────────────────────────────────────────────────────────

// POST /api/leagues/:slug/logo — upload league logo (Pro only, owner/admin)
router.post('/:slug/logo', requireAuth, logoUpload.single('logo'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'No file uploaded' });

    const db = getDb();
    const { rows: leagueRows } = await sql`SELECT * FROM leagues WHERE slug = ${req.params.slug}`.execute(db);
    const league = leagueRows[0];
    if (!league) return res.status(404).json({ error: 'League not found' });

    const { rows: memberRows } = await sql`
      SELECT role FROM league_memberships WHERE league_id = ${league.id} AND user_id = ${req.session.userId}
    `.execute(db);
    if (!memberRows[0] || !['owner', 'admin'].includes(memberRows[0].role)) {
      return res.status(403).json({ error: 'Owner or admin role required' });
    }
    if (!(await leagueHasProAccess(db, league.id))) {
      return res.status(403).json({ error: 'Custom theme requires a Pro plan', upgrade: true });
    }

    // Update theme_json with the logo_path, preserving other theme fields
    const existing = league.theme_json || {};
    const logoPath = `/logos/${path.basename(req.file.filename)}`;
    const updated = await db
      .updateTable('leagues')
      .set({ theme_json: JSON.stringify({ ...existing, logo_path: logoPath }) })
      .where('id', '=', league.id)
      .returningAll()
      .executeTakeFirstOrThrow();

    res.json({ logo_path: logoPath, league: updated });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// DELETE /api/leagues/:slug/logo — remove league logo (Pro only, owner/admin)
router.delete('/:slug/logo', requireAuth, async (req, res) => {
  try {
    const db = getDb();
    const { rows: leagueRows } = await sql`SELECT * FROM leagues WHERE slug = ${req.params.slug}`.execute(db);
    const league = leagueRows[0];
    if (!league) return res.status(404).json({ error: 'League not found' });

    const { rows: memberRows } = await sql`
      SELECT role FROM league_memberships WHERE league_id = ${league.id} AND user_id = ${req.session.userId}
    `.execute(db);
    if (!memberRows[0] || !['owner', 'admin'].includes(memberRows[0].role)) {
      return res.status(403).json({ error: 'Owner or admin role required' });
    }

    // Remove logo file if it exists
    const existing = league.theme_json || {};
    if (existing.logo_path) {
      const filePath = path.join(UPLOADS_DIR, existing.logo_path);
      try { fs.unlinkSync(filePath); } catch (_) {}
    }

    const { logo_path: _removed, ...rest } = existing;
    const updated = await db
      .updateTable('leagues')
      .set({ theme_json: Object.keys(rest).length ? JSON.stringify(rest) : null })
      .where('id', '=', league.id)
      .returningAll()
      .executeTakeFirstOrThrow();

    res.json({ ok: true, league: updated });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ── Public join page ─────────────────────────────────────────────────────────

// GET /api/leagues/:slug/join-info — rich preview for the public join request page
router.get('/:slug/join-info', async (req, res) => {
  try {
    const db = getDb();
    const { rows } = await sql`SELECT id, is_public FROM leagues WHERE slug = ${req.params.slug}`.execute(db);
    if (!rows[0]) return res.status(404).json({ error: 'League not found' });
    if (!rows[0].is_public) return res.status(403).json({ error: 'This league is private' });

    const preview = await leaguePreview(db, rows[0].id);

    // If requester is logged in, check membership and any pending request
    let alreadyMember = false;
    let pendingRequest = false;
    if (req.session?.userId) {
      const { rows: memRows } = await sql`
        SELECT 1 FROM league_memberships
        WHERE league_id = ${rows[0].id} AND user_id = ${req.session.userId}
      `.execute(db);
      alreadyMember = memRows.length > 0;

      if (!alreadyMember) {
        const { rows: reqRows } = await sql`
          SELECT status FROM join_requests
          WHERE league_id = ${rows[0].id} AND user_id = ${req.session.userId}
        `.execute(db);
        pendingRequest = reqRows[0]?.status === 'pending';
      }
    }

    res.json({ ...preview, already_member: alreadyMember, pending_request: pendingRequest });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// POST /api/leagues/:slug/join-requests — submit a request to join a public league
router.post('/:slug/join-requests', requireAuth, async (req, res) => {
  try {
    const db = getDb();
    const { rows } = await sql`
      SELECT id, is_public, plan, name, slug FROM leagues WHERE slug = ${req.params.slug}
    `.execute(db);
    const league = rows[0];
    if (!league) return res.status(404).json({ error: 'League not found' });
    if (!league.is_public) return res.status(403).json({ error: 'This league is private — you need an invite link to join' });

    // Already a member?
    const { rows: memRows } = await sql`
      SELECT 1 FROM league_memberships
      WHERE league_id = ${league.id} AND user_id = ${req.session.userId}
    `.execute(db);
    if (memRows.length > 0) return res.status(409).json({ error: 'You are already a member of this league' });

    const { message } = req.body;

    await db
      .insertInto('join_requests')
      .values({
        league_id: league.id,
        user_id: req.session.userId,
        status: 'pending',
        message: message?.trim() || null,
      })
      .onConflict((oc) => oc.columns(['league_id', 'user_id']).doNothing())
      .execute();

    // Notify league owners/admins — fire-and-forget, don't block the response
    (async () => {
      try {
        const [{ rows: admins }, { rows: requesterRows }] = await Promise.all([
          sql`
            SELECT u.email, u.display_name
            FROM league_memberships lm
            JOIN users u ON u.id = lm.user_id
            WHERE lm.league_id = ${league.id}
              AND lm.role IN ('owner', 'admin')
              AND u.email IS NOT NULL
          `.execute(db),
          sql`SELECT display_name FROM users WHERE id = ${req.session.userId}`.execute(db),
        ]);
        const joinerName = requesterRows[0]?.display_name || 'Someone';
        const reviewUrl = `${(process.env.APP_URL || 'http://localhost:5173').replace(/\/$/, '')}/l/${league.slug}/settings`;
        await Promise.all(
          admins.map((admin) =>
            sendJoinRequestEmail({
              to: admin.email,
              adminName: admin.display_name,
              leagueName: league.name,
              joinerName,
              reviewUrl,
            })
          )
        );
      } catch (err) {
        console.error('[Email] join request notification failed:', err);
      }
    })();

    res.status(201).json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ── Member management ────────────────────────────────────────────────────────

// GET /api/leagues/:slug/members — list members with user info (owner/admin only)
router.get('/:slug/members', requireAuth, async (req, res) => {
  try {
    const db = getDb();
    const { rows: leagueRows } = await sql`SELECT id FROM leagues WHERE slug = ${req.params.slug}`.execute(db);
    const league = leagueRows[0];
    if (!league) return res.status(404).json({ error: 'League not found' });

    // Must be owner or admin
    const { rows: memberRows } = await sql`
      SELECT role FROM league_memberships
      WHERE league_id = ${league.id} AND user_id = ${req.session.userId}
    `.execute(db);
    if (!memberRows[0] || !['owner', 'admin'].includes(memberRows[0].role)) {
      return res.status(403).json({ error: 'Owner or admin role required' });
    }

    const { rows } = await sql`
      SELECT u.id, u.display_name, u.nickname, u.avatar_url, u.email, lm.role, lm.joined_at, lm.frozen_at,
        CASE WHEN u.email IS NOT NULL OR u.google_id IS NOT NULL OR u.password_hash IS NOT NULL THEN 1 ELSE 0 END AS has_login
      FROM league_memberships lm
      JOIN users u ON u.id = lm.user_id
      WHERE lm.league_id = ${league.id}
      ORDER BY CASE lm.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END, u.display_name
    `.execute(db);
    res.json(rows);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// DELETE /api/leagues/:slug/members/:userId — remove a member
router.delete('/:slug/members/:userId', requireAuth, async (req, res) => {
  try {
    const db = getDb();
    const { rows: leagueRows } = await sql`SELECT id FROM leagues WHERE slug = ${req.params.slug}`.execute(db);
    const league = leagueRows[0];
    if (!league) return res.status(404).json({ error: 'League not found' });

    // Requester must be owner or admin
    const { rows: requesterRows } = await sql`
      SELECT role FROM league_memberships
      WHERE league_id = ${league.id} AND user_id = ${req.session.userId}
    `.execute(db);
    if (!requesterRows[0] || !['owner', 'admin'].includes(requesterRows[0].role)) {
      return res.status(403).json({ error: 'Owner or admin role required' });
    }

    const targetId = parseInt(req.params.userId);

    // Cannot remove the owner
    const { rows: targetRows } = await sql`
      SELECT role FROM league_memberships
      WHERE league_id = ${league.id} AND user_id = ${targetId}
    `.execute(db);
    if (!targetRows[0]) return res.status(404).json({ error: 'Member not found' });
    if (targetRows[0].role === 'owner') return res.status(403).json({ error: 'Cannot remove the league owner' });

    await db
      .deleteFrom('league_memberships')
      .where('league_id', '=', league.id)
      .where('user_id', '=', targetId)
      .execute();
    // Off this league's team rosters too. Games they played stay as they are.
    await sql`
      DELETE FROM league_team_members WHERE user_id = ${targetId}
        AND team_id IN (SELECT id FROM league_teams WHERE league_id = ${league.id})
    `.execute(db);

    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// PATCH /api/leagues/:slug/members/:userId — change member role (owner only)
router.patch('/:slug/members/:userId', requireAuth, async (req, res) => {
  try {
    const db = getDb();
    const { rows: leagueRows } = await sql`SELECT id FROM leagues WHERE slug = ${req.params.slug}`.execute(db);
    const league = leagueRows[0];
    if (!league) return res.status(404).json({ error: 'League not found' });

    const { rows: requesterRows } = await sql`
      SELECT role FROM league_memberships WHERE league_id = ${league.id} AND user_id = ${req.session.userId}
    `.execute(db);
    if (!requesterRows[0] || requesterRows[0].role !== 'owner') {
      return res.status(403).json({ error: 'Only the league owner can change member roles' });
    }

    const targetId = parseInt(req.params.userId);
    const { role } = req.body;
    if (!['admin', 'player'].includes(role)) return res.status(400).json({ error: 'Role must be admin or player' });

    const { rows: targetRows } = await sql`
      SELECT role FROM league_memberships WHERE league_id = ${league.id} AND user_id = ${targetId}
    `.execute(db);
    if (!targetRows[0]) return res.status(404).json({ error: 'Member not found' });
    if (targetRows[0].role === 'owner') return res.status(403).json({ error: 'Cannot change the owner role' });

    await db.updateTable('league_memberships')
      .set({ role })
      .where('league_id', '=', league.id)
      .where('user_id', '=', targetId)
      .execute();

    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ── Add an existing player ───────────────────────────────────────────────────
// Adding someone by name (members/stub below) always creates a NEW account, so
// a person who already plays in another league ends up split across two
// accounts and their House never combines them. These endpoints let an
// owner/admin add the person's real account instead, so the league lands in
// their House automatically.
//
// Candidates are limited to people in leagues where the requester is already
// owner/admin — rosters they can already see via GET /:slug/members.

/** Requester's league + role, or an error response already sent. */
async function requireManager(db, req, res) {
  const { rows: leagueRows } = await sql`SELECT id FROM leagues WHERE slug = ${req.params.slug}`.execute(db);
  const league = leagueRows[0];
  if (!league) { res.status(404).json({ error: 'League not found' }); return null; }
  const { rows: memberRows } = await sql`
    SELECT role FROM league_memberships
    WHERE league_id = ${league.id} AND user_id = ${req.session.userId}
  `.execute(db);
  if (!memberRows[0] || !['owner', 'admin'].includes(memberRows[0].role)) {
    res.status(403).json({ error: 'Owner or admin role required' });
    return null;
  }
  return league;
}

/** People the requester manages elsewhere who aren't in `leagueId` yet. */
async function addableCandidates(db, requesterId, leagueId) {
  const { rows } = await sql`
    SELECT u.id, u.display_name, u.nickname, u.avatar_url, l.name AS league_name
    FROM league_memberships mine
    JOIN league_memberships theirs ON theirs.league_id = mine.league_id
    JOIN users u ON u.id = theirs.user_id
    JOIN leagues l ON l.id = theirs.league_id
    WHERE mine.user_id = ${requesterId}
      AND mine.role IN ('owner', 'admin')
      AND mine.league_id <> ${leagueId}
      AND theirs.user_id NOT IN (SELECT user_id FROM league_memberships WHERE league_id = ${leagueId})
    ORDER BY u.display_name, l.name
  `.execute(db);
  const byId = new Map();
  for (const r of rows) {
    if (!byId.has(r.id)) {
      byId.set(r.id, { id: r.id, display_name: r.display_name, nickname: r.nickname, avatar_url: r.avatar_url, leagues: [] });
    }
    byId.get(r.id).leagues.push(r.league_name);
  }
  return [...byId.values()];
}

// GET /api/leagues/:slug/members/candidates — existing players the requester can add
router.get('/:slug/members/candidates', requireAuth, async (req, res) => {
  try {
    const db = getDb();
    const league = await requireManager(db, req, res);
    if (!league) return;
    res.json(await addableCandidates(db, req.session.userId, league.id));
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// POST /api/leagues/:slug/members — add an existing player. Body: { user_id }
router.post('/:slug/members', requireAuth, async (req, res) => {
  try {
    const db = getDb();
    const league = await requireManager(db, req, res);
    if (!league) return;

    const userId = parseInt(req.body?.user_id, 10);
    if (!Number.isInteger(userId)) return res.status(400).json({ error: 'user_id required' });

    const candidates = await addableCandidates(db, req.session.userId, league.id);
    const candidate = candidates.find((c) => c.id === userId);
    if (!candidate) {
      return res.status(404).json({ error: "That player isn't in one of your other leagues, or is already a member." });
    }

    if (await isLeagueAtFreeCap(db, league.id)) {
      return res.status(403).json({ error: `Free plan is limited to ${FREE_MEMBER_CAP} players. Upgrade to add more.`, upgrade: true });
    }

    await db
      .insertInto('league_memberships')
      .values({ league_id: league.id, user_id: userId, role: 'player' })
      .onConflict((oc) => oc.columns(['league_id', 'user_id']).doNothing())
      .execute();

    // They're in now — close out any request to join they'd already sent, so it
    // doesn't linger in the admin queue or leave them looking "pending".
    await sql`
      UPDATE join_requests
      SET status = 'approved', reviewed_at = ${new Date().toISOString()}, reviewed_by = ${req.session.userId}
      WHERE league_id = ${league.id} AND user_id = ${userId} AND status = 'pending'
    `.execute(db);

    const { leagues: _l, ...member } = candidate;
    res.status(201).json({ member: { ...member, role: 'player' } });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// POST /api/leagues/:slug/members/merge — fold a duplicate placeholder into a real account.
// Body: { from_user_id, into_user_id }
//
// Fixes people who were added by name ("Add a new player manually") and later
// signed up themselves: their games sit on the placeholder while they log in
// as the real account. Everything moves to the real account (memberships in
// every league, games, achievements, comments, brackets), ratings are replayed,
// and the placeholder is deleted. Irreversible, so it's tightly scoped:
//   - requester is owner/admin of this league, and of every league the
//     placeholder has memberships or games in (superadmins exempt)
//   - both players are members of this league
//   - the source has no login (no email, Google or password) — a real
//     account can never be absorbed
router.post('/:slug/members/merge', requireAuth, async (req, res) => {
  try {
    const db = getDb();
    const league = await requireManager(db, req, res);
    if (!league) return;

    const fromId = parseInt(req.body?.from_user_id, 10);
    const intoId = parseInt(req.body?.into_user_id, 10);
    if (!Number.isInteger(fromId) || !Number.isInteger(intoId)) {
      return res.status(400).json({ error: 'from_user_id and into_user_id required' });
    }
    if (fromId === intoId) return res.status(400).json({ error: 'Pick two different players' });

    const { rows: both } = await sql`
      SELECT u.id, u.display_name, u.email, u.google_id, u.password_hash
      FROM league_memberships lm JOIN users u ON u.id = lm.user_id
      WHERE lm.league_id = ${league.id} AND lm.user_id IN (${fromId}, ${intoId})
    `.execute(db);
    const from = both.find((u) => u.id === fromId);
    const into = both.find((u) => u.id === intoId);
    if (!from || !into) return res.status(404).json({ error: 'Both players must be members of this league' });
    if (!isPlaceholder(from)) {
      return res.status(400).json({ error: `${from.display_name} has their own login, so they can't be merged away. Merge the account without a login into the one with it.` });
    }

    if (!req.session.isAdmin) {
      const footprint = await leagueFootprint(db, fromId);
      const { rows: managed } = await sql`
        SELECT league_id FROM league_memberships
        WHERE user_id = ${req.session.userId} AND role IN ('owner', 'admin')
      `.execute(db);
      const managedIds = new Set(managed.map((m) => m.league_id));
      if (footprint.some((id) => !managedIds.has(id))) {
        return res.status(403).json({ error: `${from.display_name} has games or memberships in a league you don't manage, so only that league's owner or a site admin can merge them.` });
      }
    }

    let moved;
    try {
      moved = await mergePlayers(db, { fromId, intoId });
    } catch (e) {
      if (e.status) return res.status(e.status).json({ error: e.message });
      throw e;
    }

    // Game history changed hands, so replay ratings. Non-fatal: the merge has
    // committed; ratings self-heal on the next logged game.
    try {
      await recomputeOfficialRatings(db);
    } catch (e) {
      console.warn('[MergePlayers] rating recompute failed (merge still succeeded):', e.message);
    }

    res.json({ ok: true, from: { id: fromId, display_name: from.display_name }, into: { id: intoId, display_name: into.display_name }, moved });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// POST /api/leagues/:slug/members/stub — admin creates a placeholder player (no auth) and gets a claim link
router.post('/:slug/members/stub', requireAuth, async (req, res) => {
  try {
    const db = getDb();
    const { rows: leagueRows } = await sql`SELECT id, slug, name FROM leagues WHERE slug = ${req.params.slug}`.execute(db);
    const league = leagueRows[0];
    if (!league) return res.status(404).json({ error: 'League not found' });

    const { rows: memberRows } = await sql`
      SELECT role FROM league_memberships
      WHERE league_id = ${league.id} AND user_id = ${req.session.userId}
    `.execute(db);
    if (!memberRows[0] || !['owner', 'admin'].includes(memberRows[0].role)) {
      return res.status(403).json({ error: 'Owner or admin role required' });
    }

    const { display_name } = req.body;
    if (!display_name?.trim()) return res.status(400).json({ error: 'display_name required' });
    const name = display_name.trim();

    // Free-plan member cap — admin adds count toward the limit just like joins
    if (await isLeagueAtFreeCap(db, league.id)) {
      return res.status(403).json({ error: `Free plan is limited to ${FREE_MEMBER_CAP} players. Upgrade to add more.`, upgrade: true });
    }

    const claimToken = randomBytes(24).toString('base64url');
    const claimExpires = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
    const avatarUrl = `https://api.dicebear.com/7.x/avataaars/svg?seed=${encodeURIComponent(name)}`;

    const newUser = await db
      .insertInto('users')
      .values({
        display_name: name,
        avatar_url: avatarUrl,
        is_admin: 0,
        elo_rating: 1000,
        claim_token: claimToken,
        claim_token_expires_at: claimExpires,
      })
      .returning(['id', 'display_name', 'avatar_url', 'elo_rating'])
      .executeTakeFirstOrThrow();

    await db
      .insertInto('league_memberships')
      .values({ league_id: league.id, user_id: newUser.id, role: 'player' })
      .onConflict((oc) => oc.columns(['league_id', 'user_id']).doNothing())
      .execute();

    const appUrl = (process.env.APP_URL || 'http://localhost:5173').replace(/\/$/, '');
    const claimLink = `${appUrl}/claim?token=${claimToken}`;

    res.status(201).json({
      member: { id: newUser.id, display_name: newUser.display_name, avatar_url: newUser.avatar_url, role: 'player', email: null },
      claim_link: claimLink,
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// POST /api/leagues/:slug/grace-resolve — admin manually chooses which 8 members keep access
router.post('/:slug/grace-resolve', requireAuth, async (req, res) => {
  try {
    const db = getDb();
    const { rows: leagueRows } = await sql`
      SELECT id, grace_period_ends_at FROM leagues WHERE slug = ${req.params.slug}
    `.execute(db);
    const league = leagueRows[0];
    if (!league) return res.status(404).json({ error: 'League not found' });

    // Must be owner or admin
    const { rows: memberRows } = await sql`
      SELECT role FROM league_memberships
      WHERE league_id = ${league.id} AND user_id = ${req.session.userId}
    `.execute(db);
    if (!memberRows[0] || !['owner', 'admin'].includes(memberRows[0].role)) {
      return res.status(403).json({ error: 'Owner or admin role required' });
    }

    // Grace period must still be active — 409 if cron already ran
    if (!league.grace_period_ends_at || new Date(league.grace_period_ends_at) < new Date()) {
      return res.status(409).json({ error: 'The grace period has already ended — player access has been set automatically.' });
    }

    const { keepUserIds } = req.body;
    if (!Array.isArray(keepUserIds) || keepUserIds.length > 8) {
      return res.status(400).json({ error: 'keepUserIds must be an array of up to 8 user IDs.' });
    }

    const keepSet = new Set(keepUserIds.map(Number));

    // Freeze every active member NOT in keepUserIds
    const { rows: activeMembers } = await sql`
      SELECT user_id FROM league_memberships
      WHERE league_id = ${league.id} AND frozen_at IS NULL
    `.execute(db);

    for (const m of activeMembers) {
      if (!keepSet.has(m.user_id)) {
        await sql`
          UPDATE league_memberships SET frozen_at = NOW()
          WHERE league_id = ${league.id} AND user_id = ${m.user_id}
        `.execute(db);
        console.log(`[GraceResolve] Froze user_id=${m.user_id} in league ${league.id}`);
      }
    }

    // Clear grace period marker
    await sql`UPDATE leagues SET grace_period_ends_at = NULL WHERE id = ${league.id}`.execute(db);

    console.log(`[GraceResolve] League ${league.id} resolved: kept ${keepSet.size}, frozen ${activeMembers.length - keepSet.size}`);
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// POST /api/leagues/:slug/join-codes — generate a fresh join code
router.post('/:slug/join-codes', requireAuth, async (req, res) => {
  try {
    const db = getDb();
    const { rows: leagueRows } = await sql`SELECT id FROM leagues WHERE slug = ${req.params.slug}`.execute(db);
    const league = leagueRows[0];
    if (!league) return res.status(404).json({ error: 'League not found' });

    // Must be owner or admin
    const { rows: memberRows } = await sql`
      SELECT role FROM league_memberships
      WHERE league_id = ${league.id} AND user_id = ${req.session.userId}
    `.execute(db);
    if (!memberRows[0] || !['owner', 'admin'].includes(memberRows[0].role)) {
      return res.status(403).json({ error: 'Owner or admin role required' });
    }

    const code = generateJoinCode();
    await db
      .insertInto('join_codes')
      .values({ code, league_id: league.id, created_by: req.session.userId })
      .execute();

    res.status(201).json({ code });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// POST /api/leagues/:slug/invite-token — generate/reset the 30-day invite token
router.post('/:slug/invite-token', requireAuth, async (req, res) => {
  try {
    const db = getDb();
    const { rows: leagueRows } = await sql`SELECT id FROM leagues WHERE slug = ${req.params.slug}`.execute(db);
    const league = leagueRows[0];
    if (!league) return res.status(404).json({ error: 'League not found' });

    const { rows: memberRows } = await sql`
      SELECT role FROM league_memberships
      WHERE league_id = ${league.id} AND user_id = ${req.session.userId}
    `.execute(db);
    if (!memberRows[0] || !['owner', 'admin'].includes(memberRows[0].role)) {
      return res.status(403).json({ error: 'Owner or admin role required' });
    }

    const token = generateInviteToken();
    const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();

    await db
      .updateTable('leagues')
      .set({ invite_token: token, invite_token_expires_at: expiresAt })
      .where('id', '=', league.id)
      .execute();

    res.json({ token, expires_at: expiresAt });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// POST /api/leagues/:slug/invite-token/touch — extend expiry 30 days (no new token)
router.post('/:slug/invite-token/touch', requireAuth, async (req, res) => {
  try {
    const db = getDb();
    const { rows: leagueRows } = await sql`SELECT id FROM leagues WHERE slug = ${req.params.slug}`.execute(db);
    const league = leagueRows[0];
    if (!league) return res.status(404).json({ error: 'League not found' });

    const { rows: memberRows } = await sql`
      SELECT role FROM league_memberships
      WHERE league_id = ${league.id} AND user_id = ${req.session.userId}
    `.execute(db);
    if (!memberRows[0] || !['owner', 'admin'].includes(memberRows[0].role)) {
      return res.status(403).json({ error: 'Owner or admin role required' });
    }

    const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
    await sql`UPDATE leagues SET invite_token_expires_at = ${expiresAt} WHERE id = ${league.id}`.execute(db);

    res.json({ expires_at: expiresAt });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// GET /api/leagues/:slug/join-requests — list pending requests (owner/admin)
router.get('/:slug/join-requests', requireAuth, async (req, res) => {
  try {
    const db = getDb();
    const { rows: leagueRows } = await sql`SELECT id FROM leagues WHERE slug = ${req.params.slug}`.execute(db);
    const league = leagueRows[0];
    if (!league) return res.status(404).json({ error: 'League not found' });

    const { rows: memberRows } = await sql`
      SELECT role FROM league_memberships
      WHERE league_id = ${league.id} AND user_id = ${req.session.userId}
    `.execute(db);
    if (!memberRows[0] || !['owner', 'admin'].includes(memberRows[0].role)) {
      return res.status(403).json({ error: 'Owner or admin role required' });
    }

    const { rows } = await sql`
      SELECT jr.id, jr.status, jr.created_at, jr.message,
             u.id as user_id, u.display_name, u.avatar_url, u.email
      FROM join_requests jr
      JOIN users u ON u.id = jr.user_id
      WHERE jr.league_id = ${league.id} AND jr.status = 'pending'
      ORDER BY jr.created_at ASC
    `.execute(db);

    res.json(rows);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// PATCH /api/leagues/:slug/join-requests/:id — approve or deny
router.patch('/:slug/join-requests/:id', requireAuth, async (req, res) => {
  try {
    const db = getDb();
    const { rows: leagueRows } = await sql`SELECT id, name, slug FROM leagues WHERE slug = ${req.params.slug}`.execute(db);
    const league = leagueRows[0];
    if (!league) return res.status(404).json({ error: 'League not found' });

    const { rows: memberRows } = await sql`
      SELECT role FROM league_memberships
      WHERE league_id = ${league.id} AND user_id = ${req.session.userId}
    `.execute(db);
    if (!memberRows[0] || !['owner', 'admin'].includes(memberRows[0].role)) {
      return res.status(403).json({ error: 'Owner or admin role required' });
    }

    const { action } = req.body; // 'approve' | 'deny'
    if (!['approve', 'deny'].includes(action)) {
      return res.status(400).json({ error: 'action must be approve or deny' });
    }

    const requestId = parseInt(req.params.id);
    const { rows: reqRows } = await sql`
      SELECT * FROM join_requests WHERE id = ${requestId} AND league_id = ${league.id}
    `.execute(db);
    if (!reqRows[0]) return res.status(404).json({ error: 'Request not found' });

    // Free-plan member cap — block approving a new member past the limit.
    // (Denials and already-members are unaffected.)
    if (action === 'approve') {
      const alreadyMember = await db
        .selectFrom('league_memberships')
        .select('user_id')
        .where('league_id', '=', league.id)
        .where('user_id', '=', reqRows[0].user_id)
        .executeTakeFirst();
      if (!alreadyMember && await isLeagueAtFreeCap(db, league.id)) {
        return res.status(403).json({
          error: `Free plan is limited to ${FREE_MEMBER_CAP} players. Upgrade to approve more members.`,
          upgrade: true,
        });
      }
    }

    const status = action === 'approve' ? 'approved' : 'denied';
    const reviewedAt = new Date().toISOString();
    await sql`
      UPDATE join_requests
      SET status = ${status}, reviewed_at = ${reviewedAt}, reviewed_by = ${req.session.userId}
      WHERE id = ${requestId}
    `.execute(db);

    if (action === 'approve') {
      await db
        .insertInto('league_memberships')
        .values({ league_id: league.id, user_id: reqRows[0].user_id, role: 'player' })
        .onConflict((oc) => oc.columns(['league_id', 'user_id']).doNothing())
        .execute();
    }

    // Notify the applicant — fire-and-forget
    (async () => {
      try {
        const { rows: applicantRows } = await sql`
          SELECT display_name, email FROM users WHERE id = ${reqRows[0].user_id}
        `.execute(db);
        const applicant = applicantRows[0];
        if (!applicant?.email) return;

        const baseUrl = (process.env.APP_URL || 'http://localhost:5173').replace(/\/$/, '');
        if (action === 'approve') {
          const leagueUrl = `${baseUrl}/l/${league.slug}`;
          await sendJoinApprovedEmail({
            to: applicant.email,
            applicantName: applicant.display_name,
            leagueName: league.name,
            leagueUrl,
          });
        } else {
          await sendJoinDeniedEmail({
            to: applicant.email,
            applicantName: applicant.display_name,
            leagueName: league.name,
          });
        }
      } catch (err) {
        console.error('[Email] join review notification failed:', err);
      }
    })();

    res.json({ ok: true, status });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

function generateJoinCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 8; i++) code += chars[Math.floor(Math.random() * chars.length)];
  return code;
}

function generateInviteToken() {
  const { randomBytes } = require('crypto');
  return randomBytes(18).toString('base64url');
}

// POST /api/leagues/:slug/short-code — regenerate the league's short code (owner/admin)
router.post('/:slug/short-code', requireAuth, async (req, res) => {
  try {
    const db = getDb();
    const { rows: leagueRows } = await sql`SELECT id FROM leagues WHERE slug = ${req.params.slug}`.execute(db);
    const league = leagueRows[0];
    if (!league) return res.status(404).json({ error: 'League not found' });

    const { rows: memberRows } = await sql`
      SELECT role FROM league_memberships WHERE league_id = ${league.id} AND user_id = ${req.session.userId}
    `.execute(db);
    if (!memberRows[0] || !['owner', 'admin'].includes(memberRows[0].role)) {
      return res.status(403).json({ error: 'Owner or admin role required' });
    }

    const shortCode = await generateUniqueShortCode(db);
    await db.updateTable('leagues').set({ short_code: shortCode }).where('id', '=', league.id).execute();

    res.json({ short_code: shortCode });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// DELETE /api/leagues/:slug — permanently delete a league and ALL of its data.
//
// SAFETY (Andrew's hard requirement): this is scoped STRICTLY to one league. It
// removes only rows tied to this league_id (plus its games' participants and its
// tournaments' matches), then the league row — all in a single transaction so a
// failure rolls back cleanly. It NEVER touches:
//   • users (players)               • user_sport_ratings (global per user/sport)
//   • any OTHER league's rows        • kv_store / sessions
// The flagship `cornhole249` league is hard-protected and cannot be deleted.
// Authorization: league OWNER (or site superadmin) only, with a typed-name
// confirmation as defense-in-depth against accidental/automated calls.
router.delete('/:slug', requireAuth, async (req, res) => {
  try {
    const db = getDb();
    const slug = req.params.slug;

    if (slug === 'cornhole249') {
      return res.status(403).json({ error: 'The Cornhole249 league is protected and cannot be deleted.' });
    }

    const { rows: leagueRows } = await sql`SELECT id, name FROM leagues WHERE slug = ${slug}`.execute(db);
    const league = leagueRows[0];
    if (!league) return res.status(404).json({ error: 'League not found' });

    // Owner of THIS league, or a site superadmin.
    const { rows: roleRows } = await sql`
      SELECT role FROM league_memberships WHERE league_id = ${league.id} AND user_id = ${req.session.userId}
    `.execute(db);
    const isOwner = roleRows[0]?.role === 'owner';
    if (!isOwner && !req.session.isAdmin) {
      return res.status(403).json({ error: 'Only the league owner can delete a league.' });
    }

    // Typed confirmation must match the league name.
    const confirm = (req.body?.confirm || '').trim();
    if (confirm.toLowerCase() !== String(league.name).trim().toLowerCase()) {
      return res.status(400).json({ error: 'Type the league name exactly to confirm deletion.' });
    }

    const id = league.id;
    await db.transaction().execute(async (trx) => {
      // Grandchildren first (rows keyed off this league's games / tournaments).
      await sql`DELETE FROM game_rounds WHERE game_id IN (SELECT id FROM games WHERE league_id = ${id})`.execute(trx);
      await sql`DELETE FROM game_stats WHERE game_id IN (SELECT id FROM games WHERE league_id = ${id})`.execute(trx);
      await sql`DELETE FROM game_participants WHERE game_id IN (SELECT id FROM games WHERE league_id = ${id})`.execute(trx);
      await sql`DELETE FROM tournament_matches WHERE tournament_id IN (SELECT id FROM tournaments WHERE league_id = ${id})`.execute(trx);
      // Every league-scoped table (explicit + ordered; never relies on cascades).
      await sql`DELETE FROM comments WHERE league_id = ${id}`.execute(trx);
      await sql`DELETE FROM games WHERE league_id = ${id}`.execute(trx);
      await sql`DELETE FROM league_team_members WHERE team_id IN (SELECT id FROM league_teams WHERE league_id = ${id})`.execute(trx);
      await sql`DELETE FROM league_teams WHERE league_id = ${id}`.execute(trx);
      await sql`DELETE FROM tournaments WHERE league_id = ${id}`.execute(trx);
      await sql`DELETE FROM matches WHERE league_id = ${id}`.execute(trx);
      await sql`DELETE FROM trash_talk WHERE league_id = ${id}`.execute(trx);
      await sql`DELETE FROM achievements WHERE league_id = ${id}`.execute(trx);
      await sql`DELETE FROM venues WHERE league_id = ${id}`.execute(trx);
      await sql`DELETE FROM join_codes WHERE league_id = ${id}`.execute(trx);
      await sql`DELETE FROM join_requests WHERE league_id = ${id}`.execute(trx);
      await sql`DELETE FROM pending_game_submissions WHERE league_id = ${id}`.execute(trx);
      await sql`DELETE FROM plan_override_audit WHERE league_id = ${id}`.execute(trx);
      await sql`DELETE FROM league_memberships WHERE league_id = ${id}`.execute(trx);
      await sql`DELETE FROM leagues WHERE id = ${id}`.execute(trx);
    });

    // The league's games are gone, so the GLOBAL per-sport ratings are now stale
    // — replay the remaining games to correct them. Non-fatal: the delete already
    // committed, so a recompute hiccup must not fail the request.
    try {
      await recomputeAllSportRatings(db);
    } catch (e) {
      console.warn('[LeagueDelete] rating recompute failed (delete still succeeded):', e.message);
    }

    return res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

module.exports = router;
