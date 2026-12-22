/**
 * Game definitions: sports that live in the database instead of in code.
 * See GAME_CREATOR_PLAN.md §2.1.
 *
 * A definition is DATA, never code: formats, score limits, special results,
 * stats, badges, rules text and the settings a league may change. This module
 * is pure (no DB, no internal deps) and does three jobs:
 *
 *   validateDefinition(def)          is this a well-formed game?
 *   resolveDefinition(def, settings) apply one league's settings → a config the
 *                                    rest of the app uses like a registry entry
 *   scoreGame(cfg, game)             check a result and work out the winner,
 *                                    places, special results and stat rows
 *
 * The client mirrors the last one's rules in client/src/lib/gameScoring.js for
 * live feedback; server/__tests__/shared/scoringCases.json keeps them in step.
 */

const TEAM_FORMATS = ['1v1', '2v2'];
const FORMATS = [...TEAM_FORMATS, 'ffa'];
const MAX_FFA = 12;
const MAX_SCORE = 99999;

// Ready-made colour themes. Creators pick one; there are no free-form colours,
// so white text on `primary` / `navbar` is always readable.
const THEMES = {
  navy_brass: {
    label: 'Navy & brass',
    accent: { primary: '#1F3A5F', secondary: '#B8893B' },
    navbar: '#14233A',
  },
};

const KEY_RE = /^[a-z][a-z0-9_]{0,39}$/;
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const isInt = Number.isInteger;
const isText = (v, max) => typeof v === 'string' && v.trim().length > 0 && v.length <= max;

// ── Settings → config ────────────────────────────────────────────────────────

/** The choice a league's settings pick for an option (its default when unset). */
function chosenValue(option, settings) {
  const v = settings?.[option.key];
  return option.choices.some((c) => c.value === v) ? v : option.default;
}

/** Definition with the chosen options' changes applied (scoring + specials). */
function applyOptions(def, settings) {
  let scoring = { ...def.scoring };
  let specials = (def.specials || []).map((s) => ({ ...s }));
  for (const option of def.options || []) {
    const choice = option.choices.find((c) => c.value === chosenValue(option, settings));
    if (!choice?.set) continue;
    if (choice.set.scoring) scoring = { ...scoring, ...choice.set.scoring };
    for (const [key, change] of Object.entries(choice.set.specials || {})) {
      specials = change === null
        ? specials.filter((s) => s.key !== key)
        : specials.map((s) => (s.key === key ? { ...s, ...change } : s));
    }
  }
  return { scoring, specials };
}

/** Formats switched on: the league's pick, or the definition's defaults. */
function enabledFormats(def, settings) {
  const offered = FORMATS.filter((f) => def.formats[f]);
  const picked = Array.isArray(settings?.formats) ? offered.filter((f) => settings.formats.includes(f)) : [];
  if (picked.length) return picked;
  const defaults = offered.filter((f) => def.formats[f].default !== false);
  return defaults.length ? defaults : offered;
}

/** Fill {target} and {line:skunk} in rules text. Unknown tokens are left alone. */
function fillTokens(text, scoring, specials) {
  return String(text)
    .replace(/\{target\}/g, scoring.target ?? '')
    .replace(/\{line:([a-z0-9_]+)\}/g, (m, key) => specials.find((s) => s.key === key)?.loserUnder ?? m);
}

function emojiFavicon(emoji) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><text y=".9em" font-size="90">${emoji}</text></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

/**
 * One league's version of a game. Same shape as a hand-built entry in
 * sports.js (formats, labels, accent, capabilities), plus the parts only
 * stored games have. JSON-safe: this is what the client receives.
 */
