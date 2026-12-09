import { isDiamondGameRoute } from './utils/diamondGameRoute';
import { DIAMOND_GAME_TITLES } from './utils/diamondGameTitles';
/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  CLUB ENGINE — App Component
 * ═══════════════════════════════════════════════════════════════════════════════
 * Smarter Poker Platform
 * Root application with routing, auth guards, and global providers
 */

import { Suspense, useState, useEffect } from 'react';
import { Routes, Route, Navigate, useLocation } from 'react-router-dom';
import { lazyWithRetry } from './utils/lazyWithRetry';
import ClubBrandRedirect from './components/common/ClubBrandRedirect';
const SessionSummaryHost = lazyWithRetry(() => import('./components/session/SessionSummaryHost'));
// LIGHTNING PHASE 8: lazy, so the Lightning component tree stays out of the
// entry chunk every player downloads before first paint (entry-chunk gate).
const LightningSessionSummaryHost = lazyWithRetry(() =>
  import('./components/lightning/LightningSessionSummary').then((m) => ({
    default: m.LightningSessionSummaryHost,
  }))
);
import TournamentRankingHost from './components/tournament/TournamentRankingHost';
// Seating starts on mount without putting tournament stage parsing in first paint.
const TournamentAutoSeat = lazyWithRetry(
  () => import('./components/tournament/TournamentAutoSeat')
);
import { MEDIA_BASE } from './utils/mediaBase';
import { supabase } from './lib/supabase';
import { installPlayerSessionRevocationEvents } from './lib/sessionRevoked';
import { realtimeChannelService } from './services/RealtimeChannelService';
import { OfflineQueueService } from './services/OfflineQueueService';
import GlobalWaitlistListener from './components/common/GlobalWaitlistListener';
// Lazy: the message alerts host (tab title count, alerts ask) is not needed
// for first paint. Live message pop-ups are the Messenger dock's.
const MessageAlertsHost = lazyWithRetry(() => import('./components/common/MessageAlertsHost'));
// Its own chunk: the note dialog host and its store stay out of the entry
// chunk every player downloads before first paint (entry-chunk-delta).
const PlayerNoteDialogHost = lazyWithRetry(
  () => import('./components/common/PlayerNoteDialogHost')
);
const ClubMessageEditorHost = lazyWithRetry(
  () => import('./components/club/ClubMessageEditorHost')
);
const IncomingCallAlertHost = lazyWithRetry(
  () => import('./components/common/IncomingCallAlertHost')
);
import UnionSkinGuard from './components/common/UnionSkinGuard';
import { ChallengeToastListener } from './components/notifications/ChallengeToastListener';
import LastClubTracker from './components/common/LastClubTracker';
import WaitlistBanner from './components/common/WaitlistBanner';

// Intro Video — lazy-loaded (only shown once per session, not needed for initial paint)
const IntroVideo = lazyWithRetry(() => import('./components/IntroVideo'));
import { useInterfaceThemeHydration } from './hooks/useInterfaceThemeHydration';
import { useShellUpdateGate } from './hooks/useShellUpdateGate';
import { startShellTelemetry } from './services/ShellTelemetryService';

import { ConsoleSkinProvider } from './components/console/consoleSkin';
// Layouts
import AppLayout from './components/layouts/AppLayout';
const LegacyClubToolRedirect = lazyWithRetry(
  () => import('./components/navigation/LegacyClubToolRedirect')
);
import { ToastProvider } from './components/common/Toast';
import ErrorBoundary from './components/common/ErrorBoundary';
import RouteErrorBoundary from './components/common/RouteErrorBoundary';
import { PageErrorBoundary } from './components/common/PageErrorBoundary';
import { LoadingState } from './components/common/EmptyState';
import OfflineQueueBadge from './components/common/OfflineQueueBadge';
import NavigationProgress from './components/common/NavigationProgress';
import ConnectionStatusBar from './components/ConnectionStatusBar';
import PersistentTableLayer from './components/table/PersistentTableLayer';
import BusToastBridge from './components/common/BusToastBridge';
import { ConfirmHost } from './components/common/confirmDialog';
import { SignUpHost } from './components/tournament/signUpDialog';
import MilestoneToast from './components/common/MilestoneToast';
import { GlobalBalanceSync } from './core/useGlobalBalanceSync';
import { HeaderAppearanceSync } from './hooks/useHeaderAppearanceSync';
import { ProfileAccountSync } from './hooks/useProfileAccountSync';
import ClubBottomNav from './components/club/ClubBottomNav';
import {
  shouldShowClubFooterForVisitor,
  shouldShowDiamondFooterFor,
} from './components/club/clubFooterVisibility';
import { useUserStore } from './stores/useUserStore';
import { useInTabLobbyActive, useInTabLobbyClubId } from './components/club/inTabLobbySurface';

// Auth Guards
import { AuthGuard, GuestGuard } from './components/auth/AuthGuard';
const ClubMemberGuard = lazyWithRetry(() => import('./components/auth/ClubMemberGuard'));
const GameCreationGuard = lazyWithRetry(() => import('./components/auth/GameCreationGuard'));
import TOSGuard from './components/legal/TOSGuard';
/* THE APP ONLY (store readiness, phase 3). Both load through a dynamic import
   behind the compile-time constant, so the web bundle carries neither the age
   gate, the consent sheet nor their stylesheets. They render as OVERLAYS
   beside the app (not wrappers around it) so the route tree below keeps its
   shape: a wrapper here re-indents 1,500 lines and every text pin on them. */
const AgeGate = lazyWithRetry(() => import('./components/legal/AgeGate'));
const ConsentPrompt = lazyWithRetry(() => import('./components/legal/ConsentPrompt'));

// Push maintenance is intentionally delayed inside these components (four
// seconds for the silent subscription refresh, twenty seconds for the first
// prompt). Keep that optional work out of first paint while preserving the
// application-root mount that lets it operate on every route. The retry-safe
// loader also gives an atomic publish the same stale-chunk recovery as routes.
// Dan 2026-11-05: a maintenance break stops every tournament clock. Lazy:
// the maintenance hook and its engine client stay out of first paint.
const MaintenanceClockSync = lazyWithRetry(
  () => import('./components/common/MaintenanceClockSync')
);
/* 2026-12-01: tells an open tab a newer build is served, and reloads it only
   when no table, unsaved work or cashier step can be lost. Lazy: nothing in
   it is needed for first paint. */
const NewVersionBanner = lazyWithRetry(() => import('./components/common/NewVersionBanner'));
const PushSubscriptionSync = lazyWithRetry(
  () => import('./components/notifications/PushSubscriptionSync')
);
const FirstRunPushPrompt = lazyWithRetry(
  () => import('./components/notifications/FirstRunPushPrompt')
);
// The presence heartbeat: lazy for the same reason, it is not first paint.
const PresenceHeartbeat = lazyWithRetry(() => import('./components/common/PresenceHeartbeat'));
// The ticker is another application-root overlay, but it renders only on a
// live table or club lobby and does not contribute to the first paint. Load it
// after the shell so its polling, settings, and announcement graph is paid for
// by the feature instead of every route.
const TournamentStartingTicker = lazyWithRetry(
  () => import('./components/tournament/TournamentStartingTicker')
);

// Pages (lazy loaded for performance)
const AuthPage = lazyWithRetry(() => import('./pages/AuthPage'));
const HomePage = lazyWithRetry(() => import('./pages/HomePage'));
// Public landing for signed-out visitors and crawlers at the arena root.
const PokerArenaLandingPage = lazyWithRetry(() => import('./pages/PokerArenaLandingPage'));

const ClubsPage = lazyWithRetry(() => import('./pages/ClubsPage'));
const ClubHomePage = lazyWithRetry(() => import('./pages/ClubHomePage'));
const ClubDashboard = lazyWithRetry(() => import('./pages/club/ClubDashboard'));
const ClubDataGuard = lazyWithRetry(() => import('./components/auth/ClubDataGuard'));
const ClubDataSimplePage = lazyWithRetry(() => import('./pages/club/ClubDataSimplePage'));
const ClubOperationsPage = lazyWithRetry(() => import('./pages/club/ClubOperationsPage'));
const CreateTablePage = lazyWithRetry(() => import('./pages/CreateTablePage'));
const TableConfigPage = lazyWithRetry(() => import('./pages/TableConfigPage'));
const GameManagementPage = lazyWithRetry(() => import('./pages/GameManagementPage'));
const AgentManagementPage = lazyWithRetry(() => import('./pages/AgentManagementPage'));
const TournamentPage = lazyWithRetry(() => import('./pages/TournamentPage'));
const TournamentDetails = lazyWithRetry(() => import('./pages/tournament/TournamentDetails'));
const TournamentLobbyPage = lazyWithRetry(() => import('./pages/tournament/TournamentLobbyPage'));
const TournamentResultsPage = lazyWithRetry(
  () => import('./pages/tournament/TournamentResultsPage')
);
const TablePage = lazyWithRetry(() => import('./pages/TablePage'));
/* LIGHTNING PHASE 6: the one door to a Lightning Cluster. Resolves the
   caller's pool session and opens its room in the table view, or shows the
   Cluster's JOIN LIGHTNING entry. */
const LightningEntryPage = lazyWithRetry(() => import('./pages/LightningEntryPage'));
const ProfilePage = lazyWithRetry(() => import('./pages/ProfilePage'));
// Keep the complete Daily Challenges presentation graph behind its route.
// Auth/loading/crash paint is deliberately owned by the lazy route module so
// players who never open Challenges do not pay for its artwork or instruments.
const DailyChallengesRoute = lazyWithRetry(
  () => import('./components/challenges/DailyChallengesRoute')
);
const SettingsPage = lazyWithRetry(() => import('./pages/SettingsPage'));
const UnionsPage = lazyWithRetry(() => import('./pages/UnionsPage'));
const UnionDetailPage = lazyWithRetry(() => import('./pages/UnionDetailPage'));
const UnionStatementsPage = lazyWithRetry(() => import('./pages/UnionStatementsPage'));
const UnionDataPage = lazyWithRetry(() => import('./pages/UnionDataPage'));
const UnionReportRedirect = lazyWithRetry(() => import('./pages/UnionReportRedirect'));
const CreateUnionPage = lazyWithRetry(() => import('./pages/CreateUnionPage'));
// Lazy like the page it wraps: it is only ever needed on /unions/create.
const UnionCreationGuard = lazyWithRetry(() => import('./components/auth/UnionCreationGuard'));
// Dan 2026-09-05: the union directory is hidden to everyone except him. Lazy
// like the page it wraps - it is only ever needed on the /unions routes.
const UnionNetworkGuard = lazyWithRetry(() => import('./components/auth/UnionNetworkGuard'));
/* Lazy for the same reason: each is needed on a handful of admin routes.
   PlatformStaffGuard closes /engine and /financial-alerts to platform staff;
   UnionOverseerGuard closes a union's money and operations routes to the
   union's overseers (ca_can_oversee_union); FinancialAdminGate closes
   /financial-incidents to platform staff or the server-owned incident
   recipient registry. */
const PlatformStaffGuard = lazyWithRetry(() => import('./components/auth/PlatformStaffGuard'));
const UnionOverseerGuard = lazyWithRetry(() => import('./components/auth/UnionOverseerGuard'));
const FinancialAdminGate = lazyWithRetry(() => import('./components/auth/FinancialAdminGate'));
const SettlementPage = lazyWithRetry(() => import('./pages/SettlementPage'));

