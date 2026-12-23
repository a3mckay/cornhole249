import { createRequire } from 'module';

// The real Cribbage definition, resolved by the server's own code, so client
// tests see exactly what the API sends.
const require = createRequire(import.meta.url);
const { resolveDefinition } = require('../../../server/lib/gameDefs.js');
const definition = require('../../../server/lib/games/cribbage.js');

const testGames = require('../../../server/__tests__/shared/testGames.json');

const clean = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));

/** Cribbage as a league plays it: cribbage({ formats: ['1v1'], target: 61 }) */
export function cribbage(settings = {}) {
  return JSON.parse(JSON.stringify(resolveDefinition(definition, clean(settings), 1)));
}

/** One of the made-up games covering every result type: testGame('stones') */
export function testGame(key, settings = null) {
  return JSON.parse(JSON.stringify(resolveDefinition(testGames[key], settings, 1)));
}

/** A made-up game sharing nothing with the built-in sports. */
export function madeUpGame(change = {}) {
  return JSON.parse(JSON.stringify(resolveDefinition({ ...definition, key: 'zorbo', name: 'Zorbo', emoji: '🪐', ...change }, null, 1)));
}