function resolveDefinition(def, settings = null, version = 1) {
  const { scoring, specials } = applyOptions(def, settings);
  const on = enabledFormats(def, settings);
  const theme = THEMES[def.theme] || Object.values(THEMES)[0];
  const offered = FORMATS.filter((f) => def.formats[f]);
  const has = new Set([...on, ...specials.map((s) => s.key), ...(def.stats || []).map((s) => s.key)]);

  const rules = (def.rules || [])
    .filter((s) => !s.needs || has.has(s.needs))
    .map((s) => ({
      heading: s.heading,
      items: s.items
        .filter((i) => typeof i === 'string' || !i.needs || has.has(i.needs))
        .map((i) => fillTokens(typeof i === 'string' ? i : i.text, scoring, specials)),
    }))
    .filter((s) => s.items.length);

  return {
    key: def.key,
    displayName: def.name,
    tagline: def.tagline || '',
    emoji: def.emoji,
    accent: { ...theme.accent },
    outdoor: !!def.outdoor,
    scoreModel: 'points',
    custom: true,
    version,
    // Team formats only: series, tournaments and odds read this list.
    formats: on.filter((f) => TEAM_FORMATS.includes(f)),
    // Everything this league can log, free-for-all included.
    gameTypes: on,
    formatLabels: {
      ...Object.fromEntries(offered.map((f) => [f, def.formats[f].label])),
      players: 'All games',
    },
    formatHints: Object.fromEntries(offered.map((f) => [f, def.formats[f].hint || ''])),
    ffa: def.formats.ffa ? { min: def.formats.ffa.min, max: def.formats.ffa.max } : null,
    scoringRules: false,
    raceToTarget: false,
    variants: null,
    // Within this many points counts as a close game.
    scoring: { ...scoring, close: scoring.close ?? 3 },
    specials,
    // Every special result, including ones these settings switch off: games
    // logged before a settings change still show theirs.
    allSpecials: def.specials || [],
    stats: def.stats || [],
    badges: (def.badges || []).filter((b) => b.on === 'wins' || has.has(b.on)),
    rules,
    houseRules: def.houseRules || [],
    // What this game's league admins may change.
    adjustable: {
      formats: def.adjustFormats ? offered.map((f) => ({ key: f, label: def.formats[f].label, hint: def.formats[f].hint || '' })) : [],
      options: (def.options || []).map((o) => ({
        key: o.key, label: o.label, help: o.help || '',
        choices: o.choices.map((c) => ({ value: c.value, label: c.label })),
      })),
    },
    settings: {
      formats: on,
      ...Object.fromEntries((def.options || []).map((o) => [o.key, chosenValue(o, settings)])),
    },
    chrome: { navbar: theme.navbar, themeColor: theme.navbar, favicon: emojiFavicon(def.emoji) },
    icons: { games: def.emoji },
  };
}

/** Only the settings that change scoring: saved on each game when it's logged. */
function scoringSettings(def, settings) {
  return Object.fromEntries((def.options || []).map((o) => [o.key, chosenValue(o, settings)]));
}

/** Validate settings sent by a league admin. Returns { settings } or { error }. */
function cleanSettings(def, input) {
  if (!isObj(input)) return { error: 'Settings must be an object' };
  const out = {};
  for (const [key, value] of Object.entries(input)) {
    if (key === 'formats') {
      if (!def.adjustFormats) return { error: `${def.name} leagues can't change formats` };
      if (!Array.isArray(value) || !value.length) return { error: 'Choose at least one format' };
      const bad = value.find((f) => !FORMATS.includes(f) || !def.formats[f]);
      if (bad !== undefined) return { error: `${def.name} doesn't offer that format` };
      out.formats = FORMATS.filter((f) => value.includes(f));
      continue;
    }
    const option = (def.options || []).find((o) => o.key === key);
    if (!option) return { error: `Unknown setting: ${key}` };
    if (!option.choices.some((c) => c.value === value)) return { error: `Invalid choice for ${option.label}` };
    out[key] = value;
  }
  return { settings: out };
}

/** Validate ticked house rules. Returns { rules } or { error }. */
function cleanHouseRules(known, input) {
  if (!isObj(input)) return { error: 'house_rules_json must be an object' };
  const out = {};
  for (const [k, v] of Object.entries(input)) {
    if (!known.includes(k)) return { error: `Unknown house rule: ${k}` };
    if (typeof v !== 'boolean') return { error: `House rule ${k} must be true or false` };
    out[k] = v;
  }
  return { rules: out };
}

// ── Scoring one game ─────────────────────────────────────────────────────────

