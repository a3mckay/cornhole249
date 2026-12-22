/**
 * Cribbage: the first game stored in the database (GAME_CREATOR_PLAN.md §0).
 *
 * Migration 028 copies this into the `sports` table. After that the DATABASE
 * copy is the live one: changing this file alone changes nothing on a site that
 * has already run 028, so later edits need their own migration.
 */
module.exports = {
  key: 'cribbage',
  name: 'Cribbage',
  aliases: ['crib', 'cribs'],
  tagline: 'Fifteen-two, fifteen-four, and a pair is six',
  emoji: '🃏',
  theme: 'navy_brass',
  outdoor: false,

  formats: {
    '1v1': { label: 'Singles', hint: 'One on one' },
    '2v2': { label: 'Partners', hint: 'Two teams of two', default: false },
    ffa: { label: 'Three-player', hint: 'Every player for themselves', min: 3, max: 3 },
  },
  adjustFormats: true,

  scoring: { unit: 'points', target: 121, winMin: 121, winMax: 121, loseMin: 0, loseMax: 120, blowout: 61, close: 10 },

  // Bragging rights only: no extra standings points.
  specials: [
    { key: 'skunk', name: 'Skunk', emoji: '🦨', loserUnder: 91, verb: 'skunked', column: true },
    { key: 'double_skunk', name: 'Double skunk', emoji: '🦨🦨', loserUnder: 61, verb: 'double-skunked' },
  ],

  stats: [
    { key: 'hand29', name: '29 hand', emoji: '🌟', owner: 'player', kind: 'tick' },
  ],

  badges: [
    { key: 'skunk', name: 'Skunk', emoji: '🦨', description: 'Skunked an opponent', on: 'skunk', target: 1 },
    { key: 'double_skunk', name: 'Double Skunk', emoji: '🦨🦨', description: 'Double-skunked an opponent', on: 'double_skunk', target: 1 },
    { key: 'skunk_collector', name: 'Skunk Collector', emoji: '🧺', description: 'Dished out 10 skunks', on: 'skunk', target: 10 },
    { key: 'hand29', name: 'The Perfect Hand', emoji: '🌟', description: 'Was dealt a 29 hand', on: 'hand29', target: 1 },
  ],

  options: [
    {
      key: 'target',
      label: 'Game length',
      help: 'Changing this only affects new games.',
      default: 121,
      choices: [
        { value: 121, label: '121 points (twice around)' },
        {
          value: 61,
          label: '61 points (once around)',
          set: {
            scoring: { target: 61, winMin: 61, winMax: 61, loseMax: 60, blowout: 31, close: 5 },
            specials: { skunk: { loserUnder: 31 }, double_skunk: null },
          },
        },
      ],
    },
  ],

  rules: [
    {
      heading: 'The goal',
      items: [
        'First player to {target} points wins. The game ends the moment someone gets there, even mid-count.',
        'The winner always finishes on exactly {target}, however many points their last hand was worth.',
      ],
    },
    {
      heading: 'The deal',
      items: [
        'Cut the deck to start. The lowest card deals first, and aces are low.',
        { needs: '1v1', text: 'Singles: six cards each. Both players put two cards into the crib.' },
        { needs: 'ffa', text: 'Three-player: five cards each and one straight into the crib. Everyone adds one more card to it.' },
        { needs: '2v2', text: 'Partners: five cards each. Everyone puts one card into the crib, and partners share a score.' },
        'The crib is an extra hand that belongs to the dealer. The deal moves one player to the left every hand.',
        'After the discards, cut the deck and turn up the starter card. If it\'s a jack, the dealer scores 2 ("his heels").',
      ],
    },
    {
      heading: 'The play (pegging)',
      items: [
        'Starting to the left of the dealer, take turns laying down one card and calling out the running total. It can\'t go past 31.',
        'If you can\'t play without going over 31, say "go". The last player to lay a card scores 1, and the count starts again at zero.',
        'Hitting exactly 15 scores 2. Hitting exactly 31 scores 2.',
        'Matching the last card scores 2 for a pair, 6 for three of a kind and 12 for four of a kind.',
        'Completing a run of three or more scores 1 per card, in any order.',
        'Whoever plays the very last card of the hand scores 1 for it.',
      ],
    },
    {
      heading: 'The count',
      items: [
        'Count hands in order, starting to the left of the dealer. The dealer counts last, then counts the crib.',
        'The starter card counts as a fifth card in every hand and in the crib.',
        'Every combination adding up to 15 scores 2. Face cards count as 10 and aces as 1.',
        'A pair scores 2, three of a kind 6, four of a kind 12.',
        'A run of three or more scores 1 per card.',
        'Four cards of one suit in your hand score 4, or 5 if the starter matches. In the crib, all five cards must match.',
        'Holding the jack of the starter\'s suit scores 1 ("his nobs").',
      ],
    },
    {
      heading: 'Skunks and the 29 hand',
      items: [
        { needs: 'skunk', text: '🦨 Skunk: a player who finishes with fewer than {line:skunk} points has been skunked.' },
        { needs: 'double_skunk', text: '🦨🦨 Double skunk: a player who finishes with fewer than {line:double_skunk} points has been double-skunked.' },
        { needs: 'ffa', text: 'In three-player games, everyone under the line is skunked and the winner gets credit for each one.' },
        'Skunks are for bragging rights. A win is worth the same in the standings either way.',
        '🌟 29 is the highest-scoring hand there is: three fives and a jack, with the fourth five turned up in the jack\'s suit. If you\'re dealt one, tick it when you log the game.',
      ],
    },
  ],

  houseRules: [
    { key: 'muggins', label: 'Muggins', text: 'If a player misses points when counting, an opponent can call "muggins" and take them.' },
    { key: 'loser_deals', label: 'Loser deals first', text: 'After the first game, whoever finished last deals first in the next one instead of cutting for it.' },
  ],
};
