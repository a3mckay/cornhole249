const express = require('express');
const router = express.Router();
const { getDb } = require('../db');
const { achievementsForSport } = require('../lib/achievements');
const { DEFAULT_SPORT } = require('../lib/sports');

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
    const result = achievementsForSport(req.league?.sport || DEFAULT_SPORT).map((def) => ({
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
