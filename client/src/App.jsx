import React, { useState, useEffect, Suspense } from 'react';
import { Routes, Route, Navigate, Link, useLocation, useSearchParams } from 'react-router-dom';
import { AuthProvider, useAuth } from './hooks/useAuth';
import { LeagueProvider } from './contexts/LeagueContext';
import { authApi, sportsApi } from './api';
import { registerPublicSports } from './sports';
import { pageview } from './lib/analytics';
import Navbar from './components/Navbar';
import BottomNav from './components/BottomNav';
import QRShare from './components/QRShare';
import InstallBanner from './components/InstallBanner';
import { lazyWithReload } from './lib/chunkReload';

/** Fires a PostHog $pageview on every route change. Must be rendered inside <BrowserRouter>. */
function PostHogPageView() {
  const location = useLocation();
  useEffect(() => { pageview(); }, [location.pathname]);
  return null;
}

// ── Eagerly loaded — what you see first on open, plus score entry ────────────
// Keep this list small: everything here is in the startup bundle that must
// download + parse before anything renders.
import Home      from './pages/Home';
import Games     from './pages/Games';
import GameNew   from './pages/GameNew';
import Landing   from './pages/Landing';
import House     from './pages/House'; // landing screen for multi-sport players

// ── Lazy loaded but prefetched on idle — common next stops ──────────────────
// Standings pulls in the charting library (recharts + d3 + lodash, ~110 KB
// gzipped), which used to be most of the startup bundle. These chunks are
// fetched in the background once the first screen is up, so tapping into
// them is still instant.
const loadStandings   = () => import('./pages/Standings');
const loadGameDetail  = () => import('./pages/GameDetail');
const loadMatchNew    = () => import('./pages/MatchNew');
const loadMatchDetail = () => import('./pages/MatchDetail');
const Standings   = lazyWithReload(loadStandings);
const GameDetail  = lazyWithReload(loadGameDetail);
const MatchNew    = lazyWithReload(loadMatchNew);
const MatchDetail = lazyWithReload(loadMatchDetail);
const PREFETCH_ON_IDLE = [loadGameDetail, loadMatchNew, loadMatchDetail, loadStandings];

/** Stored games (Cribbage, …): names and icons for the league switcher, House and Create League. */
function StoredSportsLoader() {
  useEffect(() => { sportsApi.list().then(registerPublicSports).catch(() => {}); }, []);
  return null;
}

function PrefetchChunks() {
  useEffect(() => {
    const run = () => PREFETCH_ON_IDLE.forEach((load) => load().catch(() => {}));
    if (window.requestIdleCallback) {
      const id = window.requestIdleCallback(run, { timeout: 5000 });
      return () => window.cancelIdleCallback(id);
    }
    const id = setTimeout(run, 2000);
    return () => clearTimeout(id);
  }, []);
  return null;
}

// ── Lazy loaded — split into separate chunks, fetched on first visit ──────────
const Register      = lazyWithReload(() => import('./pages/Register'));
const Login         = lazyWithReload(() => import('./pages/Login'));
const Players       = lazyWithReload(() => import('./pages/Players'));
const PlayerProfile = lazyWithReload(() => import('./pages/PlayerProfile'));
const Teams         = lazyWithReload(() => import('./pages/Teams'));
const TeamProfile   = lazyWithReload(() => import('./pages/TeamProfile'));
const NamedTeam     = lazyWithReload(() => import('./pages/NamedTeam'));
const Stats         = lazyWithReload(() => import('./pages/Stats'));
const Tournaments   = lazyWithReload(() => import('./pages/Tournaments'));
const Odds          = lazyWithReload(() => import('./pages/Odds'));
const HallOfFame    = lazyWithReload(() => import('./pages/HallOfFame'));
const Rules         = lazyWithReload(() => import('./pages/Rules'));
const TrashTalk     = lazyWithReload(() => import('./pages/TrashTalk'));
const Admin         = lazyWithReload(() => import('./pages/Admin'));
const ForgotPassword = lazyWithReload(() => import('./pages/ForgotPassword'));
const ResetPassword  = lazyWithReload(() => import('./pages/ResetPassword'));
const ClaimAccount   = lazyWithReload(() => import('./pages/ClaimAccount'));
const ClaimStub      = lazyWithReload(() => import('./pages/ClaimStub'));
const SetupLogin     = lazyWithReload(() => import('./pages/SetupLogin'));
const ChooseName     = lazyWithReload(() => import('./pages/ChooseName'));
const VerifyEmail    = lazyWithReload(() => import('./pages/VerifyEmail'));
const Join           = lazyWithReload(() => import('./pages/Join'));
const FindLeague     = lazyWithReload(() => import('./pages/FindLeague'));
const CreateLeague   = lazyWithReload(() => import('./pages/CreateLeague'));
const LeagueWelcome  = lazyWithReload(() => import('./pages/LeagueWelcome'));
const UseCase        = lazyWithReload(() => import('./pages/UseCase'));
const LeagueSettings = lazyWithReload(() => import('./pages/LeagueSettings'));
const Terms   = lazyWithReload(() => import('./pages/Terms'));
const Privacy = lazyWithReload(() => import('./pages/Privacy'));
const Refunds = lazyWithReload(() => import('./pages/Refunds'));
const Cookies = lazyWithReload(() => import('./pages/Cookies'));
const Help               = lazyWithReload(() => import('./pages/Help'));
const HelpArticle        = lazyWithReload(() => import('./pages/HelpArticle'));
const HelpContact        = lazyWithReload(() => import('./pages/HelpContact'));
const DigestUnsubscribe  = lazyWithReload(() => import('./pages/DigestUnsubscribe'));

