/**
 * Win–loss–draw arithmetic for display; server/lib/record.js is the other half.
 * Only stored games can end level, so built-in sports never show a draw.
 */

/** Whole-number win %, a draw counting as half a win. */
export const winPctOf = ({ gp, wins = 0, draws = 0 }) => (gp > 0 ? Math.round(((wins + draws / 2) / gp) * 100) : 0);

/** "5W–2L", or "5W–2L–1D" once there's a draw to mention. */
export const recordText = ({ wins = 0, losses = 0, draws = 0 }, sep = '–') => [
  `${wins}W`, `${losses}L`, ...(draws ? [`${draws}D`] : []),
].join(sep);
