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
 * How a game is won (`result`):
 *   high    most points (the default)      low   fewest points (golf, darts)
 *   places  the order everyone finished in win   just who won, no scores
 * `scoring.ties` allows a draw. `rounds` lets people enter ends, legs or races
 * one by one, and the total is worked out from them.
 *
 * The client mirrors the last one's rules in client/src/lib/gameScoring.js for
 * live feedback; server/__tests__/shared/scoringCases.json keeps them in step.
 */

const TEAM_FORMATS = ['1v1', '2v2'];
// 'team' is a side of any size the game allows. Series, tournaments and odds
// need fixed pairs, so they only know about TEAM_FORMATS.
const FORMATS = [...TEAM_FORMATS, 'team', 'ffa'];
const RESULTS = ['high', 'low', 'places', 'win'];
const MAX_FFA = 12;
const MAX_TEAM = 20;
const MAX_ROUNDS = 40;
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
/** Do the numbers mean anything, or only who won? */
const hasScores = (result) => result !== 'places' && result !== 'win';
const isText = (v, max) => typeof v === 'string' && v.trim().length > 0 && v.length <= max;

// ── Settings → config ────────────────────────────────────────────────────────

/** The choice a league's settings pick for an option (its default when unset). */
function chosenValue(option, settings) {
  const v = settings?.[option.key];
  return option.choices.some((c) => c.value === v) ? v : option.default;
}