/** What's wrong with these side scores, or null. One entry per side/player. */
function scoreError(cfg, scores, gameType) {
  const s = cfg.scoring;
  const who = gameType === '2v2' ? 'team' : 'player';
  if (scores.some((n) => !isInt(n))) return `Enter a score for every ${who}`;
  if (scores.some((n) => Math.abs(n) > MAX_SCORE)) return 'Score seems too high';
  const best = Math.max(...scores);
  if (scores.filter((n) => n === best).length > 1) {
    return s.winMin != null && best >= s.winMin ? `Only one ${who} can reach ${best}` : 'Games cannot end in a tie';
  }
  if (s.winMin != null && s.winMin === s.winMax && best !== s.winMin) return `The winner must finish on ${s.winMin}`;
  if (s.winMin != null && best < s.winMin) return `The winner needs at least ${s.winMin}`;
  if (s.winMax != null && best > s.winMax) return `The winner can't have more than ${s.winMax}`;
  const losers = scores.filter((n) => n !== best);
  if (s.loseMin != null && losers.some((n) => n < s.loseMin)) {
    return s.loseMin === 0 ? "Scores can't be negative" : `Losing scores must be at least ${s.loseMin}`;
  }
  if (s.loseMax != null && losers.some((n) => n > s.loseMax)) return `Losing scores can't be more than ${s.loseMax}`;
  return null;
}

/** Every special result a losing score triggers, most severe first. */
function specialsFor(cfg, loserScore) {
  return cfg.specials
    .filter((s) => loserScore < s.loserUnder)
    .sort((a, b) => a.loserUnder - b.loserUnder);
}

/**
 * The special results to show on a saved game: for each beaten player, only the
 * most severe one ("double skunk", not "double skunk + skunk"). Needs the
 * game's participants with `stats` attached.
 * Returns [{ special, players: [participant] }].
 */
function specialsInGame(cfg, participants) {
  const severe = [...cfg.allSpecials].sort((a, b) => a.loserUnder - b.loserUnder);
  const out = [];
  for (const special of severe) {
    const players = participants.filter((p) => {
      const worst = severe.find((s) => p.stats?.[`${s.key}:against`]);
      return worst?.key === special.key;
    });
    if (players.length) out.push({ special, players });
  }
  return out;
}

/** Finishing places, best score first. Level scores share a place: 1, 2, 2. */
function placesFor(scores) {
  return scores.map((s) => 1 + scores.filter((o) => o > s).length);
}

function readStat(def, raw) {
  if (raw === undefined || raw === null || raw === '' || raw === false) return { value: 0 };
  if (raw === true) return { value: 1 };
  const n = Number(raw);
  const max = def.kind === 'tick' ? 1 : (def.max ?? 999);
  if (!isInt(n) || n < 0 || n > max) return { error: `${def.name} must be ${max === 1 ? 'yes or no' : `0 to ${max}`}` };
  return { value: n };
}

/**
 * Work out a whole result.
 *
 * players: [{ user_id, team (1|2, ignored for ffa), score, stats: { key: n } }]
 * Returns { error } or { rows, stats } where rows are game_participants values
 * and stats are game_stats values.
 *
 * Free-for-all is stored the way Pool's cutthroat is: the winner on team 1,
 * everyone else on team 2, plus a finishing place, so queries that compare
 * "my team" with "the other team" keep working.
 *
 * Special results are saved as rows too (`skunk` for the winner, with how many
 * were dished out; `skunk:against` for the player on the wrong end) so that
 * changing a league's settings never rewrites games already played.
 */