// Fallback shown while a lazy chunk is downloading
function PageSkeleton() {
  return (
    <div className="flex items-center justify-center py-24">
      <span className="font-ui text-sm" style={{ color: 'var(--color-text-secondary)', opacity: 0.4 }}>
        Loading…
      </span>
    </div>
  );
}

function PageWrapper({ children }) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <div className="page-enter">{children}</div>
    </Suspense>
  );
}

function RootRoute() {
  const { user, leagues, loading } = useAuth();
  if (loading) return null;
  if (!user) return <Landing />;
  // House-as-home (ROADMAP WS-D): a user with leagues across 2+ sports lands on
  // the cross-sport House hub (pick a sport → enter that league). Single-sport
  // users keep their familiar league Home — no regression for cornhole-only.
  const sportCount = new Set((leagues || []).map((l) => l.sport || 'cornhole')).size;
  if (sportCount >= 2) return <House />;
  return <Home />;
}

/**
 * Captures ?ref=<token> on any page load and writes it to a 30-day first-party
 * cookie so the referral survives across tabs and browser restarts.
 */
function ReferralCapture() {
  const [searchParams] = useSearchParams();
  useEffect(() => {
    const ref = searchParams.get('ref');
    if (!ref) return;
    document.cookie = `ref=${encodeURIComponent(ref)}; max-age=${30 * 24 * 60 * 60}; path=/; SameSite=Lax`;
    const url = new URL(window.location.href);
    url.searchParams.delete('ref');
    window.history.replaceState(null, '', url.toString());
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return null;
}

/**
 * Email verification banner.
 * Shown to any logged-in user who hasn't verified their email yet.
 * Allows resending the verification email.
 */
function EmailVerificationBanner() {
  const { user, refreshUser } = useAuth();
  const [resent, setResent] = useState(false);
  const [dismissed, setDismissed] = useState(false);

  if (!user || user.email_verified_at || !user.email || dismissed) return null;

  const handleResend = async () => {
    try {
      await authApi.resendVerification();
      setResent(true);
      setTimeout(() => setResent(false), 5000);
    } catch {
      // Ignore rate-limit errors silently
    }
  };

  return (
    <div
      className="px-4 py-2.5 text-sm font-ui flex items-center justify-between gap-4"
      style={{ background: '#FEF3C7', borderBottom: '1px solid #FDE68A', color: '#92400E' }}
    >
      <span>
        📧 Please verify your email address.{' '}
        {resent ? (
          <strong>Verification email sent!</strong>
        ) : (
          <button onClick={handleResend} className="underline font-semibold">
            Resend email
          </button>
        )}
      </span>
      <button onClick={() => setDismissed(true)} className="opacity-60 hover:opacity-100 flex-shrink-0">
        ✕
      </button>
    </div>
  );
}

/**
 * Migration banner for existing PIN-only users.
 * Shown until they claim their account with email + password.
 */
function MigrationBanner() {
  const { user } = useAuth();
  const [dismissed, setDismissed] = useState(false);

  if (!user || !user.needs_migration || dismissed) return null;

  return (
    <div
      className="px-4 py-2.5 text-sm font-ui flex items-center justify-between gap-4"
      style={{ background: '#EFF6FF', borderBottom: '1px solid #BFDBFE', color: '#1E40AF' }}
    >
      <span>
        🔑 Finish setting up your account so you can sign back in later.{' '}
        <a href="/setup-login" className="underline font-semibold">
          Add email + password →
        </a>
      </span>
      <button onClick={() => setDismissed(true)} className="opacity-60 hover:opacity-100 flex-shrink-0">
        ✕
      </button>
    </div>
  );
}

export default function App() {
  const [toasts, setToasts] = useState([]);

  const addToast = (msg) => {
    const id = Date.now();
    setToasts((t) => [...t, { id, msg }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 4000);
  };

  return (
    <AuthProvider>
      <PostHogPageView />
      <PrefetchChunks />
      <StoredSportsLoader />
      <ReferralCapture />
      <div className="min-h-screen" style={{ backgroundColor: 'var(--color-bg)' }}>
        <EmailVerificationBanner />
        <MigrationBanner />
        <Navbar />
        <InstallBanner />
        <main className="max-w-7xl mx-auto px-4 py-6 pb-24 lg:pb-6">
          <Routes>
            {/* ── Cornhole249 root (unchanged URLs) ────────────────────── */}
            <Route element={<LeagueProvider slug="cornhole249" />}>
              <Route path="/" element={<PageWrapper><RootRoute /></PageWrapper>} />
              <Route path="/standings" element={<PageWrapper><Standings /></PageWrapper>} />
              <Route path="/games" element={<PageWrapper><Games /></PageWrapper>} />
              <Route path="/games/new" element={<PageWrapper><GameNew onAchievement={addToast} /></PageWrapper>} />
              <Route path="/games/:id" element={<PageWrapper><GameDetail /></PageWrapper>} />
              <Route path="/home" element={<PageWrapper><Home /></PageWrapper>} />
              <Route path="/matches/new" element={<PageWrapper><MatchNew /></PageWrapper>} />
              <Route path="/matches/:id" element={<PageWrapper><MatchDetail onAchievement={addToast} /></PageWrapper>} />
              <Route path="/players" element={<PageWrapper><Players /></PageWrapper>} />
              <Route path="/players/:id" element={<PageWrapper><PlayerProfile /></PageWrapper>} />
              <Route path="/teams" element={<PageWrapper><Teams /></PageWrapper>} />
              <Route path="/teams/:id" element={<PageWrapper><NamedTeam /></PageWrapper>} />
              <Route path="/teams/:p1/:p2" element={<PageWrapper><TeamProfile /></PageWrapper>} />
              <Route path="/stats" element={<PageWrapper><Stats /></PageWrapper>} />
              <Route path="/tournaments" element={<PageWrapper><Tournaments /></PageWrapper>} />
              <Route path="/odds" element={<PageWrapper><Odds /></PageWrapper>} />
              <Route path="/hall-of-fame" element={<PageWrapper><HallOfFame /></PageWrapper>} />
              <Route path="/rules" element={<PageWrapper><Rules /></PageWrapper>} />
              <Route path="/trash-talk" element={<PageWrapper><TrashTalk /></PageWrapper>} />
              <Route path="/house" element={<PageWrapper><House /></PageWrapper>} />
              <Route path="/house/:ownerId" element={<PageWrapper><House /></PageWrapper>} />
              <Route path="/settings" element={<PageWrapper><LeagueSettings /></PageWrapper>} />
            </Route>

            {/* ── Other leagues under /l/:slug/ ─────────────────────────── */}
            <Route path="/l/:slug" element={<LeagueProvider />}>
              <Route index element={<PageWrapper><Home /></PageWrapper>} />
              <Route path="standings" element={<PageWrapper><Standings /></PageWrapper>} />
              <Route path="games" element={<PageWrapper><Games /></PageWrapper>} />
              <Route path="games/new" element={<PageWrapper><GameNew onAchievement={addToast} /></PageWrapper>} />
              <Route path="games/:id" element={<PageWrapper><GameDetail /></PageWrapper>} />
              <Route path="home" element={<PageWrapper><Home /></PageWrapper>} />
              <Route path="matches/new" element={<PageWrapper><MatchNew /></PageWrapper>} />
              <Route path="matches/:id" element={<PageWrapper><MatchDetail onAchievement={addToast} /></PageWrapper>} />
              <Route path="players" element={<PageWrapper><Players /></PageWrapper>} />
              <Route path="players/:id" element={<PageWrapper><PlayerProfile /></PageWrapper>} />
              <Route path="teams" element={<PageWrapper><Teams /></PageWrapper>} />
              <Route path="teams/:id" element={<PageWrapper><NamedTeam /></PageWrapper>} />
              <Route path="teams/:p1/:p2" element={<PageWrapper><TeamProfile /></PageWrapper>} />
              <Route path="stats" element={<PageWrapper><Stats /></PageWrapper>} />
              <Route path="tournaments" element={<PageWrapper><Tournaments /></PageWrapper>} />
              <Route path="odds" element={<PageWrapper><Odds /></PageWrapper>} />
              <Route path="hall-of-fame" element={<PageWrapper><HallOfFame /></PageWrapper>} />
              <Route path="rules" element={<PageWrapper><Rules /></PageWrapper>} />
              <Route path="trash-talk" element={<PageWrapper><TrashTalk /></PageWrapper>} />
              <Route path="welcome" element={<PageWrapper><LeagueWelcome /></PageWrapper>} />
              <Route path="wizard" element={<PageWrapper><UseCase /></PageWrapper>} />
              <Route path="settings" element={<PageWrapper><LeagueSettings /></PageWrapper>} />
              <Route path="join" element={<PageWrapper><Join /></PageWrapper>} />
            </Route>

            {/* ── Non-league routes ─────────────────────────────────────── */}
            <Route path="/admin" element={<PageWrapper><Admin /></PageWrapper>} />
            <Route path="/register" element={<PageWrapper><Register /></PageWrapper>} />
            <Route path="/login" element={<PageWrapper><Login /></PageWrapper>} />
            <Route path="/forgot-password" element={<PageWrapper><ForgotPassword /></PageWrapper>} />
            <Route path="/reset-password" element={<PageWrapper><ResetPassword /></PageWrapper>} />
            <Route path="/claim-account" element={<PageWrapper><ClaimAccount /></PageWrapper>} />
            <Route path="/claim" element={<PageWrapper><ClaimStub /></PageWrapper>} />
            <Route path="/setup-login" element={<PageWrapper><SetupLogin /></PageWrapper>} />
            <Route path="/choose-name" element={<PageWrapper><ChooseName /></PageWrapper>} />
            <Route path="/verify-email/:token" element={<PageWrapper><VerifyEmail /></PageWrapper>} />
            <Route path="/join" element={<PageWrapper><Join /></PageWrapper>} />
            <Route path="/join/:code" element={<PageWrapper><Join /></PageWrapper>} />
            <Route path="/find-league" element={<PageWrapper><FindLeague /></PageWrapper>} />
            <Route path="/leagues/new" element={<PageWrapper><CreateLeague /></PageWrapper>} />
            <Route path="/terms" element={<PageWrapper><Terms /></PageWrapper>} />
            <Route path="/privacy" element={<PageWrapper><Privacy /></PageWrapper>} />
            <Route path="/refunds" element={<PageWrapper><Refunds /></PageWrapper>} />
            <Route path="/cookies" element={<PageWrapper><Cookies /></PageWrapper>} />
            <Route path="/help" element={<PageWrapper><Help /></PageWrapper>} />
            <Route path="/help/contact" element={<PageWrapper><HelpContact /></PageWrapper>} />
            <Route path="/help/:slug" element={<PageWrapper><HelpArticle /></PageWrapper>} />
            <Route path="/unsubscribe" element={<PageWrapper><DigestUnsubscribe /></PageWrapper>} />
          </Routes>
        </main>

        {/* Footer */}
        <footer className="text-center py-4 pb-24 lg:pb-4 flex items-center justify-center gap-4">
          <Link to="/help" className="text-xs font-ui" style={{ color: 'var(--color-text-secondary)', opacity: 0.6 }}>
            Help
          </Link>
          <span className="text-xs" style={{ color: 'var(--color-text-secondary)', opacity: 0.3 }}>·</span>
          <Link to="/privacy" className="text-xs font-ui" style={{ color: 'var(--color-text-secondary)', opacity: 0.6 }}>
            Privacy Policy
          </Link>
        </footer>

        {/* Bottom nav — mobile only */}
        <BottomNav />

        {/* QR Share floating button — desktop only */}
        <div className="hidden lg:block">
          <QRShare />
        </div>

        {/* Achievement toasts — above bottom nav on mobile */}
        <div className="fixed bottom-20 lg:bottom-4 right-4 z-50 flex flex-col gap-2">
          {toasts.map((t) => (
            <div
              key={t.id}
              className="toast-enter bg-primary text-white px-4 py-3 rounded-card shadow-card flex items-center gap-2 font-ui font-bold"
            >
              <span>🏆</span>
              <span>{t.msg}</span>
            </div>
          ))}
        </div>
      </div>
    </AuthProvider>
  );
}
