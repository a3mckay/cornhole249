import { createContext, useContext, useEffect, useState, useRef } from 'react';
import { Outlet, useParams, Link } from 'react-router-dom';
import { setCurrentLeague, leaguesApi, prefetchRoster } from '../api';
import { useAuth } from '../hooks/useAuth';
import { getSport, DEFAULT_SPORT, isBuiltIn, registerSport } from '../sports';

// Default custom rules (Hamilton-equivalent)
export const DEFAULT_CUSTOM_RULES = {
  target_score: 21,
  win_by: 1,
  cancellation: true,
  hole_points: 3,
  board_points: 1,
  first_throw: 'random',
  bag_color: 'captains_pick',
  tiebreaker: 'tie_stands',
};

const LeagueContext = createContext({ slug: 'cornhole249', leagueId: 1, plan: 'free', userPendingRequest: false, leagueRules: 'hamilton', customRules: null, theme: null, sport: 'cornhole', raceToTarget: null, houseRules: {}, sportConfig: null });

/** house_rules_json arrives as an object (Postgres JSONB) or a JSON string. */
function parseHouseRules(raw) {
  if (!raw) return {};
  if (typeof raw === 'object') return raw;
  try { return JSON.parse(raw) || {}; } catch { return {}; }
}

/**
 * React Router v6 layout route component.
 *
 * Usage 1 (Cornhole249 root — slug is a prop):
 *   <Route element={<LeagueProvider slug="cornhole249" />}>
 *     ...child routes...
 *   </Route>
 *
 * Usage 2 (other leagues — slug comes from :slug URL param):
 *   <Route path="/l/:slug" element={<LeagueProvider />}>
 *     ...child routes...
 *   </Route>
 *
 * Exposes: { slug, leagueId, plan } via useLeague()
 */
