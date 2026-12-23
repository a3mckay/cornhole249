/**
 * Who may confirm a result somebody else entered. Pure: rosters are passed in.
 *
 * Normally that is a player from the other side. A game logged by team name
 * alone has no players, so the teams' rosters stand in for them. Rosters are
 * optional, so without one it falls to any other league member, and a league
 * admin can always step in: such a game must never get stuck.
 */

/** Same side: teammates, or in a free-for-all only the person themself. */
const sameSide = (gameType, a, b) => (gameType === 'ffa' ? a.user_id === b.user_id : a.team === b.team);

/**
 * rosters: { 1: [user_id], 2: [user_id] }
 * viewer:  { id, isMember, isAdmin }
 */
function canConfirm({ gameType, participants, rosters, submitterId, viewer }) {
  if (!viewer?.id || viewer.id === submitterId) return false;
  if (participants.length) {
    const me = participants.find((p) => p.user_id === viewer.id);
    const them = participants.find((p) => p.user_id === submitterId);
    return !!me && !(them && sameSide(gameType, me, them));
  }
  if (!viewer.isMember) return false;
  if (viewer.isAdmin) return true;
  const on = (team, id) => (rosters?.[team] || []).includes(id);
  // Which team the submitter speaks for; nobody's, if they're on both or neither.
  const theirs = on(1, submitterId) === on(2, submitterId) ? null : (on(1, submitterId) ? 1 : 2);
  if (theirs) {
    const other = 3 - theirs;
    return rosters[other]?.length ? on(other, viewer.id) : !on(theirs, viewer.id);
  }
  const anyRoster = rosters?.[1]?.length || rosters?.[2]?.length;
  return anyRoster ? on(1, viewer.id) || on(2, viewer.id) : true;
}

module.exports = { canConfirm, sameSide };
