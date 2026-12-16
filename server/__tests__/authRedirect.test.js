const { safeLocalPath, googleRedirectPath } = require('../lib/authRedirect');

describe('safeLocalPath', () => {
  test.each([
    ['/', '/'],
    ['/leagues/new', '/leagues/new'],
    ['/join/ABC123', '/join/ABC123'],
    ['/l/bachparty/games?season=2026#top', '/l/bachparty/games?season=2026#top'],
  ])('keeps the on-site path %s', (input, expected) => {
    expect(safeLocalPath(input)).toBe(expected);
  });

  test.each([
    'https://evil.example',
    '//evil.example',
    '/\\evil.example',
    '/\t/evil.example',
    '/\n/evil.example',
    'javascript:alert(1)',
    'leagues/new',
    '',
    null,
    undefined,
    42,
  ])('rejects %p', (input) => {
    expect(safeLocalPath(input)).toBeNull();
  });
});

describe('googleRedirectPath', () => {
  test('existing user goes back to returnTo, or home', () => {
    expect(googleRedirectPath({ id: 1 }, '/join/ABC')).toBe('/join/ABC');
    expect(googleRedirectPath({ id: 1 }, undefined)).toBe('/');
  });

  test('new account chooses a name first, then league creation by default', () => {
    expect(googleRedirectPath({ id: 1, _isNewAccount: true }, undefined))
      .toBe('/choose-name?next=%2Fleagues%2Fnew');
  });

  test('new account chooses a name first, then carries on to returnTo', () => {
    expect(googleRedirectPath({ id: 1, _isNewAccount: true }, '/join/ABC?x=1'))
      .toBe('/choose-name?next=%2Fjoin%2FABC%3Fx%3D1');
  });

  test('an off-site returnTo is dropped', () => {
    expect(googleRedirectPath({ id: 1 }, 'https://evil.example')).toBe('/');
    expect(googleRedirectPath({ id: 1 }, '//evil.example')).toBe('/');
    expect(googleRedirectPath({ id: 1, _isNewAccount: true }, '//evil.example'))
      .toBe('/choose-name?next=%2Fleagues%2Fnew');
  });
});