export function LeagueProvider({ slug: slugProp }) {
  const params = useParams();
  const slug = slugProp ?? params.slug ?? 'cornhole249';
  const { user, leagues } = useAuth();

  // Set synchronously so child components use the correct slug on their first render.
  // useEffect runs after children mount, so any API calls in children would use a stale slug.
  setCurrentLeague(slug);

  // Cornhole249 is always id=1; other leagues are fetched on first render.
  const [leagueId, setLeagueId] = useState(slug === 'cornhole249' ? 1 : null);
  const [plan, setPlan] = useState(slug === 'cornhole249' ? 'pro' : 'free');
  const [expiresAt, setExpiresAt] = useState(null);
  const [graceEndsAt, setGraceEndsAt] = useState(null);
  const [leagueName, setLeagueName] = useState(slug === 'cornhole249' ? 'Cornhole249' : null);
  const [tagline, setTagline] = useState(null);
  const [createdAt, setCreatedAt] = useState(null);
  const [userPendingRequest, setUserPendingRequest] = useState(false);
  const [leagueRules, setLeagueRules] = useState('hamilton');
  const [customRules, setCustomRules] = useState(null);
  const [theme, setTheme] = useState(null);
  // Seed the sport from the signed-in user's league list (already loaded) so a
  // member's first render is in the right sport — otherwise every league starts
  // as cornhole until the fetch below lands, and screens that default from the
  // sport (format toggles, labels) would initialise wrong. Non-members still
  // get the default until the fetch resolves; screens re-check on change.
  const knownSport = leagues?.find((l) => l.slug === slug)?.sport;
  const [sport, setSport] = useState(knownSport || DEFAULT_SPORT);
  useEffect(() => {
    if (knownSport) setSport(knownSport);
  }, [slug, knownSport]);
  // A stored game's config as THIS league plays it (null for built-in sports).
  // Screens read it through getSport(sport); it's state so they re-render when
  // it arrives or an admin changes the league's formats or game length.
  const [sportConfig, setSportConfig] = useState(null);
  const updateSportConfig = (config) => {
    registerSport(config);
    setSportConfig(config || null);
  };
  // The league whose details have loaded (or failed to).
  const [settledSlug, setSettledSlug] = useState(null);
  const [raceToTarget, setRaceToTarget] = useState(null);
  // Euchre house rules the league has ticked ({ stick_the_dealer: true, … }).
  const [houseRules, setHouseRules] = useState({});
  // The league's instant-join short code (only sent to members — see the
  // server's redactLeague). Powers the Home page "Scan to Join" QR.
  const [shortCode, setShortCode] = useState(null);

  // Track which CSS variable overrides we've applied so we can clean them up on unmount / slug change
  const appliedThemeRef = useRef(null);

  useEffect(() => {
    let stale = false; // moved to another league before this one answered
    leaguesApi.get(slug)
      .then((league) => {
        if (stale) return;
        setLeagueName(league?.name ?? slug);
        setTagline(league?.tagline ?? null);
        setCreatedAt(league?.created_at ?? null);
        setUserPendingRequest(league?.user_pending_request ?? false);
        setLeagueRules(league?.rules || 'hamilton');
        setCustomRules(league?.custom_rules_json || null);
        setTheme(league?.theme_json || null);
        updateSportConfig(league?.sport_config); // before setSport, which reads it
        setSport(league?.sport || DEFAULT_SPORT);
        setRaceToTarget(league?.race_to_target != null ? Number(league.race_to_target) : null);
        setHouseRules(parseHouseRules(league?.house_rules_json));
        setShortCode(league?.short_code || null);
        // Always reflect the league's REAL plan (plan_override wins — that's the
        // superadmin comp set via /admin). cornhole249 used to be hardcoded 'pro'
        // here, which split-brained the UI (server enforced the real plan, client
        // faked Pro). Now every league — cornhole249 included — shows the truth.
        setLeagueId(slug === 'cornhole249' ? 1 : (league?.id ?? null));
        setPlan(league?.plan_override || league?.plan || 'free');
        setExpiresAt(league?.expires_at ?? null);
        setGraceEndsAt(league?.grace_period_ends_at ?? null);
      })
      .catch(() => {
        if (stale) return;
        if (slug !== 'cornhole249') {
          setLeagueId(null); setPlan('free'); setExpiresAt(null); setGraceEndsAt(null);
        }
        setLeagueRules('hamilton');
        setCustomRules(null);
        setTheme(null);
        setSport(DEFAULT_SPORT);
        setSportConfig(null);
        setRaceToTarget(null);
        setHouseRules({});
        setShortCode(null);
      })
      .finally(() => { if (!stale) setSettledSlug(slug); });
    return () => { stale = true; };
  }, [slug]);

  // Hold the page until we know the game, unless it's a built-in sport the app
  // already has. Otherwise a Cribbage league would open as Cornhole and fetch
  // the wrong standings before correcting itself.
  const waitingForSport = slug !== 'cornhole249' && settledSlug !== slug && !isBuiltIn(knownSport);

  // Warm the players/venues cache for this league once the page has settled, so
  // "log a game" opens with names ready. Members only — they're the ones who
  // can submit scores — and never competing with the page's own first requests.
  const isMember = !!leagues?.some((l) => l.slug === slug);
  useEffect(() => {
    if (!user || !isMember) return;
    const run = () => prefetchRoster(slug);
    if (window.requestIdleCallback) {
      const id = window.requestIdleCallback(run, { timeout: 3000 });
      return () => window.cancelIdleCallback(id);
    }
    const id = setTimeout(run, 1200);
    return () => clearTimeout(id);
  }, [slug, user?.id, isMember]); // eslint-disable-line react-hooks/exhaustive-deps

  // Apply / remove CSS variable overrides from theme_json
  useEffect(() => {
    const root = document.documentElement;

    // Clear any previously applied overrides
    if (appliedThemeRef.current) {
      for (const prop of appliedThemeRef.current) {
        root.style.removeProperty(prop);
      }
      appliedThemeRef.current = null;
    }

    const applied = [];

    // Light theming: apply the sport's accent as the base layer. An explicit
    // per-league theme_json (below) overrides these on top.
    const accent = getSport(sport).accent;
    if (sport && sport !== DEFAULT_SPORT) {
      root.style.setProperty('--color-primary', accent.primary);
      root.style.setProperty('--color-secondary', accent.secondary);
      applied.push('--color-primary', '--color-secondary');
    }

    // Per-sport navbar/rail colour (part of "themed in its entirety"). A custom
    // theme_json doesn't currently set navbar, so the sport value stands.
    if (sport && sport !== DEFAULT_SPORT) {
      root.style.setProperty('--color-navbar', getSport(sport).chrome.navbar);
      applied.push('--color-navbar');
    }

    if (theme) {
      if (theme.primary_color) {
        root.style.setProperty('--color-primary', theme.primary_color);
        if (!applied.includes('--color-primary')) applied.push('--color-primary');
      }
      if (theme.accent_color) {
        root.style.setProperty('--color-secondary', theme.accent_color);
        if (!applied.includes('--color-secondary')) applied.push('--color-secondary');
      }
    }
    appliedThemeRef.current = applied.length ? applied : null;

    // Cleanup on unmount or theme/slug change
    return () => {
      for (const prop of applied) {
        root.style.removeProperty(prop);
      }
      appliedThemeRef.current = null;
    };
  }, [theme, sport, sportConfig]);

  // Document-head theming: favicon, tab title, and theme-color follow the sport
  // so the browser chrome is "pool-themed in its entirety" on a pool league.
  useEffect(() => {
    const s = getSport(sport);
    const isDefault = !sport || sport === DEFAULT_SPORT;

    // Favicon swap (revert to cornhole default on cleanup / slug change).
    const iconEl = document.querySelector('link[rel="icon"]');
    const prevIcon = iconEl?.getAttribute('href') ?? null;
    if (iconEl && s.chrome?.favicon) iconEl.setAttribute('href', s.chrome.favicon);

    // theme-color meta (browser/PWA chrome).
    const metaEl = document.querySelector('meta[name="theme-color"]');
    const prevTheme = metaEl?.getAttribute('content') ?? null;
    if (metaEl && s.chrome?.themeColor) metaEl.setAttribute('content', s.chrome.themeColor);

    // Tab title: "<emoji> <league name>" on a non-cornhole sport, else leave the
    // default umbrella title (branding stays cornhole249).
    const prevTitle = document.title;
    if (!isDefault && leagueName) {
      document.title = `${s.emoji} ${leagueName}`;
    }

    return () => {
      if (iconEl && prevIcon != null) iconEl.setAttribute('href', prevIcon);
      if (metaEl && prevTheme != null) metaEl.setAttribute('content', prevTheme);
      document.title = prevTitle;
    };
  }, [sport, sportConfig, leagueName]);

  // Current user's frozen status in this league (from useAuth's /leagues/mine data)
  const myMembership = leagues?.find((l) => l.slug === slug);
  const isFrozen = !!myMembership?.frozen_at;

  // Weekend pass expiry banner (shown when ≤ 3 days remaining)
  const [bannerDismissed, setBannerDismissed] = useState(false);
  const expiresDate = expiresAt ? new Date(expiresAt) : null;
  const msRemaining = expiresDate ? expiresDate - Date.now() : null;
  const daysRemaining = msRemaining !== null ? Math.ceil(msRemaining / (1000 * 60 * 60 * 24)) : null;
  const showBanner = plan === 'weekend_pass' && !bannerDismissed && daysRemaining !== null && daysRemaining <= 3;
  const passExpired = daysRemaining !== null && daysRemaining <= 0;

  return (
    <LeagueContext.Provider value={{ slug, leagueId, plan, expiresAt, graceEndsAt, leagueName, tagline, createdAt, userPendingRequest, leagueRules, customRules, theme, sport, sportConfig, updateSportConfig, raceToTarget, houseRules, setHouseRules, shortCode }}>
      {isFrozen && (
        <div
          className="px-4 py-2.5 text-sm font-ui flex items-center gap-3"
          style={{ background: '#FEE2E2', borderBottom: '1px solid #FECACA', color: '#991B1B' }}
        >
          <span>🔒</span>
          <span>
            Your access to <strong>{leagueName}</strong> is limited. Ask the league owner to re-upgrade to Pro to restore full access.
          </span>
        </div>
      )}
      {showBanner && (
        <div
          className="px-4 py-2.5 text-sm font-ui flex items-center justify-between gap-4"
          style={{
            background: passExpired ? '#FEE2E2' : '#FEF3C7',
            borderBottom: `1px solid ${passExpired ? '#FECACA' : '#FDE68A'}`,
            color: passExpired ? '#991B1B' : '#92400E',
          }}
        >
          <span>
            ⏳{' '}
            {passExpired
              ? 'Your Weekend Pass has expired — Pro features are locked.'
              : daysRemaining === 1
              ? 'Your Weekend Pass expires tomorrow.'
              : `Your Weekend Pass expires in ${daysRemaining} days.`}
            {' '}
            <Link to={leaguePath(slug, 'settings')} className="underline font-semibold">
              {passExpired ? 'Renew now →' : 'Renew or upgrade →'}
            </Link>
          </span>
          <button onClick={() => setBannerDismissed(true)} className="opacity-60 hover:opacity-100 flex-shrink-0">✕</button>
        </div>
      )}
      {waitingForSport ? (
        <div className="text-center py-24 font-ui text-sm" style={{ color: 'var(--color-text-secondary)', opacity: 0.4 }}>Loading…</div>
      ) : (
        <Outlet />
      )}
    </LeagueContext.Provider>
  );
}

export function useLeague() {
  return useContext(LeagueContext);
}

/**
 * Hook returning a path-builder bound to the active league.
 * Use for ALL intra-app links/navigations so league context is preserved:
 *   const lp = useLeaguePath();
 *   <Link to={lp('games')} />            // cornhole249 → '/games', pool → '/l/pool/games'
 *   navigate(lp(`players/${id}`))
 * Bare paths (e.g. to="/games") silently resolve to the default Cornhole249
 * league and bounce the user out of any other league — always go through this.
 */
export function useLeaguePath() {
  const { slug } = useLeague();
  return (subpath = 'standings') => leaguePath(slug, subpath);
}

/**
 * Returns a path relative to the correct league root.
 * Cornhole249 uses root-level paths; other leagues are under /l/:slug/.
 *
 * leaguePath('cornhole249', 'standings') → '/standings'
 * leaguePath('bachparty',   'standings') → '/l/bachparty/standings'
 */
export function leaguePath(slug, subpath = 'standings') {
  const sub = subpath.startsWith('/') ? subpath.slice(1) : subpath;
  return slug === 'cornhole249' ? `/${sub}` : `/l/${slug}/${sub}`;
}