function scoreGame(cfg, { game_type, players }) {
  const isFfa = game_type === 'ffa';
  if (!cfg.gameTypes.includes(game_type)) return { error: 'Invalid game_type' };
  if (!Array.isArray(players) || !players.length) return { error: 'Players required' };
  if (players.some((p) => !isInt(p?.user_id))) return { error: 'Select all players' };
  if (new Set(players.map((p) => p.user_id)).size !== players.length) {
    return { error: 'A player cannot appear twice in one game' };
  }

  let sides;
  if (isFfa) {
    const { min, max } = cfg.ffa;
    if (players.length < min || players.length > max) {
      return { error: min === max ? `${cfg.formatLabels.ffa} needs exactly ${min} players` : `${cfg.formatLabels.ffa} needs ${min} to ${max} players` };
    }
    sides = players.map((p) => ({ members: [p], score: p.score }));
  } else {
    const size = game_type === '2v2' ? 2 : 1;
    sides = [1, 2].map((team) => {
      const members = players.filter((p) => p.team === team);
      return { members, score: members[0]?.score };
    });
    if (players.length !== size * 2 || sides.some((s) => s.members.length !== size)) {
      return { error: `${cfg.formatLabels[game_type]} needs exactly ${size} player${size === 1 ? '' : 's'} per ${size === 1 ? 'side' : 'team'}` };
    }
  }

  const scores = sides.map((s) => s.score);
  const err = scoreError(cfg, scores, game_type);
  if (err) return { error: err };

  const places = placesFor(scores);
  const winner = places.indexOf(1);
  const rows = [];
  const stats = [];
  const given = {};

  for (let i = 0; i < sides.length; i++) {
    const won = i === winner;
    const team = isFfa ? (won ? 1 : 2) : i + 1;
    for (const p of sides[i].members) {
      rows.push({
        user_id: p.user_id, team, score: scores[i], is_winner: won ? 1 : 0,
        placement: isFfa ? places[i] : null,
      });
    }
    if (!won) {
      for (const special of specialsFor(cfg, scores[i])) {
        given[special.key] = (given[special.key] || 0) + 1;
        for (const p of sides[i].members) {
          stats.push({ user_id: p.user_id, team, stat_key: `${special.key}:against`, value: 1 });
        }
      }
    }
    for (const stat of cfg.stats) {
      // A free-for-all side is one person, so "team" stats are theirs too.
      const teamOwned = stat.owner === 'team' && !isFfa;
      for (const p of teamOwned ? sides[i].members.slice(0, 1) : sides[i].members) {
        const { value, error } = readStat(stat, p.stats?.[stat.key]);
        if (error) return { error };
        if (value) stats.push({ user_id: teamOwned ? null : p.user_id, team, stat_key: stat.key, value });
      }
    }
  }
  const unknown = players.flatMap((p) => Object.keys(p.stats || {})).find((k) => !cfg.stats.some((s) => s.key === k));
  if (unknown !== undefined) return { error: `Unknown stat: ${unknown}` };

  for (const [key, count] of Object.entries(given)) {
    for (const p of sides[winner].members) {
      stats.push({ user_id: p.user_id, team: isFfa ? 1 : winner + 1, stat_key: key, value: count });
    }
  }
  // Best finish first, so a free-for-all reads 1st, 2nd, 3rd everywhere.
  if (isFfa) rows.sort((a, b) => a.placement - b.placement);
  return { rows, stats };
}

/**
 * Rating boost for a two-sided win: 1.0× for the closest result up to 1.5× at
 * this game's "blowout" margin.
 */
function marginMultiplier(scoring, winnerScore, loserScore) {
  if (!scoring.blowout) return 1;
  const margin = Math.max(0, (winnerScore || 0) - (loserScore || 0));
  return 1 + 0.5 * Math.min(1, margin / scoring.blowout);
}

// ── Validation ───────────────────────────────────────────────────────────────

function checkScoring(s, errors, where) {
  if (!isObj(s)) { errors.push(`${where}: missing`); return; }
  for (const k of ['target', 'winMin', 'winMax', 'loseMin', 'loseMax', 'blowout', 'close']) {
    if (s[k] != null && (!isInt(s[k]) || Math.abs(s[k]) > MAX_SCORE)) errors.push(`${where}: ${k} must be a whole number`);
  }
  if (s.winMin != null && s.winMax != null && s.winMin > s.winMax) errors.push(`${where}: winning score range is backwards`);
  if (s.loseMin != null && s.loseMax != null && s.loseMin > s.loseMax) errors.push(`${where}: losing score range is backwards`);
  if (s.blowout != null && s.blowout < 1) errors.push(`${where}: blowout must be at least 1`);
}

