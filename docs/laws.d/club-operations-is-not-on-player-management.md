# tests/club-operations-is-not-on-player-management.law.test.ts

Dan, 2026-11-29: "CLUB OPERATIONS, IS NOT SUPPOSED TO APPEAR ON TOP OF THE PLAYER MANAGEMENT PAGE, ITS SUPPOSED TO BE INSIDE THE HAMBURGER MENU." The Club Operations strip never renders on Player Management (`/clubs/:club/members` and the player records under it), and every club staff member's hamburger menu carries a "Club Operations" link to `/clubs/:club/operations` in its Club Operations group.
