const express = require('express');
const router = express.Router();
const { getDb } = require('../db');
const { achievementsForSport, badgeDef } = require('../lib/achievements');
const { leagueSport, storedDefinition } = require('../lib/sports');

// GET /api/achievements/:user_id
router.get('/:user_id', async (req, res) => {
  try {
    const db = getDb();
    const earned = await db
      .selectFrom('achievements')
      .select(['achievement_key', 'earned_at'])
      .where('user_id', '=', parseInt(req.params.user_id))
      .where('league_id', '=', req.leagueId)
      .orderBy('earned_at')
      .execute();

    const earnedKeys = new Set(earned.map((a) => a.achievement_key));

    // Only list what can be earned in this league's sport. Rows earned under
    // an older rule (e.g. pool shutouts before the fix) are kept in the DB but
    // still shown if their definition applies here.
    const defs = achievementsForSport(leagueSport(req.league));
    // A league that changes its settings (a shorter game has no double skunk)
    // keeps showing the badges people already earned.
    const listed = new Set(defs.map((d) => d.key));
    for (const def of (storedDefinition(req.league?.sport)?.badges || []).map(badgeDef)) {
      if (!listed.has(def.key) && earnedKeys.has(def.key)) defs.push(def);
    }

    const result = defs.map((def) => ({
      ...def,
      earned: earnedKeys.has(def.key),
      earned_at: earned.find((a) => a.achievement_key === def.key)?.earned_at || null,
    }));

    res.json(result);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

module.exports = router;
