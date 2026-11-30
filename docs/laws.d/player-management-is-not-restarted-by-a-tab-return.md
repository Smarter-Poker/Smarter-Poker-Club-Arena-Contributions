# tests/player-management-is-not-restarted-by-a-tab-return.law.test.tsx

Dan, 2026-11-29: the Player Management page "KEEPS RESETTING" and glitches over and over. A tab return, network return or account-channel rejoin (in this tab or relayed from any other open Smarter.Poker tab) is a recheck, marked `recheck: true` on GAME_MANAGEMENT_ACCESS_CHANGED; it clears caches and re-verifies access but never restarts a mounted private page (ClubPrivateDataBoundary, AgentDashboardPage). Only a real access change from the database restarts one.