/** Every problem with a definition ([] = valid). */
function validateDefinition(def) {
  const errors = [];
  if (!isObj(def)) return ['Definition must be an object'];
  if (!KEY_RE.test(def.key || '')) errors.push('key must be lowercase letters, numbers and underscores');
  if (!isText(def.name, 40)) errors.push('name is required (40 characters or fewer)');
  if (def.tagline != null && (typeof def.tagline !== 'string' || def.tagline.length > 120)) errors.push('tagline must be 120 characters or fewer');
  // The emoji lands in an SVG favicon, so markup characters are never allowed.
  if (!isText(def.emoji, 16) || /[<>&"'\w\s]/.test(def.emoji)) errors.push('emoji must be a single emoji');
  if (!THEMES[def.theme]) errors.push('theme must be one of the ready-made themes');
  if (def.aliases != null && (!Array.isArray(def.aliases) || def.aliases.some((a) => !isText(a, 40)))) errors.push('aliases must be short names');

  if (!isObj(def.formats)) errors.push('formats are required');
  else {
    const keys = Object.keys(def.formats);
    if (!keys.length) errors.push('at least one format is required');
    for (const f of keys) {
      if (!FORMATS.includes(f)) { errors.push(`unknown format: ${f}`); continue; }
      if (!isText(def.formats[f]?.label, 24)) errors.push(`${f}: label is required (24 characters or fewer)`);
      if (f === 'ffa') {
        const { min, max } = def.formats.ffa || {};
        if (!isInt(min) || !isInt(max) || min < 3 || max > MAX_FFA || min > max) errors.push(`ffa: players must be between 3 and ${MAX_FFA}`);
      }
    }
  }

  checkScoring(def.scoring, errors, 'scoring');

  // Specials and stats share one key space: both become game_stats rows.
  const keys = new Set();
  const claim = (key, where) => {
    if (!KEY_RE.test(key || '')) errors.push(`${where}: key must be lowercase letters, numbers and underscores`);
    else if (keys.has(key)) errors.push(`${where}: "${key}" is used twice`);
    keys.add(key);
  };
  for (const s of def.specials || []) {
    claim(s.key, 'special result');
    if (!isText(s.name, 30)) errors.push(`special result ${s.key}: name is required`);
    if (!isText(s.emoji, 16)) errors.push(`special result ${s.key}: emoji is required`);
    if (!isInt(s.loserUnder)) errors.push(`special result ${s.key}: needs a score line`);
  }
  for (const s of def.stats || []) {
    claim(s.key, 'stat');
    if (!isText(s.name, 30)) errors.push(`stat ${s.key}: name is required`);
    if (!isText(s.emoji, 16)) errors.push(`stat ${s.key}: emoji is required`);
    if (!['player', 'team'].includes(s.owner)) errors.push(`stat ${s.key}: must belong to a player or a team`);
    if (!['tick', 'counter'].includes(s.kind)) errors.push(`stat ${s.key}: must be a tick or a counter`);
  }
  const badgeKeys = new Set();
  for (const b of def.badges || []) {
    if (!KEY_RE.test(b.key || '') || badgeKeys.has(b.key)) errors.push(`badge ${b.key}: needs its own key`);
    badgeKeys.add(b.key);
    if (!isText(b.name, 30) || !isText(b.emoji, 16) || !isText(b.description, 120)) errors.push(`badge ${b.key}: name, emoji and description are required`);
    if (b.on !== 'wins' && !keys.has(b.on)) errors.push(`badge ${b.key}: counts something this game doesn't track`);
    if (!isInt(b.target) || b.target < 1) errors.push(`badge ${b.key}: target must be 1 or more`);
  }
  for (const s of def.rules || []) {
    if (!isText(s.heading, 60) || !Array.isArray(s.items) || !s.items.length) { errors.push('each rules section needs a heading and at least one line'); continue; }
    if (s.items.some((i) => !isText(typeof i === 'string' ? i : i?.text, 400))) errors.push(`rules "${s.heading}": lines must be 400 characters or fewer`);
  }
  const houseKeys = new Set();
  for (const h of def.houseRules || []) {
    if (!KEY_RE.test(h.key || '') || houseKeys.has(h.key)) errors.push(`house rule ${h.key}: needs its own key`);
    houseKeys.add(h.key);
    if (!isText(h.label, 60) || !isText(h.text, 300)) errors.push(`house rule ${h.key}: label and text are required`);
  }
  for (const o of def.options || []) {
    if (!KEY_RE.test(o.key || '') || o.key === 'formats') { errors.push('option: invalid key'); continue; }
    if (!isText(o.label, 60)) errors.push(`option ${o.key}: label is required`);
    if (!Array.isArray(o.choices) || o.choices.length < 2) { errors.push(`option ${o.key}: needs at least two choices`); continue; }
    if (!o.choices.some((c) => c.value === o.default)) errors.push(`option ${o.key}: default must be one of its choices`);
    for (const c of o.choices) {
      if (!isText(c.label, 60)) errors.push(`option ${o.key}: every choice needs a label`);
      if (isObj(def.scoring)) checkScoring(applyOptions(def, { [o.key]: c.value }).scoring, errors, `option ${o.key} = ${c.value}`);
    }
  }
  return errors;
}

module.exports = {
  THEMES, TEAM_FORMATS, FORMATS, MAX_FFA,
  validateDefinition, resolveDefinition, scoringSettings, cleanSettings, cleanHouseRules,
  scoreGame, scoreError, specialsFor, specialsInGame, placesFor, marginMultiplier,
};
