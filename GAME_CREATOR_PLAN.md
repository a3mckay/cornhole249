# Game Creator Plan: add any game or sport from the site

**Status:** Step 1 (engine + Cribbage) live 2026-12-21. Step 2 approved 2026-12-22: 2a (formats) built on `feat/game-engine-formats`, 2b (the creator) next. Step 3 needs its own go.
**Written:** 2026-12-21
**Builds on:** `EUCHRE_PLAN.md`, `MULTISPORT_MERGE_PLAN.md`
**Trunk:** `origin/main` @ `472fb4f` (PR #22). All work branches from `origin/main`.

**Goal:** anyone can create a game type (Cribbage, darts, Mario Kart…) on the site, going through the same
decisions we made by hand for Euchre. Once approved, it is a tile everyone can pick in Create League.

---

## 0. Decisions (from the 2026-12-21 Q&A)

| Topic | Decision |
|---|---|
| What becomes public | **The game type only.** The creator's league, players and results keep their own privacy setting. |
| Setup style | **AI draft, then edit.** Type a name, Claude fills in everything, the user reviews each step. Manual if AI is unavailable. |
| Publishing | Usable **in the creator's own leagues straight away**; public once Andrew approves it. |
| Who can create | **First game type free, then Pro.** |
| Editing a public game | **Only Andrew.** |
| League differences | **The creator marks what leagues can adjust** (target score, formats, optional house rules). |
| Player setups | 1v1, 2v2, **bigger teams**, **free-for-all**, and **ties** (switched on per game). |
| Team sports | **Named teams and player records.** **Rosters are optional.** |
| Scorecard stats | Each stat belongs to a **team or a player**, chosen per stat. |
| Score entry | Final result, with **optional round-by-round** the creator can switch on. |
| Badges | **Custom badges from stats** (name, emoji, target), plus the shared ones. |
| Look | **Any emoji + a ready-made colour theme.** No image uploads. |
| Allowed grey areas | Drinking games, gambling-style games (no money handled), combat sports, crude or jokey names. |
| Never allowed | Games built on serious injury, death or demeaning people (Russian roulette, midget tossing), slurs and hateful content, sexual content involving minors. |
| Flagging | **Clear violations are refused with a reason. Unsure ones are held** and can't be used until Andrew decides. |
| Launch games | Cribbage, Horseshoes, Darts, Shuffleboard, Curling, Mahjong, Mario Kart, Smash Bros. |
| Order | **Cribbage first**, then the creator, then the other seven. |

### Cribbage (your league)
| Topic | Decision |
|---|---|
| Formats | Singles and three-player. |
| Three-player result | Enter **all three scores**; the site works out 1st, 2nd and 3rd. |
| Skunks | Under 91 = 🦨 skunk, under 61 = double skunk. **Bragging rights only**, no extra standings points. |
| 29 hand | An optional tick per player. No other high-hand tracking. |
| Look | Navy + brass, 🃏. |

### My readings (correct me if any are wrong)
1. **Partners Cribbage** isn't needed by your league, but the shared game will offer it as a format other leagues can turn on.
2. **Skunks in three-player:** anyone who finishes under the line is skunked, and the winner is credited for each.
3. **Cribbage to 61** is an allowed league setting. The skunk line becomes 31, with no double skunk.
4. **Round-by-round is off for Cribbage.** Entering every hand would be slow.
5. **"Pro"** means what it does for the league limit: you own a Pro league or have a Venue plan. Admins are unlimited. Abandoned drafts and refused games don't use up the free one.
6. **Series, tournaments and odds** work for custom 1v1 and 2v2 games. Free-for-all and bigger-team games hide them for now.
7. **Cornhole, Pool and Euchre stay hand-built** and don't change.

---

## 1. What the code needs first

The registry (`sports.js`), per-sport ratings, House boards and theming already work for any sport. These don't:

| # | Today | Why it matters | Fix |
|---|---|---|---|
| 1 | Sports live in two code files kept in sync by hand | Users can't add one | Definitions stored in the database and sent to the client |
| 2 | Unknown sports silently become **Cornhole** (`getSport` fallback, both sides) | A custom league could flash or save as Cornhole | Load the definition before the league renders; the server refuses unknown sports |
| 3 | `leagues.sport` only accepts six listed names | Blocks every new key | Drop the CHECK; validate against stored definitions |
| 4 | Scores over **99** are rejected on logging and editing | **Cribbage is to 121** | Per-game score limits |
| 5 | Losses are worked out as "games minus wins" in about 15 places (standings, profiles, stats, House, exports, share images, digest) | **Every tie would count as a loss for both sides** | Record draws explicitly; update each place |
| 6 | Games are `1v1`, `2v2` or `cutthroat`; finishing place stops at 3 | No teams of 4, no 12-player Mario Kart | Add `team` and `ffa` types; widen placement |
| 7 | Rating swing is tuned for short games (maximum at a 10-point margin) | In Cribbage nearly every win would hit the maximum | Swing scaled per game (§2.3) |
| 8 | Euchre's stats are dedicated columns | Can't add a column per game | One generic stats table |
| 9 | Badges, rules pages and favicons are hand-written per sport | Same | Built from the definition |

---

## 2. Design

### 2.1 What a game definition holds
Exactly what the wizard asks for, saved as one validated record:

- **Identity:** name, other names (for search), one-line description, emoji, colour theme, indoor/outdoor (drives weather).
- **Formats:** any of 1v1, 2v2, teams (min–max per side, uneven allowed), free-for-all (min–max players, up to 12).
- **Result:** highest score wins, lowest score wins, finishing order, or win/loss only. Ties on/off.
- **Scoring:** target score, winning and losing limits, win-by, whether negative scores are allowed.
- **Rounds (optional):** what a round is called (end, leg, race, hand), how many, and whether the total is the sum or rounds won.
- **Special results:** a name, emoji and rule, e.g. "🦨 Skunk: loser under 91".
- **Stats:** name, emoji, team or player, counter or tick, optional maximum, and where it shows (card, standings, profile).
- **Badges:** name, emoji, and a target on a stat, special result or wins.
- **Rules page:** headed sections of plain text, plus optional house rules leagues can tick.
- **League-adjustable settings:** which of the above a league admin may change, and the allowed values.

A definition is **data, never code**. Rules and names are always shown as plain text, so nobody can inject HTML or scripts.

### 2.2 Database (all additive)
| Table | Purpose |
|---|---|
| `sports` | Permanent key, name, status, creator, definition, version, review notes |
| `sport_drafts` | Unfinished wizard sessions, so people can leave and come back |
| `game_stats` | One row per stat per game, owned by a team or a player |
| `game_rounds` | Round-by-round scores |
| `league_teams`, `league_team_members` | Named teams and optional rosters |
| `leagues.sport_settings_json` | A league's chosen adjustable settings |
| `games` additions | Draw flag, each side's score, each side's named team |

- **Keys never change**, because ratings and leagues point at them. Renaming only changes the display name.
- **Free-for-all** follows the Cutthroat pattern: winner on side 1, everyone else on side 2, plus a finishing place. Existing queries keep working.
- **Games logged by team name only** hold the score on the game itself, so they count in the team table but not in player records or ratings.
- Each game keeps **the definition version it was logged under**, so later edits can't rewrite history.

### 2.3 Ratings
- **Two sides:** same Elo as today. The margin boost still runs from 1.0× to 1.5×, but the full boost is set per game. For Cribbage that is a 61-point win: a 31-point win is about 1.25× and a 5-point win about 1.04×.
- **Free-for-all:** Cutthroat's "share of the finish" method, extended beyond three players. Three-player Cribbage uses Cutthroat's exact numbers. Tests will confirm that winning always beats finishing second.
- **Ties:** each side scores half; no margin boost. In standings a draw is half a win for win %, and 1 point (a win is 2).
- **Win/loss only:** no margin boost.

### 2.4 The creator, step by step
Entry points: a **"Don't see your game? Create it"** tile in Create League, and a button on the House page.

1. **Name it.** We search existing games first, including other names. "Crib" suggests Cribbage: *"This already exists. Use it?"*
2. **Drafting.** Claude fills in every step in the background, with a **"Set it up myself"** option.
3. **Who plays?** Formats and team sizes, shown as picture cards.
4. **How do you win?** Result type, target, ties, rounds, with a plain-English summary: *"First to 121. Highest score wins. No ties."*
5. **What's worth tracking?** Stats, special results and badges as cards to keep, edit or remove. Suggests three or fewer stats to keep logging quick.
6. **Rules.** Editable sections and house rules, plus "leagues can change…" switches.
7. **Look.** Emoji and theme, with a live preview of the navbar, a result card and the browser tab icon.
8. **Try it.** Log a pretend game on the real score screen and see the card and standings. Nothing is saved.
9. **Finish.** Content check, then straight into Create League with the new game selected.

Progress saves at every step. Everything is designed for a phone (375 px) first. A help article and first-time tips explain each step.

### 2.5 AI draft
- One request per draft, returning structured data that we **validate against the same rules as manual entry**. An invalid or refused draft falls back to the manual steps with a clear message.
- **Model:** Claude Opus 5.6. My estimate is roughly **10¢ per draft** and 2¢ per content check, to be measured before launch. The model keeps request data for 30 days, so we send only what the user typed about the game, never names, emails or league details.
- **Limits:** 5 drafts per person per day, plus a site-wide daily cap you can change. Past either limit, manual setup still works.
- AI-written rules can be wrong. The review step says so, and you see the full rules before approving.
- The installed Anthropic package is older than this model, so it may need an update. The weekly digest shares it and gets re-tested.

### 2.6 Content check and approval
The check runs on the **final edited version**, and again after any edit, so nobody can pass with a clean draft and then change it.

| Result | What happens |
|---|---|
| Fine | Usable in the creator's leagues; joins your approval queue |
| Unsure, or the check couldn't run | Held. Not usable until you decide |
| Clear violation | Refused with a reason. The creator can edit and retry |

**Admin → Games** shows a preview, rules, the check's reasoning, possible duplicates and the creator. Your actions:
- **Approve** (you can edit first): public for everyone.
- **Keep private:** fine, but not for everyone, such as a duplicate. The creator's leagues carry on.
- **Block:** hidden from Create League. Existing leagues keep their history but can't log new games.

You get an email when something is waiting, and the creator gets one when you decide. Public games also have a **Report** link.

**Edits:** while private, creators can edit. Once public, only you can. Changes that would invalidate logged games, such as removing a used format or stat, are blocked for everyone.

---

## 3. Build order

### Step 1: Engine + Cribbage (one PR)
Stored definitions, client loading, score limits, free-for-all, special results, stats, badges, league-adjustable
settings, generated rules page and icon, scaled ratings. **Cribbage ships as the first stored game.**

Covers logging, editing, both approval modes, standings (Singles, Three-player, All), profiles, stats, Hall of Fame, House,
share images, digest and exports. Singles also gets series, tournaments and odds.

**After this step you can start your Cribbage league.**

### Step 2: The creator (two PRs)
- **2a:** ties, bigger teams, named teams and rosters, round-by-round, low score wins, win/loss only.
- **2b:** the wizard, AI draft, content check, free/Pro limit, admin approval, emails, help article.

### Step 3: The other seven (one PR)
Built through the real creator, which doubles as its final test. Starting points for your sign-off:

| Game | Formats | How you win | Extras |
|---|---|---|---|
| Horseshoes | 1v1, 2v2 | First to 21 (adjustable) | Ringers per player |
| Darts | 1v1, 2v2, free-for-all | 501 or 301 down to zero; optional legs | 180s per player |
| Shuffleboard (table) | 1v1, 2v2 | First to 15 (adjustable) | Hangers |
| Curling | Teams of 4, 2v2 | Most points after 8 ends (adjustable); ties optional; end by end | Biggest end |
| Mahjong | Free-for-all (4) | Most points; negatives allowed | Hands won |
| Mario Kart | Free-for-all (2–12) | Most points; optional race by race | Race wins |
| Smash Bros. | 1v1, 2v2, free-for-all | Win, or finishing order | Stocks left |

Mario Kart and Smash Bros. use only their names and an emoji, no logos or artwork.

---

## 4. Lessons from Pool and Euchre, applied

| Past problem | Guardrail |
|---|---|
| Migrations that never ran in production | Existing registration test, plus the full chain run twice on a real local Postgres |
| Cornhole features leaking into other sports | Custom games are driven only by their definition. A test loads every screen with a made-up game and fails on any Cornhole wording |
| Links bouncing out of the league | Walkthrough taps every nav link and checks the address stays in the league |
| Extras lost on edits or double submission | Stats owned by a team or player; tests for winner flips and both approval modes |
| Copy rewritten after launch | You sign off Cribbage's wording in step 1, the wizard's in step 2, and all seven games' rules in step 3 |
| Local `.env` points at the live database | Never used. Tests run with `DATABASE_URL=` blank, and Postgres checks use a local database |

## 5. Done means
- All existing tests pass, with new ones for each decision above. Cornhole, Pool and Euchre ratings are **identical before and after**.
- Phone and desktop walkthroughs of the new flow, plus a regression pass on the three existing sports, with screenshots for you.
- Step 2 also gets a content-check test set: clear violations, all four allowed grey areas, and attempts to trick the check.
- You merge each PR.

## 6. Not included
- Live scorekeeping during play.
- Image or logo uploads for games.
- Tournaments, series and odds for free-for-all and bigger teams.
- Merging two duplicate games that both already have leagues.
- Rebuilding Cornhole, Pool or Euchre on the new engine.

## 7. Noticed while planning (existing issues, not part of this)
- **All four CSV exports look broken in production.** Standings, players and stats treat `is_winner` as true/false, but the column
  is a number, and Postgres 16 rejects those expressions (confirmed on a throwaway local database). The games export reads
  `games.score_team1`, a column no migration creates. The live site was not tested.
- Three rating rebuilds count pending and disputed games: at startup, after a league is deleted and after a tournament result.
  Logging a game counts only official ones, so ratings can shift after a restart.
- Every logged game replays the rating history of **all** leagues. Fine now, but it will slow down as leagues multiply. Step 1
  should limit it to the sport being logged.
