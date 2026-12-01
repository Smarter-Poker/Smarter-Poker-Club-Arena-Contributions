# The roster's refresh floor and search are their own units (2026-12-01)

**Why:** `ClubMembersPage` is about 2,250 lines with its refresh timing, wallet updates and query handling woven together. The six roster defects of 2026-12-01 lived in that weave, two of them in the 180-second floor timer and two in the search's settling state, where they could only be tested through the whole page.

**Change (no behaviour change):**

- `src/lib/rosterRefreshFloor.ts`: the floor as a small controller (`request`, `readStarted`, `cancel`). It decides only WHEN an automatic re-read runs (coalesced, floored since the last read started, re-checked when due, dropped while hidden); the page decides WHAT runs (`refreshDueRef`). Tested directly in `tests/unit/rosterRefreshFloor.test.ts`.
- `src/hooks/useCommittedRosterSearch.ts`: the typed, committed and server forms of the search and the settling flag. Tested directly in `tests/unit/useCommittedRosterSearch.test.ts`.
- The page's remaining hook-dependency warnings cleared: the wallet updates are read through a ref (the hook returns a new object each render, so a dependency would rebuild the loader every render), the current workspace is memoised, and the stable floor, settling ref and scroll container are named.

**Kept honest by:** the source pins in `playerManagementRefreshesAtMostEvery180Seconds`, `clubMembersOnlineQuery` and `clubRosterResilience` now follow the code into the new units; 894 tests across 57 files pass unchanged.
