# 2026-11-28 - Friends Sub-Panels Opt-In #SmarterDesign (Batch P5b)

## Summary

- Added opt-in `arena?: boolean` props and `.arena-workspace`-scoped `#SmarterDesign` stylesheets to `FriendActivityFeed`, `FriendSuggestions`, and `FriendChallengesPanel`, passed only by `FriendsPage`.
- Upgraded the Activity and Challenges tabs inside `FriendsPage` from legacy flat 1px bordered boxes and uppercase controls to `arena-case`, `arena-section-title`, `arena-ledger-row`, `arena-switch` / `arena-ops-primary` chrome keys, dark `#040d17` wells, Title Case labels, and 44px touch targets with zero `:hover` rules.
- Preserved default rendering untouched for any non-arena caller and kept `FriendChallengeModal` on `#ClubArenaConsole`.
- Updated render-harness fixtures in `.claude/skills/smarter-design/harness/fixtures.ts` so `/friends?tab=activity` and `/friends?tab=challenges` render populated activity, suggestions, and challenge rows for before/after visual verification.

## Verification

- Pin tests: `tests/components/friendsSubpanelsArePinned.test.tsx` (9 snapshots recorded on unchanged `origin/main` `7504ec35d`), `tests/components/friendsPageIsPinned.test.tsx`.
- Scoping & contract tests: `tests/unit/friendsSubpanelsArenaDressIsScoped.test.ts`, `tests/unit/communityCommandCenter.test.ts`, `tests/unit/friendRequestAlertNavigation.test.tsx`, `tests/unit/classNamesResolve.test.ts`, `tests/no-hover-effects.law.test.ts`, `tests/footer-stays-on-the-footer.law.test.ts`, `tests/the-smarterdesign-inventory-matches-the-code.law.test.ts`, `tests/the-smarterdesign-history-is-one-file-per-batch.law.test.ts`, `tests/law-registry.law.test.ts`.
- Static checks: `check-ui-text`, `check-title-case`, `check-nav-title-case`, `check-painted-text-case`, `check-route-targets`, `tsc --noEmit -p tsconfig.app.json`, `eslint` (0 errors, 0 new warnings), `prettier --check`.
- Visual verification: before/after renders of `/friends?tab=activity` and `/friends?tab=challenges` at 393px and 1280px.
