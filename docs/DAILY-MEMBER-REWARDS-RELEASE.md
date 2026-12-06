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
