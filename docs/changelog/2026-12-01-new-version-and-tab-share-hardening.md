# 2026-12-01 — NewVersionBanner & Cross-Tab Live Seats / Presence Hardening

## Why

- Live HTML on `smarter.poker/hub/club-arena` and `ca-static.smarter.poker` serves `Cache-Control: public, max-age=0, s-maxage=60, stale-while-revalidate=60` alongside `public/sw-bus.js` shell caching. Plain `window.location.reload()` in `NewVersionBanner` could land back on the stale shell and burn the one-shot reload guard.
- Auto-reload could interrupt lazy-loaded `/table/` routes before `MultiTablePage` mounted, financial/creation routes, or in-progress operator edits/transfers/exports/cashier modals; failed offline checks also burned the 10-minute cooldown, and dismissed banners could still auto-reload on tab return.
- Cross-tab sharing in `clubLiveSeats.ts` and `profilePresence.ts` stored incoming `BroadcastChannel` answers before verifying freshness and viewer scope, did not honor the tab's own fresh read on rapid `< 60s` tab returns, and issued initial RPCs even while mounted hidden.

## Changes

- `src/components/common/NewVersionBanner.tsx`: switched reloads to cache-busting `hardReload()`, added route guards for `/table/` and financial/creation paths, moved cooldown timestamping after a verified SHA response, added unmount/dismissal guards, and auto-reloaded already-known newer builds on long return even if the wake check fails.
- Wired `holdUnsavedWork()` into `MemberManagementPage` (`NotesEditor` + `RoleSection`), `MemberCreditEditor`, `MemberRakebackEditor`, `ChipTransferModal`, `WalletCashierModal`, `CreateTournamentModal`, and `ClubRosterExportPage` (while exporting).
- `src/lib/clubLiveSeats.ts` & `src/lib/profilePresence.ts`: validate `sharedAnswerIsFresh` and viewer key before caching into `heard`, prune expired entries, honor own tab's fresh answer on rapid `< 60s` returns, and defer hidden initial mounts until visible.
- Updated `tests/a-newer-build-reaches-an-open-tab-without-losing-play.law.test.tsx` and `tests/one-tab-reads-live-seats-and-presence.law.test.ts`.
