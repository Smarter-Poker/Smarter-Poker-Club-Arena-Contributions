# 2026-12-01 — Operator Pages Refresh, Error Resilience & E2E Soak Hardening

## Why

- `AgentDashboardPage` double-loaded all 8 queries on mount (`loadDashboard` depended on `clubId`), ignored Supabase `{ error }` on 5 core queries (silently wiping state and poisoning SWR cache), and fell back to `role = 'agent'` when membership was absent.
- `AgentManagementPage` and `SuperAgentDashboard` filtered or emitted bus events using raw route `clubId`, breaking slug-to-UUID matching and letting other clubs' events refresh Agent Management.
- `ClubDashboard` blanked verified `dashStats`/`topPlayers` on silent background RPC failures and rendered "No Members Yet" when `ca_club_members` errored.
- `ClubDataPage` / `useClubDataDayRollover` ticked the 1s clock and fired midnight day rollovers while hidden, and could double-fire pending event refreshes immediately after `refreshAll`.
- The 190-second idle soak E2E test in `tests/e2e/production-club-members.spec.ts` checked read counts without asserting zero HTTP failures, aborts, or runtime errors on both pages.

## Changes

- `src/pages/AgentDashboardPage.tsx`: store `clubId` in a ref to eliminate double mount, check `{ error }` on `membership`/`downline`/`profiles`/`v_agent_commissions`/`chip_transactions`, revoke cleanly on missing membership, and match both slug and resolved UUID in `forThisClub`.
- `src/pages/AgentManagementPage.tsx` & `src/pages/SuperAgentDashboard.tsx`: track `resolvedClubUuidRef`, filter bus events across slug/UUID for this club only, and emit `AGENT_UPDATED` with the resolved club UUID.
- `src/pages/club/ClubDashboard.tsx`: preserve verified `dashStats`/`topPlayers` on silent RPC errors; show explicit error + `Try Again` on `ca_club_members` failure.
- `src/hooks/useClubDataDayRollover.ts` & `src/pages/club/ClubDataPage.tsx`: pause hidden-tab midnight rollover and 1s telemetry ticks; enforce `REFRESH_MS` in `drainEventRefresh` and clear/floor trailing refreshes on `refreshAll`.
- `tests/e2e/production-club-members.spec.ts`: assert zero response failures, request failures, aborts, page errors, and critical console errors on both Roster and Player Record during the 190s idle soak.
- Added `tests/unit/operatorPagesAuditHardening.test.tsx`.