/** Definition with the chosen options' changes applied. */
function applyOptions(def, settings) {
  let scoring = { ...def.scoring };
  let specials = (def.specials || []).map((s) => ({ ...s }));
  let rounds = def.rounds ? { total: 'sum', best: 'high', ...def.rounds } : null;
  for (const option of def.options || []) {
    const choice = option.choices.find((c) => c.value === chosenValue(option, settings));
    if (!choice?.set) continue;
    if (choice.set.scoring) scoring = { ...scoring, ...choice.set.scoring };
    if (choice.set.rounds && rounds) rounds = { ...rounds, ...choice.set.rounds };
    for (const [key, change] of Object.entries(choice.set.specials || {})) {
      specials = change === null
        ? specials.filter((s) => s.key !== key)
        : specials.map((s) => (s.key === key ? { ...s, ...change } : s));
    }
  }
  return { scoring, specials, rounds };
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
function fillTokens(text, scoring, specials, rounds) {
  return String(text)
    .replace(/\{target\}/g, scoring.target ?? '')
    .replace(/\{rounds\}/g, rounds?.max ?? '')
    .replace(/\{line:([a-z0-9_]+)\}/g, (m, key) => {
      const s = specials.find((x) => x.key === key);
      return s?.loserUnder ?? s?.loserOver ?? m;
    });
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
  const { scoring, specials, rounds } = applyOptions(def, settings);
  const result = def.result || 'high';
  const on = enabledFormats(def, settings);
  const theme = THEMES[def.theme] || Object.values(THEMES)[0];
  const offered = FORMATS.filter((f) => def.formats[f]);
  const has = new Set([...on, ...(scoring.ties ? ['ties'] : []), ...(rounds ? ['rounds'] : []), ...specials.map((s) => s.key), ...(def.stats || []).map((s) => s.key)]);

  const rules = (def.rules || [])
    .filter((s) => !s.needs || has.has(s.needs))
    .map((s) => ({
      heading: s.heading,
      items: s.items
        .filter((i) => typeof i === 'string' || !i.needs || has.has(i.needs))
        .map((i) => fillTokens(typeof i === 'string' ? i : i.text, scoring, specials, rounds)),
    }))
    .filter((s) => s.items.length);

  return {
    key: def.key,
    displayName: def.name,
    tagline: def.tagline || '',
    emoji: def.emoji,
    accent: { ...theme.accent },
    outdoor: !!def.outdoor,
    // 'points': scores mean something. 'result': only who won, or in what order.
    scoreModel: hasScores(result) ? 'points' : 'result',
    result,
    rounds,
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
    team: def.formats.team
      ? { min: def.formats.team.min, max: def.formats.team.max, uneven: !!def.formats.team.uneven, named: !!def.formats.team.named }
      : null,
    scoringRules: false,
    raceToTarget: false,
    variants: null,
    // Within this many points counts as a close game.
    scoring: { ...scoring, ties: !!scoring.ties, close: scoring.close ?? 3 },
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

/** What one side is called in an error message. */
const sideWord = (gameType) => (gameType === '2v2' || gameType === 'team' ? 'team' : 'player');

/** What's wrong with these side scores, or null. One entry per side/player. */
function scoreError(cfg, scores, gameType) {
  const s = cfg.scoring;
  const who = sideWord(gameType);
  if (scores.some((n) => !isInt(n))) return `Enter a score for every ${who}`;
  if (scores.some((n) => Math.abs(n) > MAX_SCORE)) return 'Score seems too high';
  if (!s.negatives && scores.some((n) => n < 0)) return "Scores can't be negative";
  const low = cfg.result === 'low';
  const best = low ? Math.min(...scores) : Math.max(...scores);
  const losers = scores.filter((n) => n !== best);
  const tied = scores.length - losers.length > 1;
  if (tied && !s.ties) {
    return s.winMin != null && (low ? best <= s.winMin : best >= s.winMin) ? `Only one ${who} can reach ${best}` : 'Games cannot end in a tie';
  }
  // A draw has no winner, so the winning score doesn't apply to it.
  if (!tied) {
    if (s.winMin != null && s.winMin === s.winMax && best !== s.winMin) return `The winner must finish on ${s.winMin}`;
    if (s.winMin != null && best < s.winMin) return `The winner needs at least ${s.winMin}`;
    if (s.winMax != null && best > s.winMax) return `The winner can't have more than ${s.winMax}`;
    if (s.winBy > 1 && losers.some((n) => Math.abs(best - n) < s.winBy)) return `The winner must win by at least ${s.winBy}`;
  }
  if (s.loseMin != null && losers.some((n) => n < s.loseMin)) return `Losing scores must be at least ${s.loseMin}`;
  if (s.loseMax != null && losers.some((n) => n > s.loseMax)) return `Losing scores can't be more than ${s.loseMax}`;
  return null;
}

/** What's wrong with round-by-round scores, or null. `rounds` is one list per side. */
function roundsError(cfg, rounds) {
  const r = cfg.rounds;
  if (!r) return "This game isn't scored round by round";
  const played = rounds[0]?.length || 0;
  if (!played || rounds.some((list) => !Array.isArray(list) || list.length !== played || list.some((n) => !isInt(n)))) {
    return `Fill in every ${r.name.toLowerCase()}`;
  }
  if (played > r.max) return `No more than ${r.max} ${r.plural.toLowerCase()}`;
  if (rounds.flat().some((n) => Math.abs(n) > MAX_SCORE)) return 'Score seems too high';
  if (!cfg.scoring.negatives && rounds.flat().some((n) => n < 0)) return "Scores can't be negative";
  return null;
}

/** Each side's total from its rounds: added up, or how many it won outright. */
function roundTotals(cfg, rounds) {
  if (cfg.rounds.total !== 'won') return rounds.map((list) => list.reduce((sum, n) => sum + n, 0));
  const pick = cfg.rounds.best === 'low' ? Math.min : Math.max;
  return rounds.map((list) => list.filter((n, i) => {
    const all = rounds.map((other) => other[i]);
    return n === pick(...all) && all.filter((x) => x === n).length === 1;
  }).length);
}

/** Finishing places, best score first. Level scores share a place: 1, 2, 2. */
function placesFor(scores, result = 'high') {
  return scores.map((s) => 1 + scores.filter((o) => (result === 'low' ? o < s : o > s)).length);
}

/**
 * Who came where. One entry per side: { score } for games with scores (or
 * `rounds`, which win over a typed score), { place } for games without.
 * Returns { error } or { scores, places, draw }, where `draw` means first place
 * is shared.
 */
function judge(cfg, gameType, sides) {
  let scores;
  let places;
  if (hasScores(cfg.result)) {
    scores = sides.map((s) => s.score);
    if (sides.some((s) => s.rounds?.length)) {
      const rounds = sides.map((s) => s.rounds || []);
      const error = roundsError(cfg, rounds);
      if (error) return { error };
      scores = roundTotals(cfg, rounds);
    }
    const error = scoreError(cfg, scores, gameType);
    if (error) return { error };
    places = placesFor(scores, cfg.result);
  } else {
    const given = sides.map((s) => s.place);
    const ordered = cfg.result === 'places' && gameType === 'ffa';
    if (given.some((p) => !isInt(p) || p < 1) || !given.includes(1)) {
      return { error: ordered ? 'Give every player a finishing place' : 'Pick who won' };
    }
    places = placesFor(given, 'low');
    if (given.filter((p) => p === 1).length > 1 && !cfg.scoring.ties) {
      return { error: gameType === 'ffa' ? 'Only one player can finish first' : 'Games cannot end in a tie' };
    }
    if (ordered && given.some((p, i) => p !== places[i])) return { error: "Finishing places can't skip a number" };
    scores = null;
  }
  const draw = places.filter((p) => p === 1).length > 1;
  // Without scores the winner is stored as 1 and everyone else as 0, the way
  // Pool's 8-ball is, so "scored more than the other side" stays true.
  return { scores: scores || places.map((p) => (p === 1 && !draw ? 1 : 0)), places, draw };
}

/** Lower = more severe, for both "under 61" and "over 100". */
const severity = (s) => s.loserUnder ?? -s.loserOver;
const bySeverity = (a, b) => severity(a) - severity(b);

/** Every special result a losing score triggers, most severe first. */
function specialsFor(cfg, loserScore) {
  if (!hasScores(cfg.result)) return [];
  return cfg.specials
    .filter((s) => (s.loserUnder != null ? loserScore < s.loserUnder : loserScore > s.loserOver))
    .sort(bySeverity);
}

/**
 * The special results to show on a saved game: for each beaten player, only the
 * most severe one ("double skunk", not "double skunk + skunk"). Needs the
 * game's participants with `stats` attached.
 * Returns [{ special, players: [participant] }].
 */
function specialsInGame(cfg, participants) {
  const severe = [...cfg.allSpecials].sort(bySeverity);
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

function readStat(def, raw) {
  if (raw === undefined || raw === null || raw === '' || raw === false) return { value: 0 };
  if (raw === true) return { value: 1 };
  const n = Number(raw);
  const max = def.kind === 'tick' ? 1 : (def.max ?? 999);
  if (!isInt(n) || n < 0 || n > max) return { error: `${def.name} must be ${max === 1 ? 'yes or no' : `0 to ${max}`}` };
  return { value: n };
}

/** The two sides (or every player) of a game, or what's wrong with who's playing. */
function buildSides(cfg, game_type, players, given) {
  if (game_type === 'ffa') {
    const { min, max } = cfg.ffa;
    if (players.length < min || players.length > max) {
      return { error: min === max ? `${cfg.formatLabels.ffa} needs exactly ${min} players` : `${cfg.formatLabels.ffa} needs ${min} to ${max} players` };
    }
    return { sides: players.map((p) => ({ members: [p], score: p.score, place: p.place, rounds: p.rounds, stats: p.stats })) };
  }

  // A side's result can come with the side, or on its first player.
  const sides = [1, 2].map((team, i) => {
    const members = players.filter((p) => p.team === team);
    const own = given?.[i] || {};
    const pick = (k) => own[k] ?? members[0]?.[k];
    return { members, score: pick('score'), place: pick('place'), rounds: pick('rounds'), stats: pick('stats'), teamId: own.team_id ?? null };
  });
  const [a, b] = sides.map((s) => s.members.length);
  if (a + b !== players.length) return { error: 'Every player needs a side' };
  const label = cfg.formatLabels[game_type];

  if (game_type === 'team') {
    const { min, max, uneven, named } = cfg.team;
    if (!named && sides.some((s) => s.teamId != null)) return { error: "This game doesn't use named teams" };
    if (sides[0].teamId != null && sides[0].teamId === sides[1].teamId) return { error: "A team can't play itself" };
    if (!a && !b) {
      // Named teams can log a result without saying who played.
      return sides.every((s) => s.teamId != null) ? { sides } : { error: named ? 'Pick both teams' : 'Players required' };
    }
    if (!a || !b) return { error: 'Add the players for both teams, or for neither' };
    if (Math.min(a, b) < min || Math.max(a, b) > max) {
      return { error: min === max ? `${label} needs exactly ${min} players per team` : `${label} needs ${min} to ${max} players per team` };
    }
    if (!uneven && a !== b) return { error: 'Both teams need the same number of players' };
    return { sides };
  }

  const size = game_type === '2v2' ? 2 : 1;
  if (a !== size || b !== size) {
    return { error: `${label} needs exactly ${size} player${size === 1 ? '' : 's'} per ${size === 1 ? 'side' : 'team'}` };
  }
  return { sides };
}

/**
 * Work out a whole result.
 *
 * players: [{ user_id, team (1|2, ignored for ffa), score, place, rounds, stats: { key: n } }]
 * sides:   optional, two-sided games only: [{ team_id, score, place, rounds, stats }, …]
 * Returns { error } or
 *   rows    game_participants values (none when only team names were given)
 *   stats   game_stats values
 *   rounds  game_rounds values
 *   result  { team1_score, team2_score, winner_team (1 | 2 | 0 = draw), team1_id, team2_id }
 *
 * Free-for-all is stored the way Pool's cutthroat is: the winner on team 1,
 * everyone else on team 2, plus a finishing place, so queries that compare
 * "my team" with "the other team" keep working. When first place is shared, the
 * first of them listed is on team 1, so there is always exactly one.
 *
 * A draw is recorded per player (`is_draw`), so losses are always "played minus
 * won minus drawn", in a free-for-all too.
 *
 * Special results are saved as rows too (`skunk` for the winner, with how many
 * were dished out; `skunk:against` for the player on the wrong end) so that
 * changing a league's settings never rewrites games already played.
 */
function scoreGame(cfg, { game_type, players, sides: given }) {
  const isFfa = game_type === 'ffa';
  if (!cfg.gameTypes.includes(game_type)) return { error: 'Invalid game_type' };
  if (!Array.isArray(players) || (!players.length && game_type !== 'team')) return { error: 'Players required' };
  if (players.some((p) => !isInt(p?.user_id))) return { error: 'Select all players' };
  if (new Set(players.map((p) => p.user_id)).size !== players.length) {
    return { error: 'A player cannot appear twice in one game' };
  }
  const built = buildSides(cfg, game_type, players, given);
  if (built.error) return { error: built.error };
  const { sides } = built;

  const verdict = judge(cfg, game_type, sides);
  if (verdict.error) return { error: verdict.error };
  const { scores, places, draw } = verdict;

  const first = places.indexOf(1);
  const teamOf = (i) => (isFfa ? (i === first ? 1 : 2) : i + 1);
  // Stats and special results go to each player, or to the side as a whole when
  // nobody was named.
  const owners = (side) => (side.members.length ? side.members.map((p) => p.user_id) : [null]);
  const rows = [];
  const stats = [];
  const rounds = [];
  const givenOut = {};

  for (let i = 0; i < sides.length; i++) {
    const top = places[i] === 1;
    const team = teamOf(i);
    for (const p of sides[i].members) {
      rows.push({
        user_id: p.user_id, team, score: scores[i], is_winner: top && !draw ? 1 : 0, is_draw: top && draw ? 1 : 0,
        placement: isFfa ? places[i] : null,
      });
    }
    if (!top) {
      for (const special of specialsFor(cfg, scores[i])) {
        givenOut[special.key] = (givenOut[special.key] || 0) + 1;
        for (const user_id of owners(sides[i])) stats.push({ user_id, team, stat_key: `${special.key}:against`, value: 1 });
      }
    }
    for (const stat of cfg.stats) {
      // A free-for-all side is one person, so "team" stats are theirs too.
      const teamOwned = stat.owner === 'team' && !isFfa;
      const sources = teamOwned ? [{ user_id: null, stats: sides[i].stats }] : sides[i].members;
      for (const p of sources) {
        const { value, error } = readStat(stat, p.stats?.[stat.key]);
        if (error) return { error };
        if (value) stats.push({ user_id: p.user_id, team, stat_key: stat.key, value });
      }
    }
    (sides[i].rounds || []).forEach((score, n) => rounds.push({ round_no: n + 1, team, user_id: isFfa ? sides[i].members[0].user_id : null, score }));
  }
  const unknown = [...players, ...sides].flatMap((p) => Object.keys(p.stats || {})).find((k) => !cfg.stats.some((s) => s.key === k));
  if (unknown !== undefined) return { error: `Unknown stat: ${unknown}` };

  for (const [key, count] of Object.entries(givenOut)) {
    sides.forEach((side, i) => {
      if (places[i] !== 1) return;
      for (const user_id of owners(side)) stats.push({ user_id, team: teamOf(i), stat_key: key, value: count });
    });
  }
  // Best finish first, so a free-for-all reads 1st, 2nd, 3rd everywhere.
  if (isFfa) rows.sort((a, b) => a.placement - b.placement);
  return {
    rows, stats, rounds,
    result: isFfa ? null : {
      team1_score: scores[0], team2_score: scores[1], winner_team: draw ? 0 : first + 1,
      team1_id: sides[0].teamId, team2_id: sides[1].teamId,
    },
  };
}

/**
 * Rating boost for a two-sided win: 1.0× for the closest result up to 1.5× at
 * this game's "blowout" margin.
 */
function marginMultiplier(scoring, winnerScore, loserScore) {
  if (!scoring.blowout) return 1;
  // The winner has fewer points in a low-score game, so only the gap counts.
  const margin = Math.abs((winnerScore || 0) - (loserScore || 0));
  return 1 + 0.5 * Math.min(1, margin / scoring.blowout);
}

// ── Validation ───────────────────────────────────────────────────────────────

function checkScoring(s, errors, where, result = 'high') {
  if (!isObj(s)) { errors.push(`${where}: missing`); return; }
  for (const k of ['target', 'winMin', 'winMax', 'loseMin', 'loseMax', 'blowout', 'close', 'winBy']) {
    if (s[k] != null && (!isInt(s[k]) || Math.abs(s[k]) > MAX_SCORE)) errors.push(`${where}: ${k} must be a whole number`);
  }
  if (s.winMin != null && s.winMax != null && s.winMin > s.winMax) errors.push(`${where}: winning score range is backwards`);
  if (s.loseMin != null && s.loseMax != null && s.loseMin > s.loseMax) errors.push(`${where}: losing score range is backwards`);
  if (s.blowout != null && s.blowout < 1) errors.push(`${where}: blowout must be at least 1`);
  if (s.winBy != null && s.winBy < 1) errors.push(`${where}: win-by must be at least 1`);
  for (const k of ['ties', 'negatives']) if (s[k] != null && typeof s[k] !== 'boolean') errors.push(`${where}: ${k} must be yes or no`);
  if (!hasScores(result) && ['target', 'winMin', 'winMax', 'loseMin', 'loseMax', 'blowout', 'winBy'].some((k) => s[k] != null)) {
    errors.push(`${where}: a game without scores can't have score limits`);
  }
}

function checkRounds(r, errors, where, result) {
  if (r == null) return;
  if (!isObj(r)) { errors.push(`${where}: must be an object`); return; }
  if (!hasScores(result)) errors.push(`${where}: a game without scores can't be scored round by round`);
  if (!isText(r.name, 20) || !isText(r.plural, 20)) errors.push(`${where}: needs a name for one and for many (20 characters or fewer)`);
  if (!isInt(r.max) || r.max < 1 || r.max > MAX_ROUNDS) errors.push(`${where}: maximum must be between 1 and ${MAX_ROUNDS}`);
  if (r.total != null && !['sum', 'won'].includes(r.total)) errors.push(`${where}: total must be the sum or the number won`);
  if (r.best != null && !['high', 'low'].includes(r.best)) errors.push(`${where}: best must be high or low`);
  if (r.total === 'won' && result === 'low') errors.push(`${where}: winning the most ${String(r.plural).toLowerCase()} needs the highest total to win`);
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

  const result = def.result || 'high';
  if (!RESULTS.includes(result)) errors.push('result must be highest score, lowest score, finishing order or win/loss');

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
      if (f === 'team') {
        const { min, max } = def.formats.team || {};
        if (!isInt(min) || !isInt(max) || min < 1 || max < 2 || max > MAX_TEAM || min > max) errors.push(`team: each side must have between 1 and ${MAX_TEAM} players`);
      }
    }
  }

  checkScoring(def.scoring, errors, 'scoring', result);
  checkRounds(def.rounds, errors, 'rounds', result);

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
    const line = result === 'low' ? 'loserOver' : 'loserUnder';
    if (!hasScores(result)) errors.push(`special result ${s.key}: this game has no scores to go by`);
    else if (!isInt(s[line]) || (s.loserUnder != null && s.loserOver != null)) errors.push(`special result ${s.key}: needs a score line`);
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
      if (!isObj(def.scoring)) continue;
      const applied = applyOptions(def, { [o.key]: c.value });
      checkScoring(applied.scoring, errors, `option ${o.key} = ${c.value}`, result);
      if (isObj(def.rounds)) checkRounds(applied.rounds, errors, `option ${o.key} = ${c.value}`, result);
    }
  }
  return errors;
}

/** "29 hand" → "29 hands", but "Blank ends" stays as it is. */
const pluralName = (name) => (/s$/i.test(name) ? name : `${name}s`);

module.exports = {
  pluralName,
  THEMES, TEAM_FORMATS, FORMATS, RESULTS, MAX_FFA, MAX_TEAM, MAX_ROUNDS,
  validateDefinition, resolveDefinition, scoringSettings, cleanSettings, cleanHouseRules,
  scoreGame, judge, scoreError, roundTotals, specialsFor, specialsInGame, placesFor, marginMultiplier,
};