// New Pages
const LeaderboardPage = lazyWithRetry(() => import('./pages/LeaderboardPage'));
const HandHistoryPage = lazyWithRetry(() => import('./pages/HandHistoryPage'));
const PlayerWalletPage = lazyWithRetry(() => import('./pages/PlayerWalletPage'));
const BankrollChallengePage = lazyWithRetry(() => import('./pages/BankrollChallengePage'));
const NotificationsPage = lazyWithRetry(() => import('./pages/NotificationsPage'));
const MessengerDockHost = lazyWithRetry(() => import('./components/messenger/MessengerDockHost'));
const NavigateToMessenger = lazyWithRetry(() => import('./pages/NavigateToMessenger'));
const SearchPage = lazyWithRetry(() => import('./pages/SearchPage'));
const HelpPage = lazyWithRetry(() => import('./pages/HelpPage'));
const CashierEntrance = lazyWithRetry(() => import('./components/navigation/CashierEntrance'));
const CashierTradePage = lazyWithRetry(() => import('./pages/CashierTradePage'));
const CashierStatementsPage = lazyWithRetry(() => import('./pages/CashierStatementsPage'));
const SuperAgentDashboard = lazyWithRetry(() => import('./pages/SuperAgentDashboard'));
const AchievementsPage = lazyWithRetry(() => import('./pages/AchievementsPage'));
const ClubPlayersDoor = lazyWithRetry(() => import('./pages/ClubPlayersDoor'));
const ClubRosterExportPage = lazyWithRetry(() => import('./pages/club/ClubRosterExportPage'));
const ClubChangeHistoryPage = lazyWithRetry(() => import('./pages/club/ClubChangeHistoryPage'));
const ClubMemberDoor = lazyWithRetry(() => import('./pages/ClubMemberDoor'));
const PlayerStatisticsPage = lazyWithRetry(() => import('./pages/PlayerStatisticsPage'));
const PromoVaultPage = lazyWithRetry(() => import('./pages/PromoVaultPage'));
const DiamondWheelPage = lazyWithRetry(() => import('./pages/DiamondWheelPage'));
const ClubWheelOperationsPage = lazyWithRetry(() => import('./pages/club/ClubWheelOperationsPage'));
const DiamondGamesPage = lazyWithRetry(() => import('./pages/DiamondGamesPage'));
const DiamondPlinkoPage = lazyWithRetry(() => import('./pages/DiamondPlinkoPage'));
const DiamondCrashPage = lazyWithRetry(() => import('./pages/DiamondCrashPage'));
const DiamondChoicePage = lazyWithRetry(() => import('./pages/DiamondChoicePage'));
const DiamondEarnPage = lazyWithRetry(() => import('./pages/DiamondEarnPage'));
const ClubDiamondGamesOperationsPage = lazyWithRetry(
  () => import('./pages/club/ClubDiamondGamesOperationsPage')
);
const ClubDiamondCostsPage = lazyWithRetry(() => import('./pages/club/ClubDiamondCostsPage'));
const FriendsPage = lazyWithRetry(() => import('./pages/FriendsPage'));
const RakebackPage = lazyWithRetry(() => import('./pages/RakebackPage'));
const BadBeatJackpotPage = lazyWithRetry(() => import('./pages/BadBeatJackpotPage'));
const PlayerStatsPage = lazyWithRetry(() => import('./pages/PlayerStatsPage'));
const PromotionsPage = lazyWithRetry(() => import('./pages/PromotionsPage'));
const DailyBonusPage = lazyWithRetry(() => import('./pages/DailyBonusPage'));
const ClubSettingsPage = lazyWithRetry(() => import('./pages/ClubSettingsPage'));
const TransactionHistoryPage = lazyWithRetry(() => import('./pages/TransactionHistoryPage'));
const InvitePage = lazyWithRetry(() => import('./pages/InvitePage'));
const InviteSignupRedirect = lazyWithRetry(() => import('./components/auth/InviteSignupRedirect'));
const InviteCodePage = lazyWithRetry(() => import('./pages/InviteCodePage'));
const NotFoundPage = lazyWithRetry(() => import('./pages/NotFoundPage'));
const ReportPlayerPage = lazyWithRetry(() => import('./pages/ReportPlayerPage'));
const ReportReviewPage = lazyWithRetry(() => import('./pages/ReportReviewPage'));
const ClubHandReviewPage = lazyWithRetry(() => import('./pages/ClubHandReviewPage'));
// INSURANCE REPORT 2026-08-28: staff-facing funnel + P&L for all-in insurance.
const ClubInsuranceReportPage = lazyWithRetry(() => import('./pages/club/ClubInsuranceReportPage'));
const ClubBombPotReportPage = lazyWithRetry(() => import('./pages/club/ClubBombPotReportPage'));
const TableBombSettingsPage = lazyWithRetry(() => import('./pages/club/TableBombSettingsPage'));
const ClubAnnouncementsPage = lazyWithRetry(() => import('./pages/ClubAnnouncementsPage'));
const ClubAdvertisePage = lazyWithRetry(() => import('./pages/ClubAdvertisePage'));
const VIPPage = lazyWithRetry(() => import('./pages/VIPPage'));
const ClubFinancialsPage = lazyWithRetry(() => import('./pages/ClubFinancialsPage'));
const ClubRulesPage = lazyWithRetry(() => import('./pages/ClubRulesPage'));
const ClubBannerDisplaysPage = lazyWithRetry(() => import('./pages/ClubBannerDisplaysPage'));
const ClubWelcomeMessagePage = lazyWithRetry(() => import('./pages/ClubWelcomeMessagePage'));
const NotificationCenter = lazyWithRetry(() => import('./pages/NotificationCenter'));
const BusDevToolsPage = lazyWithRetry(() => import('./pages/BusDevToolsPage'));
const ClubButtonsShowcasePage = lazyWithRetry(() => import('./pages/dev/ClubButtonsShowcasePage'));
const ClubWalletPreviewPage = lazyWithRetry(() => import('./pages/dev/ClubWalletPreviewPage'));
const ArenaGameCardsShowcasePage = lazyWithRetry(
  () => import('./pages/dev/ArenaGameCardsShowcasePage')
);
const ClubFooterShowcasePage = lazyWithRetry(() => import('./pages/dev/ClubFooterShowcasePage'));
const DiamondBottomNav = lazyWithRetry(() => import('./components/arena/DiamondBottomNav'));
const CustomizationStudioShowcasePage = lazyWithRetry(
  () => import('./pages/dev/CustomizationStudioShowcasePage')
);
const FinancialDecisionShowcasePage = lazyWithRetry(
  () => import('./pages/dev/FinancialDecisionShowcasePage')
);
const clubButtonsPreviewEnabled = import.meta.env.VITE_CLUB_BUTTONS_PREVIEW === 'true';
const customizationHarnessEnabled =
  import.meta.env.DEV || import.meta.env.VITE_CUSTOMIZATION_TEST_HARNESS === 'true';
const financialDecisionHarnessEnabled =
  import.meta.env.DEV || import.meta.env.VITE_FINANCIAL_DECISION_TEST_HARNESS === 'true';
const DisputeManagementPage = lazyWithRetry(() => import('./pages/DisputeManagementPage'));
const FinancialHealthPage = lazyWithRetry(() => import('./pages/FinancialHealthPage'));
const DriftIncidentsPage = lazyWithRetry(() => import('./pages/DriftIncidentsPage'));
const FinancialAdminHub = lazyWithRetry(() => import('./pages/FinancialAdminHub'));
const RateAuditPage = lazyWithRetry(() => import('./pages/RateAuditPage'));
const SettlementDashboardPage = lazyWithRetry(() => import('./pages/SettlementDashboardPage'));
const AgentPortalPage = lazyWithRetry(() => import('./pages/AgentPortalPage'));
const CreditAdminPanel = lazyWithRetry(() => import('./pages/CreditAdminPanel'));
const SettlementHistoryPage = lazyWithRetry(() => import('./pages/SettlementHistoryPage'));
const FlashPoolPage = lazyWithRetry(() => import('./pages/FlashPoolPage'));
const BlacklistManagerPage = lazyWithRetry(() => import('./pages/BlacklistManagerPage'));
const SessionHistoryPage = lazyWithRetry(() => import('./pages/SessionHistoryPage'));

// Q4: New Backported Pages (Hub → Club Arena)
const AntiCheatPage = lazyWithRetry(() => import('./pages/AntiCheatPage'));
/* LIGHTNING PHASE 12: the operator dashboard. Lazy, so neither the page nor
   its read hooks ever reach the entry chunk. */
const ClubLightningOperationsPage = lazyWithRetry(
  () => import('./pages/club/ClubLightningOperationsPage')
);
const XMTTPage = lazyWithRetry(() => import('./pages/XMTTPage'));
const MarketplacePage = lazyWithRetry(() => import('./pages/MarketplacePage'));
// One marketplace (Dan, 2026-09-21): the route hands the web to the World Hub
// marketplace and keeps MarketplacePage for the native app and checkout returns.
const MarketplaceRoute = lazyWithRetry(() => import('./pages/MarketplaceRoute'));
const UnionGamesPage = lazyWithRetry(() => import('./pages/UnionGamesPage'));
const AdminDashboardPage = lazyWithRetry(() => import('./pages/AdminDashboardPage'));
const AgentDashboardPage = lazyWithRetry(() => import('./pages/AgentDashboardPage'));
const UnionDashboardPage = lazyWithRetry(() => import('./pages/UnionDashboardPage'));
const CommunityWorkspacePage = lazyWithRetry(() =>
  import('./pages/workspaces/ArenaWorkspacePages').then((module) => ({
    default: module.CommunityWorkspacePage,
  }))
);
const PlayWorkspacePage = lazyWithRetry(() =>
  import('./pages/workspaces/ArenaWorkspacePages').then((module) => ({
    default: module.PlayWorkspacePage,
  }))
);
const RewardsWorkspacePage = lazyWithRetry(() =>
  import('./pages/workspaces/ArenaWorkspacePages').then((module) => ({
    default: module.RewardsWorkspacePage,
  }))
);
const LegalWorkspacePage = lazyWithRetry(() =>
  import('./pages/workspaces/ArenaWorkspacePages').then((module) => ({
    default: module.LegalWorkspacePage,
  }))
);
const ClubFinanceWorkspacePage = lazyWithRetry(() =>
  import('./pages/workspaces/ArenaWorkspacePages').then((module) => ({
    default: module.ClubFinanceWorkspacePage,
  }))
);
const ClubApplicantsPage = lazyWithRetry(() => import('./pages/ClubApplicantsPage'));

const ClubControlWorkspacePage = lazyWithRetry(() =>
  import('./pages/workspaces/ArenaWorkspacePages').then((module) => ({
    default: module.ClubControlWorkspacePage,
  }))
);

// Q3: Social, Messaging & Discovery Pages
const PublicProfilePage = lazyWithRetry(() => import('./pages/PublicProfilePage'));

// Shared/Public Pages
const HandReplayerPage = lazyWithRetry(() => import('./pages/share/HandReplayerPage'));
// VISIBLE FIX 2026-08-15: ShareHand emits /replay?h=<payload> for every share
// channel, and no such route existed — every shared link 404'd.
const SharedBonusReplayPage = lazyWithRetry(() => import('./pages/share/SharedBonusReplayPage'));
const SharedHandReplayPage = lazyWithRetry(() => import('./pages/share/SharedHandReplayPage'));
const ShortHandReplayPage = lazyWithRetry(() => import('./pages/share/ShortHandReplayPage'));
const SimPage = lazyWithRetry(() => import('./pages/SimPage'));

// System Pages
const HealthCheckPage = lazyWithRetry(() => import('./pages/HealthCheckPage'));

// Legal Pages
const TermsOfServicePage = lazyWithRetry(() => import('./pages/legal/TermsOfServicePage'));
const ClubPromotionRulesPage = lazyWithRetry(() => import('./pages/legal/PromotionsPage'));
const FairGamingPage = lazyWithRetry(() => import('./pages/legal/FairGamingPage'));
const PrivacyPolicyPage = lazyWithRetry(() => import('./pages/legal/PrivacyPolicyPage'));

// Admin Singletons
const EngineDashboard = lazyWithRetry(() => import('./pages/admin/EngineDashboard'));
const AnalyticsDashboard = lazyWithRetry(() => import('./pages/admin/AnalyticsDashboard'));
/* House ads: smarter.poker's own promotions, platform-staff only. The page
   gates on profiles.role and the API route behind it checks again. */
const HouseAdsPage = lazyWithRetry(() => import('./pages/admin/HouseAdsPage'));
/* Commerce Desk (2026-09-24): platform staff decide club and union diamond
   refunds, run the catalog price lifecycle and verify comparison evidence.
   PlatformStaffGuard closes the route; every door checks staff again. */
const CommerceDeskPage = lazyWithRetry(() => import('./pages/admin/CommerceDeskPage'));
/* Diamond Staff Desk (2026-09-29, Diamond Phase 10 line 4): platform staff run
   Diamond games, review Diamond incidents, read the books and handle Diamond
   adjustments. PlatformStaffGuard closes the route; every door checks staff
   again. Outside the arena's own paths, which render the safe shell for all. */
const DiamondStaffDeskPage = lazyWithRetry(() => import('./pages/admin/DiamondStaffDeskPage'));
/* Rabbit Hunt Desk (2026-11-02): platform staff correct one rabbit hunt
   reveal's charge through the audited staff door. PlatformStaffGuard closes
   the route; fn_staff_correct_rabbit_hunt_charge checks staff again. */
const RabbitHuntDeskPage = lazyWithRetry(() => import('./pages/admin/RabbitHuntDeskPage'));
/* Smarter HUD Desk (2026-12-06, wave 3): platform staff run the HUD rollout (beta list, removals,
   problem reports). PlatformStaffGuard closes the route; every database door checks staff again. */
