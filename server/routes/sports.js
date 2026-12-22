/**
 * GET /api/sports: the stored games anyone can start a league with, ready to
 * use (same shape as the client's own registry entries). Cornhole, Pool and
 * Euchre aren't here; the client ships with those.
 */
const express = require('express');
const router = express.Router();
const { publicStoredSports } = require('../lib/sports');

router.get('/', (_req, res) => {
  res.json(publicStoredSports());
});

module.exports = router;
