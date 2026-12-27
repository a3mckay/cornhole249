const express = require('express');
const router = express.Router();
const { leagueSport, hasFormat } = require('../lib/sports');
const { calculateOdds, calculateCutthroatOdds } = require('../lib/odds');

// POST /api/odds
router.post('/', async (req, res) => {
  try {
    const { team1, team2, type, variant } = req.body;
    if (!team1 || !team2 || !Array.isArray(team1) || !Array.isArray(team2)) {
      return res.status(400).json({ error: 'team1 and team2 arrays required' });
    }
    if (!team1.length || !team2.length) {
      return res.status(400).json({ error: 'Teams must have at least one player' });
    }

    // Cutthroat is a three-way free-for-all — return one probability per player
    // instead of a winner-vs-losers split.
    if (type === 'cutthroat') {
      const result = await calculateCutthroatOdds([...team1, ...team2], req.league?.sport);
      return res.json(result);
    }

    // Stored games: odds are for two sides the league actually plays.
    const cfg = leagueSport(req.league);
    if (cfg.custom && !hasFormat(cfg, team1.length === 1 && team2.length === 1 ? '1v1' : '2v2')) {
      return res.status(400).json({ error: `This league doesn't play that ${cfg.displayName} format` });
    }

    // Pool: which game it is. Cutthroat has its own three-way odds above.
    if (cfg.variantLabels && variant && (variant === 'cutthroat' || !Object.hasOwn(cfg.variantLabels, variant))) {
      return res.status(400).json({ error: 'Invalid game variant' });
    }

    const result = await calculateOdds(team1, team2, req.league?.sport, variant);
    res.json(result);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

module.exports = router;