const HudStaffDeskPage = lazyWithRetry(() => import('./pages/admin/HudStaffDeskPage'));
/* What Is The Smarter HUD (2026-12-06): the help page the HUD key and Player Stats open. */
const SmarterHudHelpPage = lazyWithRetry(() => import('./pages/SmarterHudHelpPage'));

// Loading fallback
function LoadingSpinner() {
  return <LoadingState message="Preparing Poker Arena" />;
}

/**
 * Dan 2026-08-19: /table/:tableId only CLAIMS the path (and keeps AuthGuard's
 * redirect for unauthenticated deep links). The actual multi-table UI is
 * mounted once by <PersistentTableLayer /> beside <Routes>, so navigating
 * anywhere else hides it with display:none instead of unmounting it — live
 * engine sockets survive every route change.
 */
function TableRouteSurface() {
  return null;
}

// Imported from centralized storage keys
import { STORAGE_KEYS } from './lib/storage';
import { reportError } from './utils/errorReporter';
import SlugEnforcer from './components/common/SlugEnforcer';
import RouterBridge from './components/common/RouterBridge';
import RouteSeo from './components/seo/RouteSeo';
import { IS_NATIVE_BUILD } from './lib/appBase';

function ClubFooterMount({ clubId }: { clubId?: string }) {
  const location = useLocation();
  if (isDiamondGameRoute(location.pathname)) return null;
  return <ClubBottomNav clubId={clubId} />;
}

/** The footer probe must stay outside auth, TOS, realtime, and data providers.
 * It is used by CI and the post-deploy monitor to prove the shipped footer in
 * a clean Safari/WebKit context, even when Supabase is slow or unavailable. */
function ClubFooterProbe() {
  return (
    <ErrorBoundary>
      <Suspense fallback={<LoadingSpinner />}>
        <ClubFooterShowcasePage />
      </Suspense>
      <ClubFooterMount />
    </ErrorBoundary>
  );
}

