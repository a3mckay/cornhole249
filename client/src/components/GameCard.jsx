import React from 'react';
import { Link } from 'react-router-dom';
import WeatherBadge from './WeatherBadge';
import PlacesList from './PlacesList';
import { TeamChips } from './TeamChips';
import { variantLabel, getSport, earlyLossNote, gameTypes, customGame, formatLabel } from '../sports';
import { useLeaguePath, useLeague } from '../contexts/LeagueContext';
import { lonerChip, euchreChip, gameFlourish } from '../lib/euchre';
import { specialLines, statChips, gameSides, hasScores, joinNames } from '../lib/gameScoring';

const MAX_FACES = 4;

// `team` is a named team's name; the players (if anyone was listed) go under it.
function TeamDisplay({ players, team, scoreNode, isWinner, chips }) {
  return (
    <div className={`flex items-center gap-2 px-3 py-2 rounded-xl ${isWinner ? 'bg-green-50 border border-green-200' : ''}`}>
      <div className="flex -space-x-2">
        {players.slice(0, MAX_FACES).map((p) => (
          <img
            key={p.user_id}
            src={p.avatar_url}
            alt={p.display_name}
            className="w-8 h-8 rounded-full border-2 border-white object-cover"
            onError={(e) => { e.target.src = `https://api.dicebear.com/7.x/avataaars/svg?seed=${p.display_name}`; }}
          />
        ))}
      </div>
      <div className="flex-1 min-w-0">
        <div className="font-ui font-semibold text-sm truncate" style={{ color: 'var(--color-text-primary)' }}>
          {team || (players.length > 2 ? joinNames(players.map((p) => p.display_name)) : players.map((p) => p.display_name).join(' & '))}
        </div>
        {team && players.length > 0 && (
          <div className="text-xs opacity-60 truncate" style={{ color: 'var(--color-text-secondary)' }}>
            {players.map((p) => p.display_name).join(', ')}
          </div>
        )}
        {!team && players.length <= 2 && players.some((p) => p.nickname) && (
          <div className="text-xs opacity-60 truncate" style={{ color: 'var(--color-text-secondary)' }}>
            {players.map((p) => p.nickname && `"${p.nickname}"`).filter(Boolean).join(', ')}
          </div>
        )}
        <TeamChips chips={chips} />
      </div>
      <div className="flex-shrink-0">{scoreNode}</div>
      {isWinner && <span className="text-green-600 text-sm">🏆</span>}
    </div>
  );
}

