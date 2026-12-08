# Euchre Plan — Sport #3

**Status:** Approved 2026-12-08. **PR 1 (groundwork) in review (#13). PR 2 (Euchre) built, verified, copy signed off, in review (#14).**
Copy sign-off (2026-12-08): house-rule wording approved (all four stay as options; Andrew's table plays Stick the dealer + Canadian loner only); achievement names approved; skunk line changed to "🦨 Skunked!" (cards, game page, series list, share image); rest of rules page approved.
**Last updated:** 2026-12-08
**Builds on:** `MULTISPORT_MERGE_PLAN.md` (Phase 6) and `ROADMAP.md` (WS-A…G).
**Trunk:** `origin/main` @ `418c87b` (PR #12). The local `feat/profile-league-type-filter`
checkout is 4 merged PRs behind, so all work branches from `origin/main`.

---

## 0. Decisions (locked in the 2026-12-08 Q&A)

| Topic | Decision |
|---|---|
| Formats | **Partners only (2v2).** Every 1v1 / Singles control is hidden in euchre leagues. |
| Score entry | **Tap the winning team, then enter the losing team's points (0–9).** Winner defaults to 10 and can be bumped to 11–13. |
| Game target | **Always 10.** No per-league setting. |
| Winning score saved | **Actual score, 10–13** (e.g. 9 + a march = 11; 9 + a lone march = 13). |
| Extra per-game detail | **Loners made** and **Euchres** per team (optional). **Skunk** = the losing team scored 0; worked out automatically, nothing extra to enter. |
| Rating (Elo) | **Scaled by margin**, same curve and cap as cornhole: 10–9 ≈ 1.05×, 10–5 = 1.25×, 10–0 = 1.5× (max). Separate euchre rating; never moves cornhole or pool. |
| Standings | **Two tabs: Players** (each person's record with any partner; new) **+ Partnerships** (each pair; exists today). |
| Skunk shows up in | 🦨 chip on the result card, a **Skunks column** in standings, a **Skunk achievement**, and **skunk counts on profiles**. |
| Result-card chips | 🦨 Skunk · 🐺 Loner ×N · 🛡️ Euchred them ×N · 😬 Nail-biter (10–9). |
| Achievements | Milestones: 🦨 **Skunk** (win 10–0), 🐺 **Lone Wolf** (5 loners), 🛡️ **Brick Wall** (25 euchres), 😬 **Ice Water** (win 3 games 10–9). Both partners earn team-based ones. |
| Colours | **Card-room crimson:** accent `#8E1B2C`, gold highlights `#C9A227`, oxblood navbar `#2A1418`. |
| Emoji / icon | **♠️** everywhere (switcher, House tiles, bottom-nav Games tab, tab title `♠️ <league>`). |
| Favicon | **Jack of spades card** (J♠, the right bower) on a crimson tile. |
| Rules page | **Standard partnership euchre + house-rule toggles** that admins tick in League Settings: Stick the dealer, Farmer's hand, Defending alone, Canadian loner. |
| Series / Tournaments | **Both, partners only.** |
| Who sees it at launch | **Andrew creates the league himself** (Create League → ♠️ Euchre; auto-comped Pro as superadmin), then adds people via League Settings → "Add someone from your other leagues" (PR #11). Claude never touches production data. |
| Who can create euchre leagues | **Everyone at launch.** |
| Also fix | Pool **Shutout** bug · **Players page** (hardcoded 2025 season and 1v1) · **Share and digest branding**. |
| Share-image footer | **`Games249 · cornhole249.com`** (the URL stays the real domain until the games249.com move). |
| Share-image flourishes | 🦨 skunk + 😬 nail-biter on euchre share images. |
| Shipping | **Two PRs.** PR 1 = shared groundwork + the three fixes; PR 2 = Euchre. |

### My readings of your answers (correct me if any are wrong)
1. On result-card chips you ticked all three chips *and* "Nothing else". I'm reading that as "these three, nothing more".
2. The standings **Skunks** column counts skunks a player **gave**. "Times skunked" appears on profiles only, to keep the table narrow on phones.
3. Loner/Euchre inputs are optional counters that **default to 0**, so 0 means "none", not "unknown".

---

## 1. Retrospective: what Cornhole → Pool cost, and the guardrail for each

Pool took ~45 commits (Jun 17 – Sep 22, 2026). About half were fixes or redesigns after real-device testing.

| # | What went wrong with Pool | Commits | Guardrail for Euchre |
|---|---|---|---|
| 1 | **Links bounced you out of the league.** Bare `/games/:id` links dropped `/l/:slug`, so pool reverted to Cornhole249 theme and nav. Then the bottom nav read the default league. | 11224b8, c306d43 | Fixed for good (`useLeaguePath`, URL-derived bottom nav). Every new Euchre link uses `lp()`, and the walkthrough (§5) taps **every** nav item inside a euchre league. |
| 2 | **Migrations 022/023 never ran in prod** (manifest not updated). Pool standings 500'd. | 44388f2 | Register 027 in `MIGRATIONS` and `fixtures.js` in the same commit. Guardrail test must pass. Run the **full chain on a real local Postgres 16 DB, twice** (idempotency). |
| 3 | **Gating on `isPool` / `!isPool`** instead of what a sport supports. Cornhole Scoring Rules leaked into pool settings (fixed twice: create, then edit). **The same `!isPool` check would show cornhole rules in Euchre today.** | 93c9dca, cd14ac7 | PR 1 replaces negative checks with **registry capabilities** (`scoringRules`, `raceToTarget`, `formats`). Audit every `isPool` / `sport ===` / `'1v1'` hit. |
| 4 | **Score UI didn't match how the game is played.** Forced "1–0", "Winner" overflowed on mobile, cards showed 1–0, margin hidden, early-8 losses invisible. | 7d5dc34, 423772d, c4ed755, 189daeb, 6148f06 | Entry and display are locked in §0 before coding. Every screen is checked at **375 px** (Android Chrome). |
| 5 | **Data edge cases.** Loser balls saved on the wrong row when team 2 won. Stale after winner-flip edits. Dropped in "both teams submit" mode. | d06ddb3, bdca4da | Loners/euchres are **team-owned** (stored on the team's rows), so a winner flip can't strand them. Tests cover team 2 winning, edit flips, **both-submit**, opponent-approve, series and tournaments. |
| 6 | **Wording churn**: "Race to N" → "Race to Rack #", "Race to 5" → "Best of 9". Wordmark changed twice. | 061ee48, 8a83736, 700a67c | All Euchre copy (rules, chips, achievements) gets your sign-off on the PR 2 preview before merge. |
| 7 | **Rating model reworked**: one blended rating across sports, then cutthroat rating maths redone twice. | 573af70, 09bdff5, f67a8e5 | Euchre automatically gets its own rating (per-sport ratings are generic). Margin formula decided up front and pinned by tests. |
| 8 | **House boards redesigned 3×.** | 761c644, 2a0457f, c7552f3 | House is sport-agnostic now. Only fix: the hardcoded emoji map → read the registry. |
| 9 | **Left half-done**: pool achievements never built; share images, digest and share titles still say Cornhole249/"cornhole"; every pool 1–0 game awards Shutout; Players page hardcodes 2025 and 1v1. | — | Euchre ships **complete**: achievements, share images, digest, rules, standings, profile. Three of the existing bugs are fixed in PR 1. |
| 10 | **Pool league hand-created in prod with SQL.** | ROADMAP note | Self-serve now (WS-F + PR #11). No production SQL. |

**What Pool never hit, but Euchre will:**
- **Partners-only.** ~10 screens default to or assume 1v1 (Standings, Stats, Profile, Odds, Tournaments, Games filter, Hall of Fame, Players page, series setup).
- **No individual standings from team games** exist today.
- **~45 hardcoded green tints** wouldn't follow a crimson theme.

**Process hazards found:**
- Local `.env` `DATABASE_URL` points at **Railway Postgres** (`zephyr.proxy.rlwy.net`). Starting the server locally would run migrations against it, so it is **never used**. Server tests run with `DATABASE_URL=` blank (180/180 pass; 84 fail otherwise).
- The local checkout lags `origin/main`.

---

## 2. Design

### 2.1 Validation rules (server is the source of truth; client mirrors them for friendly errors)
- Every euchre game, whether created, edited, in a series or in a tournament, is 2v2. Anything else → 400.
- **Winning score 10–13. Losing score 0–9.** No ties.
- `loners` and `euchres` are whole numbers ≥ 0 per team, and must satisfy **`loners + 2 × euchres ≤ that team's points`**. This catches typos: every made loner is worth ≥ 1 point and every euchre ≥ 2.
- **Skunk** = loser scored 0. **Nail-biter** = 10–9 (the only possible 1-point finish).

### 2.2 Data model: migration `027_euchre` (additive, idempotent, `IF NOT EXISTS`)
| Table | Column | Notes |
|---|---|---|
| `game_participants` | `loners INTEGER NULL` | Team-level count, written on both partners' rows (like `score`). NULL for cornhole/pool. |
| `game_participants` | `euchres INTEGER NULL` | Same. |
| `leagues` | `house_rules_json TEXT NULL` | e.g. `{"stick_the_dealer":true,…}`. Only known keys accepted. |
| `pending_game_submissions` | `extras_json TEXT NULL` | Carries loner/euchre counts through "both teams submit" mode (pool silently drops its extras here today). |

No CHECK changes are needed: `leagues_sport_check` already lists `euchre` (019), and `game_type '2v2'` exists.

### 2.3 Registry entries (`server/lib/sports.js` + `client/src/sports.js`)
```
euchre: {
  key: 'euchre', displayName: 'Euchre', emoji: '♠️',
  accent: { primary: '#8E1B2C', secondary: '#C9A227' },
  outdoor: false,              // no weather fetch / card / location prompt
  scoreModel: 'points',        // numeric score always shown
  formats: ['2v2'],            // partners only
  formatLabels: { '2v2': 'Partners' },
  target: 10, maxWinScore: 13,
  variants: null,
  marginFn: pointMarginMultiplier   // 1 + 0.05 × margin, cap 1.5 — the cornhole curve
  // client only:
  chrome: { navbar: '#2A1418', themeColor: '#2A1418', favicon: '/favicon-euchre.svg' },
  icons: { games: '♠️' },
  houseRules: ['stick_the_dealer','farmers_hand','defending_alone','canadian_loner'],
}
```
Cornhole's existing curve gives exactly the agreed numbers (10–9 = 1.05×, 10–5 = 1.25×, 10–0 = 1.5×; 13–0 capped at 1.5×), so it is reused and no new rating maths is needed.

### 2.4 Screens in a euchre league
| Screen | What changes |
|---|---|
| **Log a Game** | "Single game / Best of #" choice stays. Format step skipped (always Partners). Pick both pairs → **Who won?** → losing team's points `[–] 6 [+]` (0–9) → winning score `10` with "+" to 11–13 → optional "Add loners & euchres" (steppers per team). Details: date + optional venue, no weather. |
| **Result card** (Games list, Home, profile) | Score `10 – 6`. No "2V2" badge (every game is partners). Chips: 🦨 Skunk line, 🐺 Loner ×N and 🛡️ Euchred them ×N on the team that earned them, 😬 Nail-biter. |
| **Game page** | Same chips. Admin edit adds loners/euchres per team and enforces the same rules. Weather hidden. |
| **Standings** | Tabs **Players** (default) / **Partnerships**. Both show a 🦨 Skunks column. Win-% chart works on Players (existing history endpoint, no type filter). |
| **Player profile** | No All/1v1/2v2 toggle. New euchre block: skunks given, times skunked, loners made, euchres. Achievements list shows only those earnable in euchre. |
| **Stats** | Format toggles hidden. Top Rivalries = partnership rivalries. Weather sections stay hidden (no data). |
| **Hall of Fame** | Champions and GOATs come from Players + Partnerships instead of 1v1 / 2v2. |
| **Odds** | Partners only, no toggle. |
| **Best-of-# series** | Partners only. "Log a game" in a series uses the same winner + loser-points entry. |
| **Tournaments** | Partners only. Bracket result entry = winner + loser points, same validation. Loners/euchres optional. |
| **Rules** | `EuchreRules.jsx` (§2.7). |
| **League Settings** | No cornhole Scoring Rules and no Race to Rack #. New **House rules** card (4 toggles, admins, free plan). |
| **Create League** | ♠️ Euchre tile; cornhole rules picker hidden (already gated). |
| **Chrome** | Crimson accent and tints, oxblood navbar, J♠ favicon, tab title `♠️ <league>`, ♠️ Games tab. Bottom nav stays inside the league. |
| **House** | Euchre tile and boards appear automatically (emoji from the registry). |

### 2.5 Achievements
- **Euchre only:** 🦨 Skunk (win a game where opponents scored 0), 🐺 Lone Wolf (5 loners made), 🛡️ Brick Wall (25 euchres), 😬 Ice Water (win 3 games 10–9). Counts are summed from the player's team counts within that league.
- **Shared ones in euchre:** First Blood, streaks, Century, Giant Slayer, Home Turf, Trash Talker and Hype Machine still apply. **Shutout is replaced by Skunk.** Rain Warrior is hidden (indoor sport).

### 2.6 Share images and digest
- **Footer brand** (all sports): `Games249 · cornhole249.com`.
- **Colours** follow the league's sport accent. Cornhole stays exactly as today.
- **Euchre game image:** 🦨 skunk / 😬 nail-biter tag when applicable.
- **Share titles** (`— Cornhole249` on profile and tournament share buttons) become `— <league name>`.
- **Digest:** the AI prompt names the league's sport. Partners-only sports get Players + Partnerships sections instead of 1v1 / 2v2.

### 2.7 Euchre rules page (outline; wording reviewed by you in PR 2)
1. **The basics:** 4 players in 2 partnerships sitting opposite; 24-card deck (9–A); 5 cards each; 4-card kitty with the top card turned up.
2. **Card ranking:** Right bower (J of trump) > Left bower (other J of the same colour) > A K Q 10 9 of trump; off-suits A K Q J 10 9.
3. **Making trump:** Round 1, order up the turned card (dealer picks it up and discards) or pass. Round 2, name another suit or pass. All pass → redeal (unless Stick the dealer).
4. **Play:** left of dealer leads; follow suit if you can (the left bower counts as trump); highest trump, else highest card of the led suit, wins the trick.
5. **Scoring:** makers take 3–4 tricks = 1; all 5 (march) = 2; lone hand 3–4 = 1; lone march = 4; euchred (defenders take 3+) = 2 to the defenders. **First to 10.**
6. **Going alone:** the maker's partner sits out the hand.
7. **Your league's house rules:** only the ticked ones appear, each with a one-line explanation. Defending alone also updates the scoring line (lone defender's euchre = 4).
8. **Logging it here:** winner + loser's points (10–13 for winners), optional loners/euchres, what 🦨 / 😬 / 🐺 / 🛡️ mean.
9. **How it moves your rating:** bigger margin = bigger swing; a skunk is the maximum (1.5×).

### 2.8 Theme assets
- `client/public/favicon-euchre.svg`: a rounded crimson tile with a small white playing card showing **J♠**, matching the pool favicon's style.
- **Tints:** hardcoded `rgba(58,107,53,…)` / `rgba(31,92,61,…)` become `color-mix(in srgb, var(--color-primary) N%, transparent)`. This is identical for cornhole and non-league pages, pool tints become pool-green (a subtle improvement), and euchre gets crimson. `color-mix` needs Chrome 111+, which Android Chrome has.
- Winner highlights stay green: they mean "won", not the sport colour.

---

## 3. PR 1: Shared groundwork + three fixes (`feat/multisport-groundwork`, from `origin/main`)

Goal: Euchre-ready plumbing that is **invisible in cornhole and pool**. The exceptions are the three fixes you picked, the new share footer, and pool's tint shift.

1. **Registry capabilities** (client and server): `formats`, `formatLabels`, `scoringRules` (cornhole), `raceToTarget` (pool), plus helpers `sportFormats()` / `hasFormat()`.
2. **Capability gating sweep.** Replace `!isPool` with capability checks: LeagueSettings Scoring Rules; server custom-rules validation runs only for sports with `scoringRules`; House emoji map → registry. Audit every `isPool` / `sport ===` / `'1v1'` hit.
3. **Partners-only support** driven by `formats`: Standings, Stats (rankings + rivalries), PlayerProfile, Odds, Tournaments (client + server `game_type` check), Games filter, Hall of Fame, MatchNew (client + server), GameNew format step, card/detail type badge. Cornhole and pool keep both formats, so they look identical.
4. **Individual standings endpoint** `GET /standings/players` (each player's record across every game in the league; optional `?type=`; same row shape as 1v1 so `StandingsTable` renders unchanged).
5. **Players page fix:** current season (not 2025) and each player's record across all formats, via #4. *Cornhole player cards will show different (correct) numbers.*
6. **Pool Shutout fix:** Shutout requires a real shutout (winner scored > 1, opponent 0, not cutthroat). Pool race games like a 7–0 still earn it; 1–0 win/loss games and cutthroat don't. Existing badges are untouched.
7. **Per-sport achievements:** each definition declares where it applies (Rain Warrior = outdoor only, Shutout = point/rack sports). The achievements API and profile list filter by league sport.
8. **Share and digest branding:** OG footer `Games249 · cornhole249.com`; OG colours from the sport accent; share titles use the league name; digest prompt uses the sport name.
9. **Theme tints** → `color-mix` (§2.8).
10. **Tests:** formats gating (cornhole/pool unchanged), `/standings/players`, Shutout (pool 1–0 ✗, cutthroat ✗, pool race 7–0 ✓, cornhole ✓), achievement filtering, OG footer text, digest prompt. Full suites green.
11. **Verify:** cornhole + pool regression walkthrough (§5). Then commit and open the PR. **You merge.**

### PR 1: extra fixes found while building (same bug classes as Pool's rework)
- **Nav bounce leftovers:** Hall of Fame, Teams and team-profile partnership links were bare `/teams/…` paths that dropped `/l/<slug>`.
- **Per-sport Elo leaks:** the Players page, league roster and player profile showed the *cornhole* rating inside pool leagues. Tournament "balanced" seeding also ranked by cornhole Elo.
- **Share images:** the standings image mixed every league's games under "Cornhole249". Link previews only recognised bare cornhole URLs. Share links dropped `/l/<slug>`.
- **Game edits:** capped scores at 10 ("Hamilton rules"), which blocked fixing ACA 21s, Hamilton overtime (12–11) and pool scores (cap is now 99, same as logging). Edits could also change a game's format; that is now refused.
- **Validation:** game submits didn't check team sizes against the format or block the same player twice; series didn't validate variants.
- **Other:** the tournament form defaulted to the 2025 season. Pool labels now read Singles/Doubles everywhere, not just on Standings.

## 4. PR 2: Euchre (`feat/euchre`, stacked on PR 1)

1. **Migration `027_euchre`** (§2.2), registered in the manifest and `fixtures.js`; run on local Postgres 16 twice.
2. **Registry entries** (§2.3) + `favicon-euchre.svg`. `isLiveSport('euchre')` → true, so the tile appears in Create League.
3. **Server games:** create / edit / both-submit / opponent-approve validation and persistence (§2.1). Team-level loners/euchres. `extras_json` through both-submit. Euchre rating margin via the registry.
4. **Series + tournaments:** euchre validation on series games and bracket results.
5. **Standings + profile:** skunks column (players + partnerships); profile euchre block (skunks given / skunked / loners / euchres).
6. **Client:** GameNew euchre flow; GameCard + GameDetail chips and edit form; Standings tabs + chart; StandingsTable skunk column; PlayerProfile block; MatchNew / MatchDetail; BracketView result entry.
7. **Rules:** `EuchreRules.jsx` + League Settings **House rules** card. `PATCH /leagues` accepts `house_rules_json` (known keys only; admins).
8. **Achievements:** Skunk, Lone Wolf, Brick Wall, Ice Water; Shutout replaced by Skunk in euchre.
9. **Share images:** euchre skunk / nail-biter tag.
10. **Digest:** Players + Partnerships sections for euchre.
11. **Tests (new `euchre.test.js` + client):** score bounds (9–8 ✗, 14–3 ✗, 10–10 ✗, 1v1 ✗); loners/euchres maths (3 euchres on 5 points ✗); team 2 wins; winner-flip edit keeps counts with their team; both-submit carries counts; opponent-approve; series + tournament validation; Elo margins (1.05 / 1.25 / 1.5); euchre game moves **only** euchre ratings; skunk / nail-biter / Lone Wolf / Brick Wall / Ice Water thresholds; skunks columns; house-rules validation; cornhole + pool unaffected. Client: GameCard chips (skunk, loner, euchre, nail-biter); cornhole / pool cards unchanged.
12. **Verify** (§5), share screenshots, get your copy sign-off, open the PR. **You merge.**

---

## 5. Definition of done (verification)

- `DATABASE_URL= npm run test:server` → all green (180 existing + new). `cd client && npx vitest run` → all green. `npm run build` → clean.
- **Real Postgres:** fresh local Postgres 16 database, full migration chain 001→027 run twice, server booted against it with `DATABASE_URL` set explicitly on the command line (never `.env`).
- **Browser walkthrough** at 375×812 (Android Chrome emulation) and desktop, inside a euchre league:
  - create the league, add players;
  - log a normal 10–6, a 10–0 skunk, a 10–9, a 13–4, and one with loners/euchres;
  - check chips on cards and detail; edit + winner flip;
  - standings (both tabs + chart), profile, stats, hall of fame, odds;
  - best-of-3 series, 4-team tournament;
  - rules page with toggles on and off; settings (no cornhole rules);
  - House tile; theme (tints, navbar, favicon, tab title);
  - **tap every bottom-nav and navbar link and confirm the URL stays under `/l/<slug>`**;
  - share-image render.
  Screenshots shared with you.
- **Regression walkthrough:** the same core flows in a cornhole and a pool league; nothing changes except the intended fixes.
- No console errors; no 4xx/5xx in the network log during the walkthrough.

I can't promise zero bugs. This list is designed so the failure types that hit Pool (dropped links, unregistered migrations, sport-gate leaks, mobile overflow, edge-case data) are each checked directly before you see a PR.

## 6. Launch (you)
1. Merge PR 1 → Railway deploys → spot-check a cornhole and a pool league.
2. Merge PR 2 → deploy (migration 027 runs on startup).
3. Create League → ♠️ Euchre → name it (auto-Pro as superadmin).
4. League Settings → **Add someone from your other leagues** → tick your house rules.
5. Log the first game. 🦨

## 7. Not in this plan (noted for later)
- Live hand-by-hand scorer; tracking marches; 3-handed or 2-handed euchre.
- Landing / Help / marketing copy still says Cornhole249 (waiting on DOMAIN_MIGRATION decision D3).
- Pool share images show "1–0" for win/loss 8-ball games (noticed, not requested).
- Pool-specific achievements (never built).
- Removing Shutout badges already wrongly awarded in pool (needs your OK to delete rows).
- Consolidated multi-sport digest (MULTISPORT Phase 5).