function FullApp() {
  const location = useLocation();
  // Fence the interface mode to the authenticated account before route
  // children paint, then reconcile the durable profile preference. The
  // deterministic customization harness supplies its own isolated identity.
  useInterfaceThemeHydration(location.pathname !== '/dev/customization');
  const inTabLobbyActive = useInTabLobbyActive();
  const inTabLobbyClubId = useInTabLobbyClubId();
  /* A signed-out visitor on a public page (landing, Help Center, legal) is
     not shown the authenticated footer; see shouldShowClubFooterForVisitor. */
  const footerVisitorSignedIn = useUserStore((state) => state.isAuthenticated);
  /* A DIAMOND PLAYER CAN FIND THEIR WAY (2026-09-19). Which bar owns the
     bottom edge, read once: the Diamond bar stands on the arena's player
     routes, on the arena lobby opened as a tab, and on /hand-history and
     /stats while they carry the arena's scope. It is read here rather than
     twice below because it also SUPPRESSES the chip bar, which is what keeps
     one bottom edge carrying one bar on those last two. */
  const diamondFooterVisible = shouldShowDiamondFooterFor(
    location.pathname,
    location.search,
    inTabLobbyActive,
    inTabLobbyClubId
  );
  // Freshness is observed here; current HTML is selected before entry by the
  // service worker. An update must never reboot a page after it has appeared.
  useShellUpdateGate();
  useEffect(() => installPlayerSessionRevocationEvents(), []);
  // Persist bounded freshness observations without disturbing an open page.
  useEffect(() => {
    startShellTelemetry();
  }, []);

  // Check if intro video has been shown this session
  // DISABLED — intro video turned off. To re-enable, restore the original useState initializer.
  const [showIntro, setShowIntro] = useState(false);

  const handleIntroComplete = () => {
    sessionStorage.setItem(STORAGE_KEYS.INTRO_SHOWN, 'true');
    setShowIntro(false);
  };

  // Offline/Online detection
  const [isOffline, setIsOffline] = useState(!navigator.onLine);

  useEffect(() => {
    const goOffline = () => setIsOffline(true);
    const goOnline = () => {
      setIsOffline(false);
      // Replay queued mutations on reconnect
      OfflineQueueService.replayQueue().catch((err) =>
        console.warn('[App] Offline queue replay error:', err)
      );
    };
    window.addEventListener('offline', goOffline);
    window.addEventListener('online', goOnline);
    return () => {
      window.removeEventListener('offline', goOffline);
      window.removeEventListener('online', goOnline);
    };
  }, []);

  // ═══════════════════════════════════════════════════════════════════════════
  //  UNIFIED AUTH HANDLER (Redesigned — consolidated from 2 useEffects into 1)
  // ═══════════════════════════════════════════════════════════════════════════
  // AUTH: Native same-origin session via shared Supabase localStorage key.
  // No postMessage handshake needed — World Hub and Club Arena share
  // the 'smarter-poker-auth' localStorage key on the same domain.
  // IdentityDNA handles session loading via onAuthStateChange listener.
  // ═══════════════════════════════════════════════════════════════════════════

  // ── Signup bonus: a recent player who qualified while the door could not
  // pay is asked again when Club Arena opens (src/lib/signupBonusAsk.ts).
  useEffect(() => {
    const ask = () => {
      void import('./lib/signupBonusAsk')
        .then((m) => m.askSignupBonusOnce())
        .catch((err) => console.warn('[App] signup bonus ask failed to load', err));
    };
    ask();
    const { data } = supabase.auth.onAuthStateChange((event) => {
      if (event === 'SIGNED_IN') ask();
      else if (event === 'SIGNED_OUT') {
        void import('./lib/signupBonusAsk')
          .then((m) => m.resetSignupBonusAskOnSignOut())
          .catch(() => undefined);
      }
    });
    return () => data.subscription.unsubscribe();
  }, []);

  // ── Clean up realtime subscriptions on page unload ──
  // Prevents memory leaks and orphaned connections when user navigates away
  useEffect(() => {
    const handleBeforeUnload = () => {
      try {
        realtimeChannelService
          .unsubscribeAll()
          .catch((err) => console.warn('[App] Cleanup error:', err));
      } catch (e) {
        console.warn('[App] Error during subscription cleanup on unload:', e);
      }
    };

    window.addEventListener('beforeunload', handleBeforeUnload);
    // Also handle visibility change for tab backgrounding
    const handleVisibilityChange = () => {
      if (document.hidden) {
        // Optional: unsubscribe from non-essential channels when tab is backgrounded
        // For now, we keep subscriptions alive in background
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, []);

  // ── Start BusEventLogger, Connection Watchdog & register Service Worker ──
  useEffect(() => {
    let disposed = false;

    // PERF 2026-08-24. Every module started below runs AFTER first paint, and
    // every one of them was a STATIC import at the top of this file — so its
    // whole dependency tree was welded into the entry chunk and had to be
    // downloaded, parsed and evaluated BEFORE the lobby could paint. That is
    // how settlement and financial background jobs, neither of which the lobby
    // has any use for, ended up on the critical path of every boot.
    //
    // Importing them here instead is behaviour-neutral (they already only ran
    // from this effect) and takes them out of the first paint entirely.
    const deferred = Promise.all([
      import('./services/BusEventLogger'),
      import('./utils/supabaseConnectionWatchdog'),
      import('./services/ServiceBootstrap'),
      import('./utils/ChunkPreloader'),
    ])
      .then(([logger, watchdog, bootstrap, preloader]) => {
        // Unmounted while the chunks were in flight: start nothing, so the
        // cleanup below has nothing to tear down.
        if (disposed) return null;

        logger.busEventLogger.start();

        // Start Supabase connection watchdog (monitors connectivity, emits bus
        // events, auto-reconnects realtime channels on recovery)
        watchdog.supabaseConnectionWatchdog.start();

        // Boot all engine services
        bootstrap.bootServices().catch((err) => {
          reportError(err, 'App.Service_bootstrap_failed');
        });

        // Preload critical page chunks during idle time so they're cached
        // for instant re-entry when navigating back from the World Hub
        preloader.preloadCriticalChunks();

        return { logger, watchdog, bootstrap };
      })
      .catch((err) => {
        reportError(err, 'App.Deferred_service_start_failed');
        return null;
      });

    // ── Register the service worker ────────────────────────────────────────
    //
    // SCOPE, 2026-08-24. This registered `/hub/club-arena/sw-bus.js` with no
    // scope option, so it took the default: the script's own directory,
    // `/hub/club-arena/` — WITH the trailing slash. Scope matching is a plain
    // string prefix, and `/hub/club-arena/` is not a prefix of
    // `/hub/club-arena`. That bare URL is exactly what the World Hub tile
    // links to and what the SPA fallback rewrite serves, so the single most
    // common way into this app produced an UNCONTROLLED page: no precached
    // shell, no cache-first chunks, no media cache. Every one of those
    // optimisations was live in the file and reached nobody who arrived by
    // the front door. Deep links (/hub/club-arena/clubs/x) were in scope,
    // which is why it looked like it worked when tested.
    //
    // Asking for `/hub/club-arena` covers the bare URL and everything under
    // it. That is wider than the script's directory, so the server must say
    // `Service-Worker-Allowed: /hub/club-arena` (World Hub vercel.json). If
    // that header is ever absent the registration rejects with a SecurityError
    // — we fall back to the default scope so behaviour is never worse than it
    // was, rather than ending up with no service worker at all.
    // NATIVE: no service worker. Inside the Capacitor shell the bundle is
    // already on disk, so sw-bus.js's cache-first layer is redundant, and on
    // iOS a worker under capacitor://localhost is not reliably installed at
    // all. Its message-driven notifications become native ones (Phase 4).
    // Compile-time constant: this branch does not exist in the web bundle.
    if (!IS_NATIVE_BUILD && 'serviceWorker' in navigator) {
      const base =
        import.meta.env.BASE_URL && import.meta.env.BASE_URL !== '/'
          ? import.meta.env.BASE_URL
          : '/';
      const swPath = `${base}sw-bus.js`;
      // BASE_URL carries a trailing slash; the scope must not, or we are back
      // to the bug above.
      const wideScope = base.length > 1 ? base.replace(/\/$/, '') : '/';

      const afterRegister = (reg: ServiceWorkerRegistration) => {
        // Force the browser to check for a new version of the SW immediately.
        // If sw-bus.js has changed (e.g., DEPLOY_TS updated), the browser will
        // install the new SW, which triggers activate → clears old caches.
        reg.update().catch(() => {});
      };

      navigator.serviceWorker
        .register(swPath, { scope: wideScope })
        .then(afterRegister)
        .catch(() =>
          navigator.serviceWorker
            .register(swPath)
            .then(afterRegister)
            .catch((err) => console.warn('[App] Service worker registration failed:', err))
        );
    }

    return () => {
      disposed = true;
      // Tear down whatever actually started. If the chunks never resolved, or
      // resolved after unmount, `deferred` is null and there is nothing to do.
      deferred
        .then((mods) => {
          if (!mods) return;
          mods.logger.busEventLogger.stop();
          mods.watchdog.supabaseConnectionWatchdog.stop();
          // Tear down engine services (online listener, cron timer, IndexedDB)
          mods.bootstrap.shutdownServices();
        })
        .catch(() => {});
    };
  }, []);

  return (
    <ErrorBoundary>
      <ToastProvider>
        <ChallengeToastListener />
        {/* Web push enrolment. Club Arena had no path to a push subscription at
          all until 2026-08-27: the prompt lived in the World Hub's _app.js,
          which this SPA never loads, so 2,432 seat offers in seven days were
          skipped for `no_subscription` against 2 subscribed accounts platform
          wide. Both mount at the root because neither belongs to a route: the
          sync repairs a rotated subscription on any page, and the prompt has
          to be able to appear wherever the player actually is. See
          src/lib/pushClient.ts for why enrolment targets the ROOT service
          worker and not Club Arena's own sw-bus.js. */}
        <Suspense fallback={null}>
          <PushSubscriptionSync />
          <FirstRunPushPrompt />
        </Suspense>
        <Suspense fallback={null}>
          <MessengerDockHost />
        </Suspense>
        <GlobalBalanceSync />
        {/* Dan 2026-11-05: a maintenance break stops every tournament clock. */}
        <Suspense fallback={null}>
          <MaintenanceClockSync />
        </Suspense>
        <HeaderAppearanceSync />
        <ProfileAccountSync />
        {/* The signed-in player's presence heartbeat, mounted once: without it a
          person using only the arena read offline everywhere while a horse could
          read online (src/lib/presenceHeartbeat.ts). */}
        <Suspense fallback={null}>
          <PresenceHeartbeat />
        </Suspense>
        <LastClubTracker />
        {/* Dan 2026-08-23, binding: "players, agents, super agents, nobody
          should ever see the union skins." A union is a `clubs` row, so every
          /clubs/:clubId/* route will render it through the club chrome. The
          links that did so are fixed at source; this is the backstop for a
          bookmark, a shared URL, or the next feature to make the same mistake.
          Owner and union admins pass through. */}
        <UnionSkinGuard />
        <BusToastBridge />
        <ConfirmHost />
        {/* 2026-12-02: the ONE note dialog a tapped post-it beside a name opens,
          so no surface that prints a post-it carries modal plumbing of its own. */}
        <Suspense fallback={null}>
          <PlayerNoteDialogHost />
        </Suspense>
        {/* Dan 2026-12-06: the ONE Club Message editor. The row under the Player
          Wallet Balance and the Club Message door in the menu both open it. */}
        <Suspense fallback={null}>
          <ClubMessageEditorHost />
        </Suspense>
        {/* Dan 2026-08-25: the ONE tournament buy-in confirmation. Mounted here
          for the same reason ConfirmHost is - every register button in the app
          goes through useTournamentRegistration, which awaits this imperatively,
          and it must be reachable from the club lobby, the tournament page, XMTT
          and union games alike, not only from the tournament details route. */}
        <SignUpHost />
        {/* Dan 2026-08-18: Session Complete now pops in the LOBBY, so its host
          lives outside <Routes> - it has to survive the navigate() off the
          table, and "the lobby" is HomePage OR ClubHomePage (which now serves
          /clubs/:clubId and /clubs/:clubId/lobby alike). */}
        <Suspense fallback={null}>
          <SessionSummaryHost />
        </Suspense>
        {/* LIGHTNING PHASE 8: the Lightning session summary, over the lobby a
            player lands in after leaving Lightning. */}
        <Suspense fallback={null}>
          <LightningSessionSummaryHost />
        </Suspense>
        {/* Dan 2026-08-20: the tournament bust card. Same feed as the cash
          summary above, split on payload.tournament — see TournamentRankingHost. */}
        <TournamentRankingHost />
        {/* Dan 2026-08-20: "when a scheduled MTT is about to start... 5 minutes
          left, there should be a scrolling announcement across all active
          club/union cash games and tournaments." It has to reach players where
          they already are, so it rides at the app root over every page. */}
        <Suspense fallback={null}>
          <TournamentStartingTicker />
        </Suspense>
        {/* Dan 2026-08-21: when an MTT starts, the player's seat opens itself. */}
        <Suspense fallback={null}>
          <TournamentAutoSeat />
        </Suspense>
        <MilestoneToast />
        <ConnectionStatusBar />
        <Suspense fallback={null}>
          <NewVersionBanner />
        </Suspense>
        {/* Accessibility: Skip to main content link */}
        <a href="#main-content" className="skip-link">
          Skip To Main Content
        </a>

        {/* Intro video overlay - app loads in background while video plays */}
        {showIntro && (
          <Suspense fallback={null}>
            <IntroVideo
              videoSrc={`${MEDIA_BASE}videos/club-arena-intro.mp4`}
              minDuration={3000}
              maxDuration={10000}
              onComplete={handleIntroComplete}
            />
          </Suspense>
        )}

        <TOSGuard>
          {IS_NATIVE_BUILD && (
            <Suspense fallback={null}>
              <AgeGate />
              <ConsentPrompt />
            </Suspense>
          )}
          <GlobalWaitlistListener />
          <Suspense fallback={null}>
            <MessageAlertsHost />
          </Suspense>
          <Suspense fallback={null}>
            <IncomingCallAlertHost />
          </Suspense>
          <WaitlistBanner />
          {/* Offline Banner — subtle amber bar, only for navigator.onLine === false.
              2026-09-04 (disconnect audit item 7): NOT over a table. Dan: "all
              disconnection, reconnecting messages should be on the table, not
              at the top of the page." A table's felt already carries its own
              banner for exactly this state (TableConnectionBanner, "Connection
              Lost. Trying To Get You Back"), and this bar's promise - actions
              saved and synced later - is about the offline queue, which
              table actions never enter. Everywhere else it stays. */}
          {isOffline && !/^\/(table|multi)/.test(location.pathname) && (
            <div
              role="status"
              aria-live="polite"
              style={{
                position: 'fixed',
                top: 0,
                left: 0,
                right: 0,
                zIndex: 9999,
                background: 'linear-gradient(135deg, #92400e 0%, #78350f 100%)',
                color: '#fbbf24',
                textAlign: 'center',
                padding: '6px 16px',
                fontSize: '0.75rem',
                fontWeight: 600,
                letterSpacing: '0.5px',
              }}
            >
              Reconnecting - Your Actions Are Saved And Will Sync Automatically
            </div>
          )}
          <OfflineQueueBadge />
          <Suspense
            fallback={
              <>
                <NavigationProgress />
                <LoadingSpinner />
              </>
            }
          >
            <SlugEnforcer />
            {/* Hands navigate() to src/lib/routerBridge for deep links and
                plugin listeners (native). Renders nothing. */}
            <RouterBridge />
            {/* Per-route title, description, canonical, robots and JSON-LD.
                Public routes are listed in src/lib/seo.ts; all else is noindex. */}
            <RouteSeo />
            <Routes>
              {/* ═══════════════════════════════════════════════════════════════
                        PUBLIC ROUTES (No Auth Required)
                    ═══════════════════════════════════════════════════════════════ */}

              {/* Auth Page - Only accessible when NOT logged in */}
              <Route
                path="/auth"
                element={
                  <GuestGuard>
                    <AuthPage />
                  </GuestGuard>
                }
              />

              {/* Share & Invite short link opened in the app (2026-10-15). On the
                  web the World Hub serves smarter.poker/i/<CODE>; this is the
                  native deep-link landing. Resolving a code needs a session
                  (no anonymous browser may call fn_club_invite_resolve), so a
                  signed-out player is sent to CREATE AN ACCOUNT first (the
                  same redirect the /invite route uses, carrying the code) and
                  comes back here. */}
              <Route
                path="/i/:code"
                element={
                  <AuthGuard publicFallback={<InviteSignupRedirect />}>
                    <InviteCodePage />
                  </AuthGuard>
                }
              />

              {/* Public Hand Replay — shareable link, no auth required */}
              <Route path="/share/hand/:handId" element={<HandReplayerPage />} />
              <Route path="/replay" element={<SharedHandReplayPage />} />
              {/* Short shared-hand link (2026-11-06): token -> the same payload. */}
              <Route path="/h/:token" element={<ShortHandReplayPage />} />
              <Route path="/bonus-replay/:shareId" element={<SharedBonusReplayPage />} />

              {/* Scenario Sim — deterministic UI regression playback, no auth */}
              <Route path="/sim" element={<SimPage />} />

              {/* Approved footer visual harness — intentionally blank except
                  for the one application-root footer mounted below Routes. */}
              <Route path="/dev/footer" element={<ClubFooterShowcasePage />} />

              {/* Real-component browser harness. Development/test builds only;
                  production navigation cannot expose the deterministic user. */}
              <Route
                path="/dev/customization"
                element={
                  customizationHarnessEnabled ? (
                    <CustomizationStudioShowcasePage />
                  ) : (
                    <Navigate to="/" replace />
                  )
                }
              />

              {/* Real insurance and Rabbit Hunt components, driven by a
                  deterministic no-money backend. The route is unavailable in
                  normal production builds. */}
              <Route
                path="/dev/financial-decisions"
                element={
                  financialDecisionHarnessEnabled ? (
                    <FinancialDecisionShowcasePage />
                  ) : (
                    <Navigate to="/" replace />
                  )
                }
              />

              {/* ═══════════════════════════════════════════════════════════════
                    PROTECTED ROUTES (Auth Required)
                ═══════════════════════════════════════════════════════════════ */}

              {/* HomePage - Standalone without Shell, requires auth.
                  WEB: signed-out visitors (and Googlebot) get the public
                  landing page instead of a redirect to login (src/lib/seo.ts).
                  NATIVE: there is nothing to index inside the app shell and
                  the in-app AuthPage is the front door, so the guard keeps
                  routing to it. */}
              <Route
                path="/"
                element={
                  <AuthGuard
                    publicFallback={
                      IS_NATIVE_BUILD ? undefined : (
                        <RouteErrorBoundary>
                          <PokerArenaLandingPage />
                        </RouteErrorBoundary>
                      )
                    }
                  >
                    <RouteErrorBoundary>
                      <HomePage />
                    </RouteErrorBoundary>
                  </AuthGuard>
                }
              />

              {/* Table — Standalone without AppLayout shell (full-screen immersive).
                  Renders null: PersistentTableLayer (sibling of <Routes>)
                  draws the tables so they survive every route change. */}
              <Route
                path="table/:tableId"
                element={
                  <AuthGuard>
                    <PageErrorBoundary pageName="Table">
                      <TableRouteSurface />
                    </PageErrorBoundary>
                  </AuthGuard>
                }
              />

              {/* Protected routes with AppLayout shell — RouteErrorBoundary on each */}
              <Route element={<AppLayout />}>
                {/* RouteErrorBoundary wraps all AppLayout children */}

                {/* ── /clubs IS THE OLD LOBBY. IT IS GONE. ──────────────────
                   Dan 2026-08-23: "any time there experiences a crash, and you
                   click back, you get brought to this page which i believe is a
                   very old and rough club arena lobby. this needs to be 100%
                   removed and deleted and never allowed to be seen or displayed
                   again."

                   ClubCarouselPage was a SECOND lobby, predating the one on
                   `/`. It rendered clubs as generic bank glyphs instead of their
                   card art, had no ACTIVE stat at all, and computed level from a
                   different code path - so it could and did disagree with the
                   real lobby about the same club. Nothing linked to it
                   deliberately any more; it was reached by history, by a crash
                   recovery landing on the previous entry, and by nine stale
                   `/clubs` links scattered around the app.

                   Deleting the component alone would only turn those into a
                   blank route, so the path REDIRECTS. That is what makes the
                   page unreachable by any means - old link, bookmark, back
                   button after a crash - rather than merely unused. The file
                   and its stylesheet are deleted in this commit; the guard test
                   in tests/unit/deadLobbyIsGone.test.ts fails if either the
                   route or the component comes back. */}
                <Route path="clubs" element={<Navigate to="/" replace />} />

                {/* CreateClubPage was deleted with the modal redesign, but
                    old links (hamburger menu, CreateUnionPage, bookmarks)
                    still pointed here — and without this redirect they fell
                    through to clubs/:clubId with clubId="create", a club
                    that does not exist. The lobby opens CreateClubModal
                    when it sees ?create=club. */}
                <Route path="clubs/create" element={<Navigate to="/?create=club" replace />} />

                <Route
                  path="clubs/:clubId"
                  element={
                    <AuthGuard>
                      <ClubMemberGuard>
                        <PageErrorBoundary pageName="Club Home">
                          <ClubHomePage />
                        </PageErrorBoundary>
                      </ClubMemberGuard>
                    </AuthGuard>
                  }
                />
                <Route
                  path="clubs/:clubId/agents"
                  element={
                    <AuthGuard>
                      <ClubMemberGuard>
                        <PageErrorBoundary pageName="Agent Management">
                          <AgentManagementPage />
                        </PageErrorBoundary>
                      </ClubMemberGuard>
                    </AuthGuard>
                  }
                />
                <Route
                  path="clubs/:clubId/create-table"
                  element={
                    <AuthGuard>
                      <GameCreationGuard>
                        <PageErrorBoundary pageName="Create Table">
                          <CreateTablePage />
                        </PageErrorBoundary>
                      </GameCreationGuard>
                    </AuthGuard>
                  }
                />
                <Route
                  path="clubs/:clubId/table-management"
                  element={
                    <AuthGuard>
                      <ClubMemberGuard>
                        <PageErrorBoundary pageName="Table Management">
                          <GameManagementPage scope="club" />
                        </PageErrorBoundary>
                      </ClubMemberGuard>
                    </AuthGuard>
                  }
                />
                <Route
                  path="clubs/:clubId/create-table/:gameType"
                  element={
                    <AuthGuard>
                      <GameCreationGuard>
                        <PageErrorBoundary pageName="Table Config">
                          <TableConfigPage accessPrevalidated />
                        </PageErrorBoundary>
                      </GameCreationGuard>
                    </AuthGuard>
                  }
                />
                <Route
                  path="clubs/:clubId/dashboard"
                  /* TWO URLS, ONE PAGE (Phase 7).
                     This rendered exactly the same ClubDataPage as
                     clubs/:clubId/data, which the operations rail links. The
                     allowlist called it "superseded by dashboard-full", which
                     was never what it rendered. `relative="path"` resolves
                     ../data against the current URL, so the club id follows
                     without a component to carry it. */
                  element={<Navigate to="../data" relative="path" replace />}
                />
                <Route
                  path="clubs/:clubId/operations"
                  element={
                    <AuthGuard>
                      <ClubMemberGuard>
                        <PageErrorBoundary pageName="Club Operations">
                          <ClubOperationsPage />
                        </PageErrorBoundary>
                      </ClubMemberGuard>
                    </AuthGuard>
                  }
                />
                <Route
                  path="clubs/:clubId/finance"
                  element={
                    <AuthGuard>
                      <ClubMemberGuard>
                        <PageErrorBoundary pageName="Finance And Risk">
                          <ClubFinanceWorkspacePage />
                        </PageErrorBoundary>
                      </ClubMemberGuard>
                    </AuthGuard>
                  }
                />
                <Route
                  path="clubs/:clubId/control"
                  element={
                    <AuthGuard>
                      <ClubMemberGuard>
                        <PageErrorBoundary pageName="Club Control">
                          <ClubControlWorkspacePage />
                        </PageErrorBoundary>
                      </ClubMemberGuard>
                    </AuthGuard>
                  }
                />
                <Route
                  path="clubs/:clubId/dashboard-full"
                  element={
                    <AuthGuard>
                      <ClubMemberGuard>
                        <PageErrorBoundary pageName="Club Dashboard">
                          <ClubDashboard />
                        </PageErrorBoundary>
                      </ClubMemberGuard>
                    </AuthGuard>
                  }
                />
                {/* ONE LOBBY (2026-08-23). This route rendered ClubLobby: a
                    second, 820-line club lobby with its own inline cards, its
                    own filters and its own realtime, for the same club the
                    canonical Lobby V2 at /clubs/:clubId already serves. Two
                    implementations of one screen is the parallel system the
                    Lobby V2 spec forbids, and it was the last surface still
                    shipping the retired card look after PR #313.

                    ClubHomePage reads :clubId from the route, so it renders
                    here unchanged - every existing link (QuickActionsBar, the
                    club dashboard, the table's back-navigation) keeps working
                    and now lands on the same lobby as everything else. */}
                <Route
                  path="clubs/:clubId/lobby"
                  element={
                    <AuthGuard>
                      <ClubMemberGuard>
                        <PageErrorBoundary pageName="Club Lobby">
                          <ClubHomePage />
                        </PageErrorBoundary>
                      </ClubMemberGuard>
                    </AuthGuard>
                  }
                />
                <Route
                  path="clubs/:clubId/tournaments"
                  element={
                    <AuthGuard>
                      <ClubMemberGuard>
                        <PageErrorBoundary pageName="Tournaments">
                          <TournamentPage />
                        </PageErrorBoundary>
                      </ClubMemberGuard>
                    </AuthGuard>
                  }
                />
                <Route
                  path="clubs/:clubId/messages"
                  element={
                    <AuthGuard>
                      <ClubMemberGuard>
                        <PageErrorBoundary pageName="Messages">
                          <NavigateToMessenger />
                        </PageErrorBoundary>
                      </ClubMemberGuard>
                    </AuthGuard>
                  }
                />
                <Route
                  path="tournaments/:tournamentId"
                  element={
                    <AuthGuard>
                      <PageErrorBoundary pageName="Tournament Details">
                        <TournamentDetails />
                      </PageErrorBoundary>
                    </AuthGuard>
                  }
                />
                <Route path="tournament-lobby" element={<Navigate to="/tournaments" replace />} />
                <Route
                  path="tournaments"
                  element={
                    <AuthGuard>
                      <PageErrorBoundary pageName="Tournament Lobby">
                        <TournamentLobbyPage />
                      </PageErrorBoundary>
                    </AuthGuard>
                  }
                />
                <Route
                  path="tournament-results"
                  element={
                    <AuthGuard>
                      <PageErrorBoundary pageName="Tournament Results">
                        <TournamentResultsPage />
                      </PageErrorBoundary>
                    </AuthGuard>
                  }
                />
                <Route
                  path="hand-history"
                  element={
                    <AuthGuard>
                      <PageErrorBoundary pageName="Hand History">
                        <HandHistoryPage />
                      </PageErrorBoundary>
                    </AuthGuard>
                  }
                />
                <Route
                  path="agent-management"
                  element={
                    <AuthGuard>
                      <PageErrorBoundary pageName="Agent Management">
                        <LegacyClubToolRedirect destination="agents" toolName="Agent Management" />
                      </PageErrorBoundary>
                    </AuthGuard>
                  }
                />

                {/* Unions */}
                <Route
                  path="unions"
                  element={
                    <AuthGuard>
                      <UnionNetworkGuard>
                        <PageErrorBoundary pageName="Unions">
                          <UnionsPage />
                        </PageErrorBoundary>
                      </UnionNetworkGuard>
                    </AuthGuard>
                  }
                />
                <Route
                  path="unions/create"
                  element={
                    <AuthGuard>
                      <UnionCreationGuard>
                        <PageErrorBoundary pageName="Create Union">
                          <CreateUnionPage />
                        </PageErrorBoundary>
                      </UnionCreationGuard>
                    </AuthGuard>
                  }
                />
                <Route
                  path="unions/:unionId"
                  element={
                    <AuthGuard>
                      <PageErrorBoundary pageName="Union Details">
                        <UnionDetailPage />
                      </PageErrorBoundary>
                    </AuthGuard>
                  }
                />
                <Route
                  path="unions/:unionId/operations"
                  element={
                    <AuthGuard>
                      <UnionOverseerGuard>
                        <PageErrorBoundary pageName="Union Operations">
                          <UnionDashboardPage />
                        </PageErrorBoundary>
                      </UnionOverseerGuard>
                    </AuthGuard>
                  }
                />
                <Route
                  path="unions/:unionId/diamond-costs"
                  element={
                    <AuthGuard>
                      <UnionOverseerGuard>
                        <PageErrorBoundary pageName="Club And Union Diamond Costs">
                          <ClubDiamondCostsPage scopeKind="union" />
                        </PageErrorBoundary>
                      </UnionOverseerGuard>
                    </AuthGuard>
                  }
                />
                <Route
                  path="unions/:unionId/table-management"
                  element={
                    <AuthGuard>
                      <UnionOverseerGuard authority="game-management">
                        <PageErrorBoundary pageName="Union Table Management">
                          <GameManagementPage scope="union" />
                        </PageErrorBoundary>
                      </UnionOverseerGuard>
                    </AuthGuard>
                  }
                />
                {/*
                  What the union PRODUCED, as against what it billed. The rake
                  snapshot could always answer the union question, but only
                  from inside a member club - so a union lead who owns no club
                  had no door to it, and one who owns two had to pick a club
                  and hope the figure above it was the union's.

                  No ClubMemberGuard here, deliberately: the whole point is a
                  union lead who is not a member of any club in it. The RPC is
                  gated on ca_can_oversee_union and raises on its own.
                */}
                <Route
                  path="unions/:unionId/data/advanced"
                  element={
                    <AuthGuard>
                      <PageErrorBoundary pageName="Union Report">
                        <UnionReportRedirect />
                      </PageErrorBoundary>
                    </AuthGuard>
                  }
                />
                <Route
                  path="unions/:unionId/data"
                  element={
                    <AuthGuard>
                      <UnionOverseerGuard>
                        <PageErrorBoundary pageName="Union Data">
                          <UnionDataPage />
                        </PageErrorBoundary>
                      </UnionOverseerGuard>
                    </AuthGuard>
                  }
                />
                {/*
                  The union lead's side of the weekly square-up. Separate from
                  settlement because settlement moves chips and this does not:
                  this is the billing record, who was billed, who was told, and
                  - the part a per-club view structurally cannot show - who was
                  missed.
                */}
                <Route
                  path="unions/:unionId/statements"
                  element={
                    <AuthGuard>
                      <UnionOverseerGuard>
                        <PageErrorBoundary pageName="Union Statements">
                          <UnionStatementsPage />
                        </PageErrorBoundary>
                      </UnionOverseerGuard>
                    </AuthGuard>
                  }
                />
                <Route
                  path="unions/:unionId/settlement"
                  element={
                    <AuthGuard>
                      <UnionOverseerGuard>
                        <PageErrorBoundary pageName="Settlement">
                          <SettlementPage />
                        </PageErrorBoundary>
                      </UnionOverseerGuard>
                    </AuthGuard>
                  }
                />
                <Route
                  path="clubs/:clubId/settlement"
                  element={
                    <AuthGuard>
                      <ClubMemberGuard>
                        <PageErrorBoundary pageName="Settlement">
                          <SettlementPage />
                        </PageErrorBoundary>
                      </ClubMemberGuard>
                    </AuthGuard>
                  }
                />

                {/* User */}
                <Route path="challenges/:cycle?" element={<DailyChallengesRoute />} />
                <Route
                  path="profile"
                  element={
                    <AuthGuard>
                      <PageErrorBoundary pageName="Profile">
                        <ProfilePage />
                      </PageErrorBoundary>
                    </AuthGuard>
                  }
                />
                <Route
                  path="profile/:userId"
                  element={
                    <AuthGuard>
                      <PageErrorBoundary pageName="Public Profile">
                        <PublicProfilePage />
                      </PageErrorBoundary>
                    </AuthGuard>
                  }
                />
                <Route
                  path="settings"
                  element={
                    <AuthGuard>
                      <PageErrorBoundary pageName="Settings">
                        <SettingsPage />
                      </PageErrorBoundary>
                    </AuthGuard>
                  }
                />

                {/* New Pages */}
                <Route
                  path="play"
                  element={
                    <AuthGuard>
                      <PageErrorBoundary pageName="Play And Review">
                        <PlayWorkspacePage />
                      </PageErrorBoundary>
                    </AuthGuard>
                  }
                />
                <Route
                  path="leaderboard"
                  element={
                    <AuthGuard>
                      <PageErrorBoundary pageName="Leaderboard">
                        <LeaderboardPage />
                      </PageErrorBoundary>
                    </AuthGuard>
                  }
                />
                <Route path="history" element={<Navigate to="/hand-history" replace />} />
                <Route
                  path="rewards"
                  element={
                    <AuthGuard>
                      <PageErrorBoundary pageName="Rewards Center">
                        <RewardsWorkspacePage />
                      </PageErrorBoundary>
                    </AuthGuard>
                  }
                />
                {/* The 25 To 1K Bankroll Challenge rules and progress (Dan
                    2026-12-02). Open to everyone: the rules are public and the
                    progress panel asks a signed-out visitor to sign in. */}
                <Route
                  path="bankroll-challenge"
                  element={
                    <PageErrorBoundary pageName="Bankroll Challenge">
                      <BankrollChallengePage />
                    </PageErrorBoundary>
                  }
                />
                <Route
                  path="wallet"
                  element={
                    <AuthGuard>
                      <PageErrorBoundary pageName="Wallet">
                        <PlayerWalletPage />
                      </PageErrorBoundary>
                    </AuthGuard>
                  }
                />
                <Route
                  path="notifications"
                  element={
                    <AuthGuard>
                      <PageErrorBoundary pageName="Notifications">
                        <NotificationsPage />
                      </PageErrorBoundary>
                    </AuthGuard>
                  }
                />
                <Route
                  path="community"
                  element={
                    <AuthGuard>
                      <PageErrorBoundary pageName="Community Center">
                        <CommunityWorkspacePage />
                      </PageErrorBoundary>
                    </AuthGuard>
                  }
                />
                <Route
                  path="messages"
                  element={
                    <AuthGuard>
                      <PageErrorBoundary pageName="Messages">
                        <NavigateToMessenger />
                      </PageErrorBoundary>
                    </AuthGuard>
                  }
                />
                <Route
                  path="messages/new"
                  element={
                    <AuthGuard>
                      <PageErrorBoundary pageName="New Message">
                        <NavigateToMessenger />
                      </PageErrorBoundary>
                    </AuthGuard>
                  }
                />
                <Route
                  path="messages/:conversationId"
                  element={
                    <AuthGuard>
                      <PageErrorBoundary pageName="Messages">
                        <NavigateToMessenger />
                      </PageErrorBoundary>
                    </AuthGuard>
                  }
                />
                <Route
                  path="messages/clubs"
                  element={
                    <AuthGuard>
                      <PageErrorBoundary pageName="Club Messages">
                        <NavigateToMessenger />
                      </PageErrorBoundary>
                    </AuthGuard>
                  }
                />
                <Route
                  path="messages/clubs/:conversationId"
                  element={
                    <AuthGuard>
                      <PageErrorBoundary pageName="Club Messages">
                        <NavigateToMessenger />
                      </PageErrorBoundary>
                    </AuthGuard>
                  }
                />
                <Route
                  path="search"
                  element={
                    <AuthGuard>
                      <PageErrorBoundary pageName="Search">
                        <SearchPage />
                      </PageErrorBoundary>
                    </AuthGuard>
                  }
                />
                {/* Help Center is public (no AuthGuard), like the legal
                    pages: the FAQ is the page search engines should find. */}
                <Route
                  path="help"
                  element={
                    <PageErrorBoundary pageName="Help">
                      <HelpPage />
                    </PageErrorBoundary>
                  }
                />
                <Route
                  path="cashier"
                  element={
                    <AuthGuard>
                      <PageErrorBoundary pageName="Cashier">
                        <CashierEntrance />
                      </PageErrorBoundary>
                    </AuthGuard>
                  }
                />
                {/* Query parameter club routes for bottom nav */}
                <Route
                  path="players"
                  element={
                    <AuthGuard>
                      <PageErrorBoundary pageName="Club Members">
                        <LegacyClubToolRedirect destination="members" toolName="Players" />
                      </PageErrorBoundary>
                    </AuthGuard>
                  }
                />
                {/* Club Data is the owner-facing money view: what the club
                    generated and what it owes the union. The older multi-tab
                    dashboard stays reachable at clubs/:clubId/dashboard-full. */}
                <Route
                  path="data"
                  element={
                    <AuthGuard>
                      <PageErrorBoundary pageName="Club Data">
                        <LegacyClubToolRedirect destination="data" toolName="Club Data" />
                      </PageErrorBoundary>
                    </AuthGuard>
                  }
                />
                <Route
                  path="clubs/:clubId/data"
                  element={
                    <AuthGuard>
                      <ClubMemberGuard>
                        <PageErrorBoundary pageName="Club Data">
                          <ClubDataGuard>
                            {(scope) => <ClubDataSimplePage authorizedScope={scope} />}
                          </ClubDataGuard>
                        </PageErrorBoundary>
                      </ClubMemberGuard>
                    </AuthGuard>
                  }
                />
                <Route
                  path="clubs/:clubId/data/advanced"
                  element={
                    <AuthGuard>
                      <ClubMemberGuard>
                        <PageErrorBoundary pageName="Club Data Report">
                          <UnionReportRedirect />
                        </PageErrorBoundary>
                      </ClubMemberGuard>
                    </AuthGuard>
                  }
                />
                <Route
                  path="admin"
                  element={
                    <AuthGuard>
                      <PageErrorBoundary pageName="Admin Dashboard">
                        <AdminDashboardPage />
                      </PageErrorBoundary>
                    </AuthGuard>
                  }
                />
                <Route
                  path="player-sessions"
                  /* CLUB PLAYER OPERATIONS ARE CLUB-SCOPED (Phase 7).
                     PlayerSessionsPage was a global, unparameterised twin of
                     clubs/:clubId/members with no door. It resolved a club for
                     itself, which is exactly what LegacyClubToolRedirect does
                     for the other four legacy operator URLs - so it joins them
                     rather than keeping a second answer to the same question. */
                  element={
                    <AuthGuard>
                      <PageErrorBoundary pageName="Players">
                        <LegacyClubToolRedirect destination="members" toolName="Players" />
                      </PageErrorBoundary>
                    </AuthGuard>
                  }
                />
                <Route
                  path="agent-dashboard"
                  element={
                    <AuthGuard>
                      <PageErrorBoundary pageName="Agent Dashboard">
                        <AgentDashboardPage />
                      </PageErrorBoundary>
                    </AuthGuard>
                  }
                />
                <Route
                  path="clubs/:clubId/cashier"
                  element={
                    <AuthGuard>
                      <ClubMemberGuard>
                        <PageErrorBoundary pageName="Cashier">
                          <CashierTradePage />
                        </PageErrorBoundary>
                      </ClubMemberGuard>
                    </AuthGuard>
                  }
                />
                {/* Cashier Phase 5: the full cross-wallet statement and its
                    export. Member-reachable like the Cashier itself; what it
                    may show is decided by fn_cashier_statement_page. */}
                <Route
                  path="clubs/:clubId/cashier/statements"
                  element={
                    <AuthGuard>
                      <ClubMemberGuard>
                        <PageErrorBoundary pageName="Cashier">
                          <CashierStatementsPage />
                        </PageErrorBoundary>
                      </ClubMemberGuard>
                    </AuthGuard>
                  }
                />
                <Route
                  path="clubs/:clubId/cashier-classic"
                  element={
                    <AuthGuard>
                      <ClubMemberGuard>
                        <PageErrorBoundary pageName="Cashier">
                          <CashierEntrance />
                        </PageErrorBoundary>
                      </ClubMemberGuard>
                    </AuthGuard>
                  }
                />
                <Route path="hands" element={<Navigate to="/hand-history" replace />} />
                <Route
                  path="clubs/:clubId/agent-dashboard"
                  element={
                    <AuthGuard>
                      <ClubMemberGuard>
                        <PageErrorBoundary pageName="Super Agent Dashboard">
                          <SuperAgentDashboard />
                        </PageErrorBoundary>
                      </ClubMemberGuard>
                    </AuthGuard>
                  }
                />
                <Route
                  path="achievements"
                  element={
                    <AuthGuard>
                      <PageErrorBoundary pageName="Achievements">
                        <AchievementsPage />
                      </PageErrorBoundary>
                    </AuthGuard>
                  }
                />
                <Route
                  path="clubs/:clubId/applicants"
                  element={
                    <AuthGuard>
                      <ClubMemberGuard>
                        <PageErrorBoundary pageName="Club Applicants">
                          <ClubApplicantsPage />
                        </PageErrorBoundary>
                      </ClubMemberGuard>
                    </AuthGuard>
                  }
                />
                <Route
                  path="clubs/:clubId/members"
                  element={
                    <AuthGuard>
                      <ClubMemberGuard>
                        <PageErrorBoundary pageName="Club Members">
                          <ClubPlayersDoor />
                        </PageErrorBoundary>
                      </ClubMemberGuard>
                    </AuthGuard>
                  }
                />
                <Route
                  path="clubs/:clubId/roster-export"
                  element={
                    <AuthGuard>
                      <ClubMemberGuard>
                        <PageErrorBoundary pageName="Roster Export">
                          <ClubRosterExportPage />
                        </PageErrorBoundary>
                      </ClubMemberGuard>
                    </AuthGuard>
                  }
                />
                <Route
                  path="clubs/:clubId/change-history"
                  element={
                    <AuthGuard>
                      <ClubMemberGuard>
                        <PageErrorBoundary pageName="Change History">
                          <ClubChangeHistoryPage />
                        </PageErrorBoundary>
                      </ClubMemberGuard>
                    </AuthGuard>
                  }
                />
                {/* THE DIAMOND WHEEL (Dan 2026-09-07). A member spins diamonds for
                    chips, diamonds or nothing at 80 percent return; the wheel never
                    pays more than it takes in. Player route here, operator console
                    at wheel-operations (finance access in the operations registry).
                    docs/changelog/2026-09-07-diamond-wheel.md */}
                <Route
                  path="clubs/:clubId/wheel"
                  element={
                    <AuthGuard>
                      <ClubMemberGuard>
                        <PageErrorBoundary pageName="Diamond Wheel">
                          <DiamondWheelPage />
                        </PageErrorBoundary>
                      </ClubMemberGuard>
                    </AuthGuard>
                  }
                />
                <Route
                  path="clubs/:clubId/wheel-operations"
                  element={
                    <AuthGuard>
                      <ClubMemberGuard>
                        <PageErrorBoundary pageName="Diamond Wheel Operations">
                          <ClubWheelOperationsPage />
                        </PageErrorBoundary>
                      </ClubMemberGuard>
                    </AuthGuard>
                  }
                />
                {/* THE DIAMOND GAMES (Dan 2026-09-08): the lobby for the three
                    diamond-to-chip games, Plinko and Crash beside the wheel, and one
                    operator console for the two new games (finance access).
                    docs/changelog/2026-09-08-diamond-plinko-and-crash.md */}
                <Route
                  path="clubs/:clubId/diamond-games"
                  element={
                    <AuthGuard>
                      <ClubMemberGuard>
                        <PageErrorBoundary pageName="Diamond Games">
                          <DiamondGamesPage />
                        </PageErrorBoundary>
                      </ClubMemberGuard>
                    </AuthGuard>
                  }
                />
                <Route
                  path="clubs/:clubId/plinko"
                  element={
                    <AuthGuard>
                      <ClubMemberGuard>
                        <PageErrorBoundary pageName={DIAMOND_GAME_TITLES.plinko}>
                          <DiamondPlinkoPage />
                        </PageErrorBoundary>
                      </ClubMemberGuard>
                    </AuthGuard>
                  }
                />
                <Route
                  path="clubs/:clubId/crash"
                  element={
                    <AuthGuard>
                      <ClubMemberGuard>
                        <PageErrorBoundary pageName={DIAMOND_GAME_TITLES.crash}>
                          <DiamondCrashPage />
                        </PageErrorBoundary>
                      </ClubMemberGuard>
                    </AuthGuard>
                  }
                />
                <Route
                  path="clubs/:clubId/crossing"
                  element={
                    <AuthGuard>
                      <ClubMemberGuard>
                        <PageErrorBoundary pageName={DIAMOND_GAME_TITLES.crossing}>
                          <DiamondChoicePage key="crossing" game="crossing" />
                        </PageErrorBoundary>
                      </ClubMemberGuard>
                    </AuthGuard>
                  }
                />
                <Route
                  path="clubs/:clubId/mines"
                  element={
                    <AuthGuard>
                      <ClubMemberGuard>
                        <PageErrorBoundary pageName={DIAMOND_GAME_TITLES.mines}>
                          <DiamondChoicePage key="mines" game="mines" />
                        </PageErrorBoundary>
                      </ClubMemberGuard>
                    </AuthGuard>
                  }
                />
                <Route
                  path="clubs/:clubId/earn-diamonds"
                  element={
                    <AuthGuard>
                      <ClubMemberGuard>
                        <PageErrorBoundary pageName="Earn Diamonds">
                          <DiamondEarnPage />
                        </PageErrorBoundary>
                      </ClubMemberGuard>
                    </AuthGuard>
                  }
                />
                <Route
                  path="clubs/:clubId/diamond-games-operations"
                  element={
                    <AuthGuard>
                      <ClubMemberGuard>
                        <PageErrorBoundary pageName="Diamond Games Operations">
                          <ClubDiamondGamesOperationsPage />
                        </PageErrorBoundary>
                      </ClubMemberGuard>
                    </AuthGuard>
                  }
                />
                <Route
                  path="clubs/:clubId/diamond-costs"
                  element={
                    <AuthGuard>
                      <ClubMemberGuard>
                        <PageErrorBoundary pageName="Club And Union Diamond Costs">
                          <ClubDiamondCostsPage scopeKind="club" />
                        </PageErrorBoundary>
                      </ClubMemberGuard>
                    </AuthGuard>
                  }
                />
                <Route
                  path="clubs/:clubId/promo-vault"
                  element={
                    <AuthGuard>
                      <ClubMemberGuard>
                        <PageErrorBoundary pageName="Promo Vault">
                          <PromoVaultPage />
                        </PageErrorBoundary>
                      </ClubMemberGuard>
                    </AuthGuard>
                  }
                />
                <Route
                  path="clubs/:clubId/members/:userId"
                  element={
                    <AuthGuard>
                      <ClubMemberGuard>
                        <PageErrorBoundary pageName="Member Management">
                          <ClubMemberDoor />
                        </PageErrorBoundary>
                      </ClubMemberGuard>
                    </AuthGuard>
                  }
                />
                <Route
                  path="clubs/:clubId/members/:userId/statistics"
                  element={
                    <AuthGuard>
                      <ClubMemberGuard>
                        <PageErrorBoundary pageName="Player Statistics">
                          <PlayerStatisticsPage />
                        </PageErrorBoundary>
                      </ClubMemberGuard>
                    </AuthGuard>
                  }
                />
                <Route
                  path="friends"
                  element={
                    <AuthGuard>
                      <PageErrorBoundary pageName="Friends">
                        <FriendsPage />
                      </PageErrorBoundary>
                    </AuthGuard>
                  }
                />
                <Route
                  path="rakeback"
                  element={
                    <AuthGuard>
                      <PageErrorBoundary pageName="Rakeback">
                        <RakebackPage />
                      </PageErrorBoundary>
                    </AuthGuard>
                  }
                />
                <Route
                  path="clubs/:clubId/jackpot"
                  element={
                    <AuthGuard>
                      <ClubMemberGuard>
                        <PageErrorBoundary pageName="Bad Beat Jackpot">
                          <BadBeatJackpotPage />
                        </PageErrorBoundary>
                      </ClubMemberGuard>
                    </AuthGuard>
                  }
                />
                <Route
                  path="stats"
                  element={
                    <AuthGuard>
                      <PageErrorBoundary pageName="Player Stats">
                        <PlayerStatsPage />
                      </PageErrorBoundary>
                    </AuthGuard>
                  }
                />
                <Route
                  path="stats/:userId"
                  element={
                    <AuthGuard>
                      <PageErrorBoundary pageName="Player Stats">
                        <PlayerStatsPage />
                      </PageErrorBoundary>
                    </AuthGuard>
                  }
                />
                <Route
                  path="promotions"
                  element={
                    <AuthGuard>
                      <PageErrorBoundary pageName="Promotions">
                        <PromotionsPage />
                      </PageErrorBoundary>
                    </AuthGuard>
                  }
                />
                <Route
                  path="clubs/:clubId/promotions"
                  element={
                    <AuthGuard>
                      <ClubMemberGuard>
                        <PageErrorBoundary pageName="Promotions">
                          <PromotionsPage />
                        </PageErrorBoundary>
                      </ClubMemberGuard>
                    </AuthGuard>
                  }
                />
                <Route
                  path="welcome-messages"
                  element={
                    <AuthGuard>
                      <PageErrorBoundary pageName="Custom Welcome Message">
                        <ClubWelcomeMessagePage />
                      </PageErrorBoundary>
                    </AuthGuard>
                  }
                />
                <Route
                  path="clubs/:clubId/welcome-message"
                  element={
                    <AuthGuard>
                      <ClubMemberGuard>
                        <PageErrorBoundary pageName="Custom Welcome Message">
                          <ClubWelcomeMessagePage />
                        </PageErrorBoundary>
                      </ClubMemberGuard>
                    </AuthGuard>
                  }
                />
                <Route
                  path="clubs/:clubId/banner-displays"
                  element={
                    <AuthGuard>
                      <ClubMemberGuard>
                        <PageErrorBoundary pageName="Banner Displays">
                          <ClubBannerDisplaysPage />
                        </PageErrorBoundary>
                      </ClubMemberGuard>
                    </AuthGuard>
                  }
                />
                <Route
                  path="clubs/:clubId/settings"
                  element={
                    <AuthGuard>
                      <ClubMemberGuard>
                        <PageErrorBoundary pageName="Club Settings">
                          <ClubSettingsPage />
                        </PageErrorBoundary>
                      </ClubMemberGuard>
                    </AuthGuard>
                  }
                />
                <Route
                  path="transactions"
                  element={
                    <AuthGuard>
                      <PageErrorBoundary pageName="Transaction History">
                        <TransactionHistoryPage />
                      </PageErrorBoundary>
                    </AuthGuard>
                  }
                />
                <Route
                  path="invite/:clubId"
                  element={
                    <AuthGuard publicFallback={<InviteSignupRedirect />}>
                      <PageErrorBoundary pageName="Invite">
                        <InvitePage />
                      </PageErrorBoundary>
                    </AuthGuard>
                  }
                />
                <Route
                  path="invite"
                  element={
                    <AuthGuard>
                      <PageErrorBoundary pageName="Invite">
                        <LegacyClubToolRedirect destination="invite" toolName="Club Invite" />
                      </PageErrorBoundary>
                    </AuthGuard>
                  }
                />
                <Route
                  path="report/:playerId"
                  element={
                    <AuthGuard>
                      <PageErrorBoundary pageName="Report Player">
                        <ReportPlayerPage />
                      </PageErrorBoundary>
                    </AuthGuard>
                  }
                />
                <Route
                  path="clubs/:clubId/reports"
                  element={
                    <AuthGuard>
                      <ClubMemberGuard>
                        <PageErrorBoundary pageName="Report Review">
                          <ReportReviewPage />
                        </PageErrorBoundary>
                      </ClubMemberGuard>
                    </AuthGuard>
                  }
                />
                <Route
                  path="clubs/:clubId/hand-review"
                  element={
                    <AuthGuard>
                      <ClubMemberGuard>
                        <PageErrorBoundary pageName="Hand Review">
                          <ClubHandReviewPage />
                        </PageErrorBoundary>
                      </ClubMemberGuard>
                    </AuthGuard>
                  }
                />
                <Route
                  path="clubs/:clubId/insurance-report"
                  element={
                    <AuthGuard>
                      <ClubMemberGuard>
                        <PageErrorBoundary pageName="Insurance Report">
                          <ClubInsuranceReportPage />
                        </PageErrorBoundary>
                      </ClubMemberGuard>
                    </AuthGuard>
                  }
                />
                <Route
                  path="clubs/:clubId/tables/:tableId/bomb-settings"
                  element={
                    <AuthGuard>
                      <ClubMemberGuard>
                        <PageErrorBoundary pageName="Table Bomb Settings">
                          <TableBombSettingsPage />
                        </PageErrorBoundary>
                      </ClubMemberGuard>
                    </AuthGuard>
                  }
                />
                <Route
                  path="clubs/:clubId/bomb-pot-report"
                  element={
                    <AuthGuard>
                      <ClubMemberGuard>
                        <PageErrorBoundary pageName="Bomb Pot Report">
                          <ClubBombPotReportPage />
                        </PageErrorBoundary>
                      </ClubMemberGuard>
                    </AuthGuard>
                  }
                />
                <Route
                  path="clubs/:clubId/announcements"
                  element={
                    <AuthGuard>
                      <ClubMemberGuard>
                        <PageErrorBoundary pageName="Announcements">
                          <ClubAnnouncementsPage />
                        </PageErrorBoundary>
                      </ClubMemberGuard>
                    </AuthGuard>
                  }
                />
                {/* A club owner buys a picture on a surface, in diamonds
                    (2026-09-03). Staff-only inside the page, fail-closed. */}
                <Route
                  path="clubs/:clubId/advertise"
                  element={
                    <AuthGuard>
                      <ClubMemberGuard>
                        <PageErrorBoundary pageName="Advertise">
                          <ClubAdvertisePage />
                        </PageErrorBoundary>
                      </ClubMemberGuard>
                    </AuthGuard>
                  }
                />
                {/* An outside sponsor, signed in, books a picture that sends
                    players to their own site and is invoiced off platform
                    (2026-09-13). Any account; the house reviews every flight. */}
                <Route
                  path="advertise"
                  element={
                    <AuthGuard>
                      <PageErrorBoundary pageName="Advertise">
                        <ClubAdvertisePage mode="sponsor" />
                      </PageErrorBoundary>
                    </AuthGuard>
                  }
                />
                <Route
                  path="vip"
                  element={
                    <AuthGuard>
                      <PageErrorBoundary pageName="VIP">
                        <VIPPage />
                      </PageErrorBoundary>
                    </AuthGuard>
                  }
                />
                <Route
                  path="clubs/:clubId/financials"
                  element={
                    <AuthGuard>
                      <ClubMemberGuard>
                        <PageErrorBoundary pageName="Club Financials">
                          <ClubFinancialsPage />
                        </PageErrorBoundary>
                      </ClubMemberGuard>
                    </AuthGuard>
                  }
                />
                <Route
                  path="financial-alerts"
                  element={
                    <AuthGuard>
                      <PlatformStaffGuard>
                        <Navigate replace to="/financial-incidents" />
                      </PlatformStaffGuard>
                    </AuthGuard>
                  }
                />
                <Route
                  path="financial-incidents"
                  element={
                    <AuthGuard>
                      <FinancialAdminGate>
                        <PageErrorBoundary pageName="Drift Incidents">
                          <DriftIncidentsPage />
                        </PageErrorBoundary>
                      </FinancialAdminGate>
                    </AuthGuard>
                  }
                />
                <Route
                  path="disputes"
                  element={
                    <AuthGuard>
                      <PageErrorBoundary pageName="Disputes">
                        <DisputeManagementPage />
                      </PageErrorBoundary>
                    </AuthGuard>
                  }
                />
                <Route
                  path="clubs/:clubId/disputes"
                  element={
                    <AuthGuard>
                      <ClubMemberGuard>
                        <PageErrorBoundary pageName="Disputes">
                          <DisputeManagementPage />
                        </PageErrorBoundary>
                      </ClubMemberGuard>
                    </AuthGuard>
                  }
                />
                <Route
                  path="financial-health"
                  element={
                    <AuthGuard>
                      <PlatformStaffGuard>
                        <PageErrorBoundary pageName="Financial Health">
                          <FinancialHealthPage />
                        </PageErrorBoundary>
                      </PlatformStaffGuard>
                    </AuthGuard>
                  }
                />
                <Route
                  path="financial-admin"
                  element={
                    <AuthGuard>
                      <PageErrorBoundary pageName="Financial Admin Hub">
                        <FinancialAdminHub />
                      </PageErrorBoundary>
                    </AuthGuard>
                  }
                />
                <Route
                  path="rate-audit"
                  element={
                    <AuthGuard>
                      <PageErrorBoundary pageName="Rate Audit">
                        <RateAuditPage />
                      </PageErrorBoundary>
                    </AuthGuard>
                  }
                />
                <Route
                  path="settlement-dashboard"
                  element={
                    <AuthGuard>
                      <PageErrorBoundary pageName="Settlement Dashboard">
                        <SettlementDashboardPage />
                      </PageErrorBoundary>
                    </AuthGuard>
                  }
                />
                <Route
                  path="agent-portal"
                  element={
                    <AuthGuard>
                      <PageErrorBoundary pageName="Agent Portal">
                        <AgentPortalPage />
                      </PageErrorBoundary>
                    </AuthGuard>
                  }
                />
                <Route
                  path="rakeback-dashboard"
                  /* ONE RAKEBACK DISPLAY (Phase 7, Dan 2026-08-31).
                     RakebackDashboard was a second player-facing rakeback view
                     beside /rakeback, reachable only by typing the URL. Same
                     ruling as notification-center on 2026-08-25: one display
                     per thing. Kept as a redirect so bookmarks still land. */
                  element={<Navigate to="/rakeback" replace />}
                />
                <Route
                  path="credit-admin"
                  element={
                    <AuthGuard>
                      <PageErrorBoundary pageName="Credit Admin">
                        <CreditAdminPanel />
                      </PageErrorBoundary>
                    </AuthGuard>
                  }
                />
                <Route
                  path="settlement-history"
                  element={
                    <AuthGuard>
                      <PageErrorBoundary pageName="Settlement History">
                        <SettlementHistoryPage />
                      </PageErrorBoundary>
                    </AuthGuard>
                  }
                />
                <Route
                  path="flash-pool"
                  element={
                    <AuthGuard>
                      <PageErrorBoundary pageName="Flash Pool">
                        <FlashPoolPage />
                      </PageErrorBoundary>
                    </AuthGuard>
                  }
                />
                <Route
                  path="session-history"
                  element={
                    <AuthGuard>
                      <PageErrorBoundary pageName="Session History">
                        <SessionHistoryPage />
                      </PageErrorBoundary>
                    </AuthGuard>
                  }
                />
                {/* /bonuses: the Daily Club Arena Bonus sheet as a page. The
                    chip ladder that lived here was retired on 2026-09-07. */}
                <Route
                  path="bonuses"
                  element={
                    <AuthGuard>
                      <PageErrorBoundary pageName="Daily Bonus">
                        <DailyBonusPage />
                      </PageErrorBoundary>
                    </AuthGuard>
                  }
                />
                {/* LIGHTNING PHASE 6: /lightning/:clusterId, the one door to a
                    Lightning Cluster. */}
                <Route
                  path="lightning/:clusterId"
                  element={
                    <AuthGuard>
                      <PageErrorBoundary pageName="Lightning">
                        <LightningEntryPage />
                      </PageErrorBoundary>
                    </AuthGuard>
                  }
                />
                <Route
                  path="waitlist"
                  /* THE WAITLIST LIVES WHERE THE TABLES ARE (Phase 7).
                     table_waitlist carries 10,055 rows, every one of them put
                     there by the lobby and table flow. This standalone page was
                     a second view of the same queue that nothing linked to.
                     Redirected to the arena, where the tables and their queues
                     actually are. */
                  element={<Navigate to="/" replace />}
                />
                <Route
                  path="clubs/:clubId/blacklist"
                  element={
                    <AuthGuard>
                      <ClubMemberGuard>
                        <PageErrorBoundary pageName="Blacklist Manager">
                          <BlacklistManagerPage />
                        </PageErrorBoundary>
                      </ClubMemberGuard>
                    </AuthGuard>
                  }
                />
                <Route
                  path="clubs/:clubId/rules"
                  element={
                    <AuthGuard>
                      <ClubMemberGuard>
                        <PageErrorBoundary pageName="Club Rules">
                          <ClubRulesPage />
                        </PageErrorBoundary>
                      </ClubMemberGuard>
                    </AuthGuard>
                  }
                />
                <Route
                  path="notification-center"
                  element={
                    <AuthGuard>
                      <PageErrorBoundary pageName="Notification Center">
                        <NotificationCenter />
                      </PageErrorBoundary>
                    </AuthGuard>
                  }
                />
                <Route
                  path="clubs-list"
                  element={
                    <AuthGuard>
                      <PageErrorBoundary pageName="Clubs List">
                        <ClubsPage />
                      </PageErrorBoundary>
                    </AuthGuard>
                  }
                />

                {/* Q4: Backported Pages (Hub → Club Arena) */}
                <Route
                  path="anti-cheat"
                  /* The legacy global entrance. Anti-cheat is club-owned data,
                     so it now has a club-scoped route below and a door on the
                     operations rail. This one resolves a club and forwards,
                     exactly as the four other legacy operator URLs do. */
                  element={
                    <AuthGuard>
                      <PageErrorBoundary pageName="Anti-Cheat">
                        <LegacyClubToolRedirect destination="anti-cheat" toolName="Anti-Cheat" />
                      </PageErrorBoundary>
                    </AuthGuard>
                  }
                />
                <Route
                  path="clubs/:clubId/anti-cheat"
                  element={
                    <AuthGuard>
                      <ClubMemberGuard>
                        <PageErrorBoundary pageName="Anti-Cheat">
                          <AntiCheatPage />
                        </PageErrorBoundary>
                      </ClubMemberGuard>
                    </AuthGuard>
                  }
                />
                <Route
                  path="clubs/:clubId/lightning"
                  element={
                    <AuthGuard>
                      <ClubMemberGuard>
                        <PageErrorBoundary pageName="Lightning Operations">
                          <ClubLightningOperationsPage />
                        </PageErrorBoundary>
                      </ClubMemberGuard>
                    </AuthGuard>
                  }
                />
                <Route
                  path="xmtt"
                  element={
                    <AuthGuard>
                      <PageErrorBoundary pageName="XMTT">
                        <XMTTPage />
                      </PageErrorBoundary>
                    </AuthGuard>
                  }
                />
                <Route
                  path="union-dashboard"
                  /* THE SAME PAGE, WITHOUT ITS UNION (Phase 7).
                     UnionDashboardPage serves at /unions/:unionId/operations and
                     is reachable there. This was the unparameterised twin: it
                     guessed a union for itself and nothing linked to it. Its
                     3,130 lines were never invisible - only this door was. */
                  element={<Navigate to="/unions" replace />}
                />
                <Route
                  path="marketplace"
                  element={
                    <PageErrorBoundary pageName="Marketplace">
                      {/* THE SAME PAGES AS THE WORLD HUB MARKETPLACE (Dan,
                          2026-09-21). On the web this opens the matching
                          /hub/diamond-store, /hub/vip-membership or
                          /hub/club-shop page, which a signed-out visitor may
                          read as well - so the guard belongs on the in-app
                          storefront, which is rendered in the native app and
                          for the two addresses only it can finish (a card
                          checkout return, and a top-up carrying ?next=). */}
                      <MarketplaceRoute
                        storefront={
                          <AuthGuard>
                            <MarketplacePage />
                          </AuthGuard>
                        }
                      />
                    </PageErrorBoundary>
                  }
                />
                <Route
                  path="unions/:unionId/games"
                  element={
                    <AuthGuard>
                      <PageErrorBoundary pageName="Union Games">
                        <UnionGamesPage />
                      </PageErrorBoundary>
                    </AuthGuard>
                  }
                />
                <Route
                  path="union-games"
                  /* THE SAME PAGE, WITHOUT ITS UNION (Phase 7).
                     UnionGamesPage serves at /unions/:unionId/games and is
                     reachable there. Same unparameterised twin as
                     union-dashboard above. */
                  element={<Navigate to="/unions" replace />}
                />

                {/* DevTools (admin diagnostics) */}
                <Route
                  path="dev/bus"
                  element={
                    <AuthGuard>
                      <PageErrorBoundary pageName="Bus DevTools">
                        <BusDevToolsPage />
                      </PageErrorBoundary>
                    </AuthGuard>
                  }
                />
                <Route
                  path="dev/club-ui"
                  element={
                    <AuthGuard>
                      {clubButtonsPreviewEnabled ? (
                        <PageErrorBoundary pageName="Club Wallet Preview">
                          <ClubWalletPreviewPage />
                        </PageErrorBoundary>
                      ) : (
                        <PageErrorBoundary pageName="ClubButtons UI Laboratory">
                          <ClubButtonsShowcasePage />
                        </PageErrorBoundary>
                      )}
                    </AuthGuard>
                  }
                />
                <Route
                  path="dev/game-cards"
                  /* Both branches of the old VITE_CLUB_BUTTONS_PREVIEW ternary
                     rendered this same page; the only difference was that the
                     preview branch DROPPED AuthGuard. An env flag must never
                     remove authentication. 2026-09-10. */
                  element={
                    <AuthGuard>
                      <PageErrorBoundary pageName="Arena Game Card Laboratory">
                        <ArenaGameCardsShowcasePage />
                      </PageErrorBoundary>
                    </AuthGuard>
                  }
                />

                {/* Health Check — public, no AuthGuard (for uptime monitors) */}
                <Route
                  path="health"
                  element={
                    <PageErrorBoundary pageName="HealthCheck">
                      <HealthCheckPage />
                    </PageErrorBoundary>
                  }
                />

                {/* Legal Pages — public (no AuthGuard) so users can read terms before signup */}
                <Route
                  path="legal"
                  element={
                    <PageErrorBoundary pageName="Legal Center">
                      <LegalWorkspacePage />
                    </PageErrorBoundary>
                  }
                />
                <Route
                  path="legal/tos"
                  element={
                    <PageErrorBoundary pageName="TermsOfService">
                      <TermsOfServicePage />
                    </PageErrorBoundary>
                  }
                />
                <Route
                  path="legal/promotions"
                  element={
                    <PageErrorBoundary pageName="ClubPromotionRules">
                      <ClubPromotionRulesPage />
                    </PageErrorBoundary>
                  }
                />
                <Route
                  path="legal/fair-gaming"
                  element={
                    <PageErrorBoundary pageName="FairGaming">
                      <FairGamingPage />
                    </PageErrorBoundary>
                  }
                />
                <Route
                  path="legal/privacy"
                  element={
                    <PageErrorBoundary pageName="PrivacyPolicy">
                      <PrivacyPolicyPage />
                    </PageErrorBoundary>
                  }
                />

                {/* Engine Dashboard */}
                <Route
                  path="house-ads"
                  element={
                    <AuthGuard>
                      <PageErrorBoundary pageName="House Ads">
                        <HouseAdsPage />
                      </PageErrorBoundary>
                    </AuthGuard>
                  }
                />
                <Route
                  path="commerce-desk"
                  element={
                    <AuthGuard>
                      <PlatformStaffGuard>
                        <PageErrorBoundary pageName="Commerce Desk">
                          <CommerceDeskPage />
                        </PageErrorBoundary>
                      </PlatformStaffGuard>
                    </AuthGuard>
                  }
                />
                <Route
                  path="rabbit-hunt-desk"
                  element={
                    <AuthGuard>
                      <PlatformStaffGuard>
                        <PageErrorBoundary pageName="Rabbit Hunt Desk">
                          <RabbitHuntDeskPage />
                        </PageErrorBoundary>
                      </PlatformStaffGuard>
                    </AuthGuard>
                  }
                />
                <Route
                  path="hud-staff-desk"
                  element={
                    <AuthGuard>
                      <PlatformStaffGuard>
                        <PageErrorBoundary pageName="Smarter HUD Desk">
                          <HudStaffDeskPage />
                        </PageErrorBoundary>
                      </PlatformStaffGuard>
                    </AuthGuard>
                  }
                />
                <Route
                  path="smarter-hud"
                  element={
                    <AuthGuard>
                      <PageErrorBoundary pageName="What Is The Smarter HUD">
                        <SmarterHudHelpPage />
                      </PageErrorBoundary>
                    </AuthGuard>
                  }
                />
                <Route
                  path="diamond-staff-desk"
                  element={
                    <AuthGuard>
                      <PlatformStaffGuard>
                        <PageErrorBoundary pageName="Diamond Staff Desk">
                          <DiamondStaffDeskPage />
                        </PageErrorBoundary>
                      </PlatformStaffGuard>
                    </AuthGuard>
                  }
                />
                <Route
                  path="engine"
                  element={
                    <AuthGuard>
                      <PlatformStaffGuard>
                        <PageErrorBoundary pageName="Engine Dashboard">
                          <EngineDashboard />
                        </PageErrorBoundary>
                      </PlatformStaffGuard>
                    </AuthGuard>
                  }
                />
                <Route
                  path="analytics"
                  element={
                    <AuthGuard>
                      <PlatformStaffGuard>
                        <PageErrorBoundary pageName="Analytics Dashboard">
                          <AnalyticsDashboard />
                        </PageErrorBoundary>
                      </PlatformStaffGuard>
                    </AuthGuard>
                  }
                />

                {/* 404 catch-all */}
                <Route path="*" element={<NotFoundPage />} />
              </Route>
            </Routes>
          </Suspense>
          {/* Route OR in-tab lobby: the "+" lobby lives on /table/<id>, and the
              footer is owed to the lobby, not to the URL (inTabLobbySurface).
              ONE BOTTOM EDGE, ONE BAR: under the arena the chip rules already
              answer false, but /hand-history and /stats are ESTATE pages the
              chip footer has always been owed, and the Diamond bar follows the
              player onto them while they are scoped to the arena. There the
              two rules are both true and this guard is what decides it, so the
              exclusivity is stated here rather than assumed. */}
          {!diamondFooterVisible &&
            shouldShowClubFooterForVisitor(
              location.pathname,
              inTabLobbyActive,
              inTabLobbyClubId,
              footerVisitorSignedIn
            ) && (
              <ClubFooterMount
                clubId={inTabLobbyActive ? (inTabLobbyClubId ?? undefined) : undefined}
              />
            )}
          {/* A DIAMOND PLAYER CAN FIND THEIR WAY (2026-09-19). The chip footer
              stays off the Diamond Arena by the rules above; this is the bar
              that stands in its place there, and on the two estate pages its
              own doors open while they carry the arena's scope. */}
          {diamondFooterVisible && (
            <Suspense fallback={null}>
              <DiamondBottomNav />
            </Suspense>
          )}
          {/* Persistent multi-table layer — mounted BESIDE <Routes>, it never
              unmounts on navigation: engine sockets for seated tables survive
              every route. Off /table/* it collapses to display:none and
              surfaces the global resume/action dock instead. */}
          <PersistentTableLayer />
        </TOSGuard>
      </ToastProvider>
    </ErrorBoundary>
  );
}

export default function App() {
  const location = useLocation();

  if (location.pathname === '/dev/footer') {
    return <ClubFooterProbe />;
  }

  /* #SMARTERDESIGN EVERYWHERE (Dan 2026-11-27): "THE SAME #SMARTERDESIGN
     UPGRADE TO EVERY SINGLE PAGE, SUBPAGE, BUTTON AND EVERYTHING ELSE". One
     provider at the root dresses every SpadeConsole in the app - lobby, club
     home, profile, achievements, cashier, tournaments, settings, and the
     root-mounted modals (welcome, terms, push prompt) - in the arena
     workspace language. The table layer already provided it
     (MultiTableSurface). The skin is its own few-line module
     (consoleSkin.ts), recorded in scripts/ci/entry-chunk.d. */
  return (
    <ConsoleSkinProvider value="smarterdesign">
      <ClubBrandRedirect />
      <FullApp />
    </ConsoleSkinProvider>
  );
}