export default function GameCard({ game }) {
  const lp = useLeaguePath();
  const { sport, raceToTarget } = useLeague();
  const isOutdoor = getSport(sport).outdoor !== false;
  const team1 = game.participants?.filter((p) => p.team === 1) || [];
  const team2 = game.participants?.filter((p) => p.team === 2) || [];
  // Use the first player's score — in 2v2 all teammates share the same team score
  // Stored games can end in a draw, have no scores, or name only the teams.
  const stored = game.sport_config || customGame(sport);
  const { sides: [side1, side2], winner } = gameSides(game, stored);
  const t1Score = side1.score ?? 0;
  const t2Score = side2.score ?? 0;
  const t1Won = stored ? winner === 1 : team1[0]?.is_winner === 1;
  const t2Won = stored ? winner === 2 : !t1Won;

  // Win/loss-only games (single 8-ball, cutthroat) have no meaningful 1–0 score,
  // so show "Winner" + the loser's balls-left instead — matching GameDetail.
  // Rack/points games (cornhole, race-to-N pool) keep their numeric score.
  const isCutthroat = game.game_variant === 'cutthroat';
  const rackScored = stored ? hasScores(stored) : getSport(sport).scoreModel === 'points' || (raceToTarget != null && !isCutthroat);
  const loserBalls = (t1Won ? team2[0] : team1[0])?.balls_remaining;
  // 8-ball foul loss (early 8 / scratch on the 8) replaces the margin line.
  const earlyLoss = earlyLossNote(
    game.eight_ball_end_condition,
    (t1Won ? team2 : team1).map((p) => p.display_name).join(' & '),
    loserBalls,
  );

  // Cutthroat 2nd/3rd finishers (only when placement was recorded).
  const runnerUp = isCutthroat ? team2.find((p) => p.placement === 2) : null;
  const lastPlace = isCutthroat ? team2.find((p) => p.placement === 3) : null;

  const scoreNode = (isWinner, s) => {
    if (rackScored) {
      return (
        <div className={`text-2xl font-display tabular-nums ${isWinner ? 'text-green-700' : ''}`}
          style={{ color: isWinner ? undefined : 'var(--color-text-secondary)' }}>{s}</div>
      );
    }
    if (isWinner) {
      return <div className="font-display text-lg text-green-700 leading-tight">Winner</div>;
    }
    // Loser of a win/loss game — margin of victory is shown below the matchup.
    return null;
  };

  // Euchre flourishes: per-team loner/euchre chips + a whole-game line
  // (🦨 skunk when the losers scored 0, 😬 nail-biter on 10–9).
  const isEuchre = sport === 'euchre';
  // Stored games: extra stats as chips, special results (🦨 skunk) as lines.
  const teamChips = (team) => {
    if (stored) return statChips(stored, team, team === team1 ? side1.stats : side2.stats);
    return isEuchre && team[0]
      ? [lonerChip(team[0].loners || 0), euchreChip(team[0].euchres || 0)].filter(Boolean)
      : [];
  };
  const flourish = isEuchre
    ? gameFlourish(Math.max(t1Score, t2Score), Math.min(t1Score, t2Score), (t1Won ? team2 : team1).map((p) => p.display_name).join(' & '))
    : null;
  const flourishes = stored ? specialLines(stored, game.participants || []) : [flourish].filter(Boolean);

  const weather = game.weather || (game.weather_json ? JSON.parse(game.weather_json) : null);

  return (
    <Link to={lp(`games/${game.id}`)} className="block">
      <div
        className="card card-hover"
        style={{ background: 'var(--color-surface)' }}
      >
        {/* Header */}
        <div className="flex items-center justify-between mb-3">
          <div className="flex items-center gap-2">
            {/* Cutthroat's type duplicates the 🔪 variant badge — show only the
                variant chip for it. */}
            {/* The format badge only helps when the sport plays more than one. */}
            {game.game_type !== 'cutthroat' && gameTypes(sport).length > 1 && (
              <span
                className="px-2 py-0.5 rounded-full text-xs font-ui font-bold"
                style={{
                  background: game.game_type === '1v1' ? '#DBEAFE' : '#F3E8FF',
                  color: game.game_type === '1v1' ? '#1E40AF' : '#7E22CE',
                }}
              >
                {stored ? formatLabel(sport, game.game_type) : game.game_type.toUpperCase()}
              </span>
            )}
            {variantLabel(game.game_variant) && (
              <span
                className="px-2 py-0.5 rounded-full text-xs font-ui font-bold"
                style={{ background: 'color-mix(in srgb, var(--color-primary) 12%, transparent)', color: 'var(--color-primary)' }}
              >
                {variantLabel(game.game_variant)}
              </span>
            )}
            <span className="text-xs font-ui" style={{ color: 'var(--color-text-secondary)' }}>
              {new Date(game.played_at).toLocaleDateString('en-CA', { month: 'short', day: 'numeric', year: 'numeric' })}
            </span>
          </div>
          <div className="flex items-center gap-2">
            {weather && isOutdoor && <WeatherBadge weather={weather} size="sm" />}
            {game.venue_name && (
              <span className="text-xs font-ui" style={{ color: 'var(--color-text-secondary)' }}>
                📍 {game.venue_name}
              </span>
            )}
          </div>
        </div>

        {/* Teams */}
        {game.game_type === 'ffa' ? (
          <PlacesList participants={game.participants || []} cfg={stored} />
        ) : (
        <div className="flex flex-col gap-1.5">
          <TeamDisplay players={team1} team={side1.team?.name} scoreNode={scoreNode(t1Won, t1Score)} isWinner={t1Won} chips={teamChips(team1)} />
          <div className="text-center text-xs font-ui font-bold" style={{ color: 'var(--color-text-secondary)' }}>
            {stored && winner === 0 ? '🤝 Draw' : 'vs'}
          </div>
          <TeamDisplay players={team2} team={side2.team?.name} scoreNode={scoreNode(t2Won, t2Score)} isWinner={t2Won} chips={teamChips(team2)} />
        </div>
        )}

        {flourishes.map((line) => (
          <div key={line} className="flex justify-center mt-2">
            <span
              className="px-2.5 py-0.5 rounded-full text-xs font-ui font-bold"
              style={{ background: 'color-mix(in srgb, var(--color-primary) 12%, transparent)', color: 'var(--color-primary)' }}
            >
              {line}
            </span>
          </div>
        ))}

        {earlyLoss && (
          <div className="flex justify-center mt-2">
            <span
              className="px-2 py-0.5 rounded-full text-xs font-ui font-semibold"
              style={{ background: 'rgba(185,64,64,0.10)', color: 'var(--color-danger)' }}
            >
              {earlyLoss}
            </span>
          </div>
        )}

        {!earlyLoss && !rackScored && loserBalls != null && (
          <div className="text-center mt-2 text-xs font-ui font-semibold" style={{ color: 'var(--color-text-secondary)' }}>
            Margin of victory: {loserBalls} ball{loserBalls === 1 ? '' : 's'}
          </div>
        )}

        {isCutthroat && runnerUp && lastPlace && (
          <div className="text-center mt-2 text-xs font-ui font-semibold" style={{ color: 'var(--color-text-secondary)' }}>
            🥈 2nd: {runnerUp.display_name} · 🥉 3rd: {lastPlace.display_name}
          </div>
        )}

        {/* Latest comment */}
        {game.latest_comment && (
          <div
            className="mt-3 pt-3 border-t text-xs font-ui italic truncate"
            style={{ borderColor: 'var(--color-border)', color: 'var(--color-text-secondary)' }}
          >
            💬 {game.latest_comment.display_name}: "{game.latest_comment.body}"
          </div>
        )}
      </div>
    </Link>
  );
}
