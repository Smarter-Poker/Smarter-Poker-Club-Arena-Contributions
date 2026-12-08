# Daily Member Rewards Release

World Hub Passport, Club Arena Check-In, And Daily Missions Share One Authenticated RPC And One Chicago Reward-Date Journal. The Release Covers All Eligible Human Accounts. A Club Arena Claim Additionally Requires An Active, Undeparted Club Membership. Guests, Horses, Fixture Accounts, And Certification Accounts Continue Through Their Existing Routes. Each Member May Receive Four Program Diamonds Per Date, Twelve Per Rolling Seven Dates, And Forty-Eight Per Rolling Thirty Dates.

## Publication And Cutover

1. Install The Journal Migration Through The Normal Database Release Lane. Its Initial Mode Is **Staged**. It Creates No Member Records Or Wallet Credits.
2. Publish Both Production Clients And Verify Their Authenticated Routes Understand The Same Response. The Read-Only Status And Wallet Routes Cannot Grant A Reward.
3. Schedule The First Whole Chicago Reward Date After The Clients Are Ready. The Database Clock Determines The Boundary And Handles Daylight Saving Time. This Preserves The Last Complete Legacy Reward Date For Members Who Used The Earlier Client. The Following One-Time Update Is Safe To Repeat.

```sql
update smarter_private.daily_v1_rollout
   set mode = 'active',
       starts_on = (now() at time zone 'America/Chicago')::date + 1
 where singleton and mode = 'staged';
select * from smarter_private.daily_v1_release_status;
```

An Active Release With A Future Start Date Still Routes To The Legacy Program Until Local Midnight. After The Boundary, Every Eligible Account Uses The New Rules. The Server Derives Past Hub Visits From Positive Login Receipts, Arena Progress From Previously Claimed Days, And Mission Progress From Dates With Two Distinct Completed Daily Assignments. A Member's First Deliberate Operation Records Those Baselines And Restores Qualifying Stamps And Noncurrency Milestones. Past Diamonds, Timed Benefits, And Spin Tickets Retain Their Original Receipts And Redemption Owners.

## Runtime Verification

Use The Aggregate Release Status Above To Verify Installation, The Scheduled Reward Date, And Whether The Cutover Is Effective. The Wallet And Profile Readbacks Are Scoped To Their Existing Account And Privacy Rules. Run The Transaction Tests In An Empty Local PostgreSQL Cluster. They Exercise Two Independent Client Connections, Retry Replay, Past Progress, Club Eligibility, Purchased Feature Inventory, Cosmetic Activation, Mission Evidence, Wallet Freeze, The Three Program Limits, And Retained Spin Tickets.

```sh
node scripts/ci/test-member-daily-rewards-postgres.mjs
```

## Pause And Resume

An Operational Pause Stops New Grants. The Same Journal Keeps Serving Ownership And Receipts. Previously Issued Benefits Remain Bound To Their Member. Use The Same Start Date To Resume. Old Issuers Stay Closed For Dates After Cutover.

```sql
update smarter_private.daily_v1_rollout set mode = 'paused' where singleton and mode = 'active';
select * from smarter_private.daily_v1_release_status;
-- Resume Using The Original Start Date.
update smarter_private.daily_v1_rollout set mode = 'active' where singleton and mode = 'paused';
```

## Recovering a verified Daily Missions payment

A member who completes two board objectives keeps both accepted answers and the dated seal if the issuer refuses its database write with SQLSTATE 42501 or 55P03. The receipt records `issuer_unavailable`. A same-day Missions claim or sync retries the ordinary issuer with the same wallet reference. History continues to show the receipt after the Chicago date closes.

For a verified case dated today or earlier, verify the signed-in gateway subject, the matching issuer-stage database event, the original date and persisted board proof. For an older rolled-back answer, establish that the wallet was reached after the second board-owned answer passed. Check the original allowance, mission caps, native wallet reference and any prior manual correction. Keep account identifiers and source logs in the private incident record. Calculate the SHA-256 of those exact reviewed bytes.

The database operator registers one row per verified account/date in `smarter_private.daily_v1_recovery_cases`. Supply `user_id`, `reward_date`, `first_request_at`, `first_failure_at`, `failed_attempts` and `evidence_sha256`. The returned `case_id` accompanies that case in the private Staff Desk handoff. Registration records evidence only. A retry reads the original case and checks every source field for equality. A different evidence digest or timestamp requires review.

In the Diamond Staff Desk, submit a positive four-diamond player correction using the reason `Daily Missions recovery YYYY-MM-DD case <case_uuid>`. A verified mission correction draws four diamonds from the funded KingFish reserve. The existing live staff, independent approval, mint and freeze checks apply. During settlement, the dated journal, inventory, case link, wallet legs and immutable staff receipt commit together. A replay of the same adjustment returns its receipt. A second adjustment for the same case is refused. A member can still answer today's board after a correction. The shared lock and funded dated receipt keep the ordinary issuer and Staff Desk from crediting the same date twice. A fully paid native reward, a nontechnical policy refusal, a lost race or an affected rolling cap also prevents settlement.

The earned date remains the original Chicago date. Existing journal entries retain their award numbers and items. A previously missing date receives the next unissued cumulative reward number and any milestone due at that number. Settle multiple missing dates for the same member oldest first. If a member has already answered part of today's board, finish that board or let the Chicago date change before adding a missing date. No answer is reconstructed. Verify the member's archived receipt has four diamonds and funding reason `staff_correction`, the earned items appear on the correct date, and the private case links to the original adjustment.


At proposal and approval, the Staff Desk verifies the private case ID against the wallet, earned Chicago date and original board evidence. The underlying adjustment functions require a live signed-in staff identity that matches the recorded proposer or approver. The name on the record comes from that person's profile. A retry returns the active adjustment ID and its status. If older requests already exist, staff can approve and settle the oldest eligible active request, with its ID breaking a creation-time tie. A rejected request stays in the audit history and a new proposal can then proceed. A member completing the same reward can briefly hold the wallet's reward lock. Retry the original request after that operation finishes.

A completed payment requires a matching wallet credit or linked Staff Desk receipt and the funded mission journal. Conflicting records or a prior issuer policy decision require reconciliation. Proposal and approval record staff decisions only. Settlement rechecks funding, current limits, independent approval and the private case before posting.

### KingFish correction reserve

The Diamond Staff Desk shows the authorized amount, the deposit actually settled, total paid and the remaining diamonds. To request funding, a live staff member proposes the single authorized debit of 2,000,000 diamonds from KingFish (player 1). Another manager must approve it. The native settlement debits transferable diamonds in the player's wallet and credits the same amount into restricted House custody. A proposal or approval leaves the wallet, reserve and spendable House balance unchanged. The prior request and its status remain visible until settlement or rejection.

The reviewed single-mint cap is 1,000,000 diamonds. With that policy in effect, the native funding operation refuses the full 2,000,000 and leaves the approved request unpaid. Refundable purchase collateral, the rolling issuance ceiling and a freeze can independently prevent settlement. The reserve starts empty. A verified mission correction requires four deposited diamonds even if another source backs other Staff Desk adjustments. Each successful correction links its receipt to the reserve's original funding adjustment. The Diamond register records offsetting player and House legs for the deposit and each correction.
