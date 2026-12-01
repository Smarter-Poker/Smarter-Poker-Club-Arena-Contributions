# Small clubs load the whole roster at once (2026-12-01)

**Seen:** KINGS CLUB (175 players) opened at "80 Loaded Of 175"; the rest arrived only as the operator scrolled, two more page reads and two more win/loss reads.

**Why:** the roster asked `ca_club_members_page` for 80 rows, while the server returns up to 200 (`least(p_limit, 200)`).

**Change:** the first read, and a refresh's re-read of its loaded window, ask for the server's whole page (200). A club of up to 200 players arrives in one read; Load More still adds 80 at a time beyond that. Win/loss figures are already batched 100 ids per call, and 200 rows fit the instant-paint cache.

**Pinned by:** `tests/unit/playerManagementBackgroundRefreshHardening.test.tsx` L17 (fails on the 80-row first read).
