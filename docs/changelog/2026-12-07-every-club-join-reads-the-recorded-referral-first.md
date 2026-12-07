# Every club join reads the recorded referral first

Dan, 2026-12-07 12:00 Chicago: John745 signed up through rubdznuts and Art7274 through burls, and both sat under KingFish.

## Why it broke

A member's upline came only from a referral code passed as an argument to the join. A join without one wrote the club owner. The invite itself (`club_invite_attributions`, `referrals`, `profiles.referred_by`) was recorded correctly every time and never read.

World Hub #3612 (2026-12-03) joins every signup to KINGS CLUB for the welcome chips with `fn_join_club_atomic` and no code (`src/lib/growth/growthServer.mjs`), under a second after the account is created. Before the player reaches the invite page they are already a member under the owner. From December 4 to the fix almost no invite was redeemed by its join. The players KingFish invited looked right only because the fallback is KingFish.

The same gap placed `cooler` (twin2983's invite) under the owner on 2026-11-18, joining without the link.

The November repair (PR #10139) corrected seven earlier players by hand and proposed a source fix. The hand corrections landed. The source fix never merged, so the cause stayed live. This change replaces that PR.

## What changed

Migration `20261207180824`. The records decide, whoever the caller is and whichever of the claim and the join lands first. See its header for the six edits and for what deliberately did not change.

## Damage

John745 goes to rubdznuts and cooler to twin2983, through `fn_redeem_club_invite_code`. Dan had already moved Art7274 and cathlene333. raidernation11, Stacktheif1 and iTzLiNg0 were KingFish's own invites that he assigned to elzevach himself, and stay there. Settled rake and commission are not rewritten.

## Why it cannot come back

- The upline is resolved inside the database doors, not by each caller.
- `tests/a-join-reads-the-recorded-referral-first.law.test.ts` refuses a later migration that creates a member without asking.
- `scripts/ci/test-recorded-referral-placement.py` reproduces the defect on the production bodies, installs the real migration, then proves every door and both race orders.
