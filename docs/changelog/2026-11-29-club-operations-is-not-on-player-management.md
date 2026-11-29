# Club Operations is not on Player Management

Dan, 2026-11-29, with a screenshot of the KINGS CLUB Player Management page: "CLUB OPERATIONS, IS NOT SUPPOSED TO APPEAR ON TOP OF THE PLAYER MANAGEMENT PAGE, ITS SUPPOSED TO BE INSIDE THE HAMBURGER MENU. REMOVE THE LINK AT THE TOP AND PLACE IT THERE."

**Cause.** AppLayout mounts the Club Operations strip (`ClubOperationsRail`, aria-label "Club Operations Sections") on every operator route, and `/clubs/:club/members` is an operator route. On 2026-10-12 Player Management opened in a Simple mode that kept the strip off (it belonged to Advanced, as it still does on the Cashier and Club Data). The #SmarterDesign rebuild of Player Management dropped that mode, and nothing kept the strip off, so it returned on top of the page.

**Fix.**

- `ClubOperationsRail` treats Player Management (`/clubs/:club/members` and the player records under it) as outside the strip, before it asks for any access, so the strip never renders there and no read is made for it. Every other Club Operations page keeps its strip.
- The hamburger menu's Club Operations group now opens with a **Club Operations** link (it read "Operations Center", further down) to `/clubs/:club/operations`, for every club staff role.

**Pinned by** `tests/club-operations-is-not-on-player-management.law.test.ts` (route rule and hamburger door), new cases in `tests/components/club-operations-surfaces.test.tsx` (the strip renders nothing on Player Management even for staff, and makes no read), and the maintained live route check, which now requires the strip to be absent on Players and finds the hamburger door by its new name.
