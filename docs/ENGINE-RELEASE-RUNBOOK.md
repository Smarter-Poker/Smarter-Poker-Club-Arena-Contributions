2026-11-21: owner window `2026-11-21-owner-no-notice-engine-1906z` (19:06 to 22:06 UTC November 21; 1:06 PM to 4:06 PM Chicago) is the consolidated engine cutover of the owner's three-hour cadence booked by the Dedicated Engine Cutover chat after 1135z was abandoned; it carries the three-hourly scheduled cutover (#11609) and every lane's merged engine work, serving `bb21dc82673` (sealed under 0300z), no advance notice.

2026-11-21: owner window `2026-11-21-owner-no-notice-engine-1135z` (11:35 to 17:35 UTC November 21; 5:35 AM to 11:35 AM Chicago) is the next engine cutover of the owner's three-hour cadence, serving `bb21dc82673` (sealed under 0300z), no advance notice.

2026-11-21: **a dedicated engine cutover every three hours** (owner order 02:22 Chicago, session `session_01Gw7aDsC1z7GdpSYmDAM2kv`, "I WANT A ENGINE CUT OVER EVERY 3 HOURS"). The scheduled route now runs at 01, 04, 07, 10, 13, 16, 19 and 22 America/Chicago through `.github/workflows/stage-engine-release.yml` (one preparation per cycle at cycle minus 30 minutes), the single receiver `.github/workflows/auto-deploy-hetzner.yml` and `server/scripts/engine-release-transaction.sh`, selected by `server/src/maintenance/maintenanceSchedulePolicy.json`. Wherever this runbook says 03:30 or 04:00 for the routine route, read the cycle's preparation and start; window migrations and the nightly schema freeze stay at 04:00, and `.github/scripts/dispatch-merged-migrations.sh` + `scripts/ci/merged-migration-dispatch.mjs` automatically defer ordinary merged migrations inside `[cycle - 90m, cycle + 10m)` until `cycle + 10m` Chicago while the serving engine reports `three-hourly` on `/health`. Contract and lane rules: `docs/ENGINE-CUTOVER-EVERY-THREE-HOURS.md`; changelog `docs/changelog/2026-11-21-a-dedicated-engine-cutover-every-three-hours.md`; laws `tests/the-engine-cuts-over-every-three-hours.law.test.ts` and `tests/an-ordinary-migration-waits-for-the-three-hourly-engine-cutover.law.test.ts`.

2026-11-21: owner window `2026-11-21-owner-no-notice-engine-0825z` (08:25 to 09:20 UTC November 21; 2:25 AM to 3:20 AM Chicago) is the next engine cutover of the owner's three-hour cadence, serving `bb21dc82673` (sealed under 0300z), no advance notice.

2026-11-21: owner window `2026-11-21-owner-no-notice-engine-0300z` (03:00 to 09:00 UTC November 21; 9:00 PM November 20 to 3:00 AM November 21 Chicago) is the next engine cutover of the owner's three-hour cadence, serving `e2140d2d1581` (sealed under 2330z), no advance notice.

2026-11-20: owner window `2026-11-20-owner-no-notice-engine-2330z` (23:30 UTC November 20 to 05:30 UTC November 21; 5:30 PM to 11:30 PM Chicago) is the next engine cutover of the owner's three-hour cadence (15:16 Chicago, "CUT OVERS EVER 3 HOURS ... UNTIL FURTHER NOTICE"), serving `95dae3848e51` after the 2130z seal, no advance notice.

**2026-11-20 owner engine window 2026-11-20-owner-no-notice-engine-2130z.** Window 1730z was consumed at 19:08 UTC: receiver run 44797999314 sealed 26c2e74930dd and every table resumed. On the owner's 09:48 Chicago order "AUTHORIZED: TAKE OVER THE ENGINE RELEASE NOW" and his rule that nothing ready waits for 4 AM, this books one more no-notice activation of protected main 023f78891f1e (the river current-nuts call floor #11522 and the rake options #11523 to #11526): admission 21:30 UTC November 20 through fixed 03:30 UTC November 21, serving 26c2e74930dd. No player notice; the engine finishes and settles every hand before freezing.

**2026-11-20 owner engine window 2026-11-20-owner-no-notice-engine-1730z.** Window 0430z was consumed at 08:10 UTC: receiver run 44699308820 sealed 5ed440ab8351 and every table resumed, and the daily 04:00 Chicago route did not replace it. On the owner's order to finish the cutover work, this books one more no-notice activation of protected main 728ef175fbaf: admission 17:30 UTC through fixed 23:20 UTC November 20, serving 5ed440ab8351. No player notice; the engine finishes and settles every hand before freezing.

**2026-11-20 owner engine window 2026-11-20-owner-no-notice-engine-0430z.** Window 2030z was consumed at 21:14 UTC: receiver run 44615109401 sealed aec0d93b40cd and every table resumed. On the owner's 15:27 Chicago order to start the next cutover now, this books one more no-notice activation of protected main f8779d959d12: admission 04:30 UTC through fixed 09:20 UTC November 20, serving aec0d93b40cd. No player notice; the engine finishes and settles every hand before freezing.

**2026-11-19 owner engine window 2026-11-19-owner-no-notice-engine-2030z.** Window 1510z was consumed at 17:33 UTC: receiver run 44577448928 sealed dfaa9717f826 and every table resumed. On the owner's 11:50 Chicago order to cut over again as soon as possible so that everything merged after that seal is activated and tested, this books one more no-notice activation of protected main dee22dec9ecd: admission 20:30 UTC November 19 through fixed 02:00 UTC November 20, serving dfaa9717f826. No player notice; the engine finishes and settles every hand before freezing.

**2026-11-19 owner engine window 2026-11-19-owner-no-notice-engine-1510z.** Window 1030z was consumed at 14:11 UTC: certified 7add8b42c83b swapped in but the long drain had used the proof and rollback reserve, so sealed f3e99378ccbb was restored. Per the owner's emergency order this books one more no-notice activation of protected main 7add8b42c83b: admission 15:10 UTC through fixed 21:00 UTC November 19, serving f3e99378ccbb. No player notice; the engine finishes and settles every hand before freezing.

**2026-11-19 owner engine window 2026-11-19-owner-no-notice-engine-1030z.** The November 19 04:00 Chicago daily preparation kept serving f3e99378ccbb (no candidate's Backup copy matched production, and later candidates carried migrations held by the nightly schema freeze). Per the owner's standing orders this books one no-notice off-cycle activation of everything on protected main up to 5552ddaa3c13: admission 10:30 UTC through fixed 16:20 UTC November 19, serving f3e99378ccbb. No player notice; the engine finishes and settles every hand before freezing.

**Owner engine window 2026-11-18-owner-no-notice-engine-1630z (booked November 18, 2026):** one single-use engine activation of serving fc86566676b4, containing at minimum e315035b867, admission 16:30 UTC November 18 through fixed 22:20 UTC November 18 (10:30-16:20 Chicago), with no advance player notice under the owner's standing order of November 17, 2026 20:23 Chicago. It ships every change merged after fc86566676b4.

**Owner engine window 2026-11-18-owner-no-notice-engine-1030z (booked November 18, 2026):** one single-use engine activation of serving 28372c9a17, containing at minimum ba6a2725372 (#11183), admission 10:30 UTC November 18 through fixed 16:20 UTC November 18 (04:30-10:20 Chicago), with no advance player notice under the owner's standing order of November 17, 2026 20:23 Chicago. It replaces 2026-11-18-owner-no-notice-engine-0705z, which was never dispatched to the engine.

**Owner engine window 2026-11-18-owner-no-notice-engine-0705z (booked November 18, 2026):** one single-use engine activation of serving 28372c9a17, containing at minimum ba6a2725372 (#11183), admission 07:05:30 UTC November 18 through fixed 09:20 UTC November 18 (01:05:30-03:20 Chicago), with no advance player notice under the owner's standing order of November 17, 2026 20:23 Chicago. It replaces 2026-11-17-owner-no-notice-engine-2330z, which was never dispatched.

**November 17 owner-ordered engine cutover without advance player notice:** at 11:05 Chicago November 17 the owner assigned Claude session `session_01BNteGaEWc6gWKEopygU5zs` as dedicated engine custodian and ordered: "For this release, execute the earliest qualified engine cutover without an advance player-warning announcement or notice countdown. Preserve safe hand completion, settlement, certification, admission, recovery and live verification." NEW single-use engine window `2026-11-17-owner-no-notice-engine-2330z`: no `playerNoticeAt` and no client notice (owner notice waiver, `scripts/ci/owner-notice-waiver.mjs`), admission 23:30 UTC November 17 through fixed 05:20 UTC November 18 (17:30 to 23:20 Chicago November 17), predecessor `28372c9a`, content minimum `ba6a272537260ff35f516a58fac20346d1f6423a` (#11183). Certification, admission, the engine's last-hand drain, freeze, seal, thaw and recovery are unchanged. No strategy option is switched by the release; horsePlayStyles, Pillar 2, R7/R8, leak maps and held-out datasets stay disabled. Booked with `scripts/release/book-owner-engine-window.py --no-advance-notice`.

**November17 final generation-only database correction:** Root interprets the owner's continuing complete-assignment order and explicit "Authorize protected off-cycle installation" in Codex chat01a1e4d3-758c-7a40-b396-d867efdffbfc as authority for this necessary one-file correction, not a claim the owner separately chose another attempt or timestamps. Original44086991125 is terminalFAILURE: six remaining files committed, leaving nine of ten prerequisites installed; ONLY generation200638 rolled back on its strict original obligation-helper stale pin. Preserve the partial commit history, consumed reserved booking, original f709 source hash,13:00 deadline and original unproven/installerFAILED/thawedTRUE receipt unchanged. Root verified full originalv3thaw23/23 at12:59:11.522 after fixed12:59:11.413 with unchanged engine; this does not convert installer failure into success. This NEW single-use GENERIC ONE-FILE database-only operation names ONLY200638 below. Correct its original obligation-helper pin atomically under the actual original financial authority, qualify the genuine stale-pin refusal and corrected native proof, and protected-merge the exact reviewed source before dispatch; the existing generic seal freezes that protected control's actual migration SHA. NEVER replay the other nine installed files. Declared NEW own primary notice13:55UTC, admission14:15 through FIXED15:00UTC November17 (08:15-09:00Chicago), after all old13:00 notices expire. Require successful client source publication of this exact row and independently verified OWN primary visibility for at least twenty minutes, using unchanged maintained notice_refusal. Old warning coverage does not qualify this later promise. Before dispatch verify original operation terminal, locks released, full originalv3thaw/platformfalse, complete actual resume waves, fresh healthy idle and SAME sealed engine SHA/image/instance, plus exact nine-installed history and qualified corrected remaining source. Preserve source/engine custody and locks, rolling-hour spacing,120-second last-hand lead, confirmed hand-boundary drain/durable freeze,285-second admission reserve,150-second installer opening/100-second commit reserve,1-second lock/5-second statement/8-second transaction budgets, one attempt for this one file, stop UNKNOWN and originalv3thaw acceptance. Late admission without the full seven-minute reserve fails closed. No engine replacement, active transaction kill, new tournament-start hold, manual SQL/financial replay, guard or budget waiver, watcher, automatic retry, renewal or extension. Root retains sole operation, activation and live-verification ownership.

**November17 reserved Promo Play Through database correction:** Root interprets the owner's continuing complete-assignment order and explicit "Authorize protected off-cycle installation" in Codex chat01a1e4d3-758c-7a40-b396-d867efdffbfc as authority for this necessary technical correction, not a claim the owner separately selected a new attempt or timestamps. NEW single-use database-only operation installs ONLY the seven still-uninstalled protected files below; installed151020/195541/153059 are never replayed. Prerequisite: ordinary20261117112838*terminal_settlement_reserves_existing_maintenance_admission*.sql protected-installed with exact fn_execute_tournament_terminal_request postimage9159271d76bf740fe60cd238f8629bba, original ACL/configuration readback, and the genuine queued-writer fairness proof qualified. Installed100849 remains immutable. Original44073215989 never certified freeze and requested no SQL; preserve its terminal FAILURE, unproven receipt, installerUNKNOWN and thawedfalse. Actual23/23 resumed early11:23:46.543 is not a qualified old thaw certificate. Before new dispatch verify the original operation terminal and locks released, fresh healthy idle unchanged engine, platformfalse and complete actual resume waves. NEW notice12:30UTC; admission12:50 through SAME FIXED13:00UTC November17. Existing drained11:00 notice remains primary until13:00 and continuously warns of ANY short break5:20-7:00Chicago, strictly covering this narrower6:50-SAME7:00 interval; after12:50 timing sentences are identical. This is an explicit root interpretation of continuous covered public warning, not new primary identity or an expiry extension: require this NEW exact notice row in successfully served client source for twenty minutes AND actual continuous covered primary visibility with unchanged maintained notice_refusal. Preserve all prior bookings, consumed IDs,13:00 deadline, source hashes, diagnostic profiles and receipts. Preserve unchanged sealed engine SHA/image/instance, source and engine custody/locks, rolling-hour spacing,120-second last-hand lead, confirmed hand-boundary drain and durable freeze,285-second admission reserve,150-second installer opening and100-second commit reserve,1-second lock/5-second statement/8-second transaction budgets, one attempt per file, stop UNKNOWN and originalv3thaw acceptance for this new operation. Late admission without full seven-minute budget fails closed. No engine replacement, active transaction kill, manual freeze or forced thaw, new tournament-start hold, financial replay, guard or budget waiver, watcher, automatic retry, renewal or extension. Existing45-second terminal/90-second persistence bounds are unchanged and do not guarantee universal progress. Root retains sole operation, activation and live-verification ownership.

**November17 drained Promo Play Through database correction:** Root interprets the continuing complete-assignment order and the owner's explicit "Authorize protected off-cycle installation" in Codex chat01a1e4d3-758c-7a40-b396-d867efdffbfc as authority for this necessary technical correction; this is not a claim the owner separately selected these timestamps or another attempt. Original44041909015 installed151020/195541/153059, which must never be replayed. The routine daily attempt refused all remaining seven and its original receipt and thaw must be verified before any new operation. This NEW single-use database-only operation installs exactly the seven qualified protected files below, ONLY AFTER ordinary migration20261117100849_terminal_settlement_takes_the_existing_maintenance_lane.sql is protected-installed, its exact function body/ACL/configuration are read back, and the pre-admitted terminal transaction drain proof passes. This is a root dispatch prerequisite, not a new API or waiver. Preserve all old consumed bookings, hashes, fixed09:00 expiry, refusals and receipts; the abandoned unpublished09:20 draft is not a published booking. This later promise requires its OWN primary public notice at11:00UTC and at least twenty minutes of independently verified primary visibility before admission11:20 through fixed13:00UTC November17. Later publication delays admission within the same expiry. Preserve unchanged sealed engine SHA/image/instance, source and engine custody/locks, rolling-hour spacing,120-second last-hand lead, confirmed hand-boundary drain and durable freeze,285-second admission reserve,150-second installer opening and100-second commit reserve,1-second lock/5-second statement/8-second transaction budgets, one attempt per file, stop UNKNOWN and originalv3thaw. No engine replacement, active transaction kill, new tournament-start hold, guard or budget waiver, financial replay, watcher, automatic retry, renewal or extension. Root retains sole operation, activation and live-verification ownership.

**November17 corrective Promo Play Through database window:** Original run44023469833 refused allten transactions, installedzero and verified originalv3thaw with unchanged engine28372c9a/instance1-40d2cc1a. Under the continuing owner instruction to finish and explicit "Authorize protected off-cycle installation" answer in chat01a1e4d3, root records this necessary corrective attempt as an interpretation of existing assignment authority, not separately chosen owner timestamps. NEW single-use `2026-11-17-promo-play-through-db-corrected` admits only the exact corrected ten qualified files from protected main, after the function-only watchdog guard is installed. New notice07:30UTC, admission07:50UTC through the SAME fixed09:00UTC November17 (01:50–03:00Chicago). Preserve the consumed original booking/control/hashes/receipt unchanged. The original continuously visible primary promise already says a break may start any time before03:00Chicago and strictly covers these narrower timings; after07:50 the timing sentence is identical. Require the NEW exact notice row to be carried by a successful public client publication for twenty minutes as well, using the unchanged maintained notice verifier. This coverage interpretation neither extends the advertised deadline nor removes the publication/notice lead. Preserve unchanged engine, actual custody, rolling-hour spacing,120-second last-hand lead, drain/freeze,285-second reserve,150-second opening/100-second commit reserve,1s/5s/8s transaction limits, one attempt per file, stop UNKNOWN and originalthaw. No old-ID replay, new-start hold, watcher, automatic retry, generic batch authority or engine replacement. Install/readback, exact terms publication, prospective activation and live verification remain required.

**November17 owner-authorized Promo Play Through database window:** In Codex chat `01a1e4d3-758c-7a40-b396-d867efdffbfc` the owner answered "Authorize protected off-cycle installation" to the exact ten-migration, terms-publication, activation and live-verification question without waiting04:00Chicago. Single-use `2026-11-17-promo-play-through-db` admits only its ten filename/SHA256-pinned existing qualified migrations through the existing Stage database-only route (`request_engine_release=false`, `request_database_break=true`). Declared notice05:00UTC November17; admission05:20UTC through fixed09:00UTC (23:20November16–03:00November17 Chicago), before routine03:30preparation. Actual twenty-minute primary notice, unchanged engine identity, original custody/locks, rolling-hour spacing,120-second last-hand lead, drain/freeze,285-second reserve,150-second opening/100-second commit reserves,1s lock/5s statement/8s transaction budgets, one attempt per file, stop UNKNOWN and originalv3thaw remain required. The exact ten-file exception does not admit generic batches or replay installed SQL. No engine replacement, financial replay, new-start hold, watcher, automatic retry or extension. After installation and readback, publish exact terms writer then reader before the separately guarded prospective activation; verify live and stop.

November 16 draft successor for the SAME ONE unused owner-authorized engine replacement: original exact order and latest urgency are recorded in 2026-11-16-owner-offcycle-engine-2320z. The root interprets continuous one-cutover authority; the owner did not separately choose these timestamps. Original Stage43943069301 kept serving and consumed no host claim; abandon its selection while preserving old1906z order, receipts and fixed23:00UTC expiry unchanged. New notice23:00UTC November16 after old priority expires; admission23:20UTC November16 through fixed02:00UTC November17 (17:20-20:00Chicago), predecessor3529e86663daa427b380a8ab9bd09347270c670e, content minimum692e5371b251831cee08e61a3b7ae419f2fb630e. Actual twenty-minute primary visibility, exact current-schema physical Backup/full1800-second soak/both-direction rehearsal, exact immutable qualification, drain/freeze/285-second reserve/seal/thaw/live gameplay/post-seal Backup remain required. Do not merge until prerequisite financial source and installed schema are ready for a fresh certificate; DRAFT ONLY. Finite release-control hold and installer pause start only at booking merge and end at SEALED, abandonment or expiry, with maintained reconciliation. Pillar 2, R7/R8, leak maps, held-out packs and default-off options stay disabled. No strategy activation, financial replay, new tournament-start hold, automatic extension or second actual cutover.

**November 16 owner-authorized missed-engine incident cutover:** in Codex chat `01a1e47c-2fdf-7502-aa3f-4909dda71603` the owner ordered verbatim "I AUTHORIZE ONE PROTECTED OFF-CYCLE ENGINE CUTOVER AS SOON AS IT IS SAFE AND QUALIFIED. DO NOT WAIT UNTIL 4 AM. FINISH THE DEPLOYMENT, VERIFY IT LIVE, AND CONFIRM THIS INCIDENT CLEARS AND STAYS CLEAR." NEW single-use `2026-11-16-owner-offcycle-engine-1906z` admits one qualified replacement of exact serving `3529e86663daa427b380a8ab9bd09347270c670e` containing `e64245636f838352751f79ce7e2e366e972685b8`, including the owed build and permanent small-fleet qualification repair. Declared player notice18:40UTC; admission19:06UTC through fixed23:00UTC November16 (13:06-17:00Chicago), with actual twenty-minute primary visibility. Preserve current-schema physical Backup/full1800-second soak, both-direction rehearsal, exact qualification/images, drain/freeze,285-second reserve, seal, thaw, live gameplay and post-seal Backup. RELEASE-CONTROL HOLD and ordinary migration-install pause from booking merge until SEALED, abandonment or expiry; ordinary merges continue, and `scripts/release/resume-migration-installs.sh` reconciles the pause. No strategy activation, financial replay, new tournament-start hold, automatic renewal or competing dispatcher.

**November 15 owner-ordered evening engine cutover (Omaha strategy head):** the owner ordered at 12:33 Chicago November 15 in the PLO Strategy chat (Claude session `session_01BbZPDiECZa3wsdKb9dnGJa`) "SCHEDULE THE NEXT ENGINE CUT OVER AS SOON AS ITS READY" and at 14:17 Chicago in Claude session `session_01BbZPDgQSQowhbYXFcZzu9V` (release custody) "LAUNCH IT AS SOON AS ITS READY!". The Omaha strategy head missed the candidate of window `2026-11-15-owner-offcycle-engine-2245z` (`630a109651cf348e8c9332afeaed79db941c0869`), and this booking merges only after that release is sealed. NEW single-use engine window `2026-11-16-owner-offcycle-engine-0106z`: player notice 00:45 UTC, admission 01:06 UTC through fixed 05:00 UTC November 16 (19:06 to 23:00 Chicago November 15), predecessor `630a1096`, content minimum `630a109651cf348e8c9332afeaed79db941c0869`. The custodian dispatches the certified candidate containing the Omaha strategy head and whatever else merged before this booking. Pillar 2, R7/R8, leak maps and held-out datasets stay disabled. Booked with `scripts/release/book-owner-engine-window.py`.

**November 15 owner-ordered afternoon engine cutover (strategy package):** at 12:14 and 12:33 Chicago November 15 the owner ordered in the PLO Strategy chat (Claude session `session_01BbZPDiECZa3wsdKb9dnGJa`) "COORDINATE WITH THE ENGINE RELEASE AND GET THIS PUBLISHED AND ACTIVATED ASAP!" and "SCHEDULE THE NEXT ENGINE CUT OVER AS SOON AS ITS READY, COORDINATE WITH THE ENGINE CUT OVER TO GET THIS DONE IN THE NEXT HOUR OR 2 MAX"; Claude session `session_01BbZPDgQSQowhbYXFcZzu9V` holds release custody (owner 09:44 Chicago). The window `2026-11-15-owner-offcycle-engine-1806z` sealed `652726c8b793403b020e46b9c3c61be6ec73fa01` (receipt 43746143095-1) and is consumed. NEW single-use engine window `2026-11-15-owner-offcycle-engine-2245z`: player notice 22:25 UTC, admission 22:45 UTC November 15 through fixed 02:30 UTC November 16 (16:45 to 20:30 Chicago November 15), predecessor `652726c8`, content minimum `dc54e9c04224539734d4d0938769233f21af121c`. The custodian dispatches the certified candidate containing whichever of the Omaha and Hold'em strategy heads, the per-option Horse switch registry, the cash-variant restore and the table and Lightning interface package merged before this booking. Pillar 2, R7/R8, leak maps and held-out datasets stay disabled. Booked with `scripts/release/book-owner-engine-window.py`.

**November 15 owner-ordered midday engine cutover (everything left):** in Claude session `session_01Gw7aDsyGp1JW7eryHtqyJH` the owner ordered at 08:13 Chicago November 15 "another engine cut over for anything and everything left that hasn't cut over by around 12pm - 1pm". At 09:44 Chicago the owner handed the cutover to Claude session `session_01BbZPDgQSQowhbYXFcZzu9V` ("PLEASE PICK UP WHERE THE OTHER AGENT LEFT OFF WITH: ENGINE CUT OVER."), which holds release custody. The window `2026-11-15-owner-offcycle-engine-1206z` sealed `7e8688d360ebe4316f2fcd37eb60753f73af99b5` (receipt 43717613638-1) and is consumed. NEW single-use engine window `2026-11-15-owner-offcycle-engine-1806z`: player notice 17:40 UTC, admission 18:06 UTC through fixed 21:00 UTC November 15 (12:06 to 15:00 Chicago), predecessor `7e8688d3`, content minimum `f28f70557c43831acabf9d08d66980106d6f6909`. The custodian dispatches the certified candidate containing whichever of the Omaha nut-class size option turned off, the per-option Horse switch registry, the cash-variant restore and the fixed-limit and retention follow-ups merged before this booking. Default-off options stay off; Pillar 2, R7/R8, leak maps and held-out datasets stay disabled. Booked with `scripts/release/book-owner-engine-window.py`.

**November 15 owner-ordered follow-up engine cutover (PLO repairs and the rest):** in Claude session `session_01Gw7aDsyGp1JW7eryHtqyJH` the owner ordered at 23:53 and 23:56 Chicago November 14 that the PLO changes be cut over and "THEN EVERYTHING ELSE AFTER THAT", and at 00:52 Chicago November 15 that the first release go at the daily break. The daily 04:00 Chicago break sealed `54c9aac87f7804b41b0a6278e99d068396f08f9b` (receipt 43699594563-1) without the Omaha made-hand defense repair, which had not passed its gate by the 03:30 cutoff; the single-use window `2026-11-15-owner-offcycle-engine-0806z` lapsed unused and is not extended or replayed. NEW single-use engine window `2026-11-15-owner-offcycle-engine-1206z`: player notice 11:40 UTC, admission 12:06 UTC through fixed 15:00 UTC November 15 (06:06 to 09:00 Chicago), predecessor `54c9aac8`, content minimum `065ef6a7cccb32952c90c38c6bb0ef28de124378`. The custodian dispatches the certified candidate containing the Omaha made-hand defense repair and whichever of the per-option Horse switch, fixed-limit maniac adaptation and Hold'em tight-respect repair merged before this booking. Default-off options stay off; Pillar 2, R7/R8, leak maps and held-out datasets stay disabled. Booked with `scripts/release/book-owner-engine-window.py`.

**November 15 owner-assigned early engine cutover:** in Claude session `session_01Gw7aDsyGp1JW7eryHtqyJH` at 22:05 Chicago November 14 the owner wrote: "You are assigned custody of the next early engine release ... execute the earliest qualified owner-authorized off-cycle cutover, and verify production through post-seal completion. Do not default to the routine 4 AM window." The consumed bookings `2026-11-14-owner-offcycle-engine-0506z` and `2026-11-14-owner-offcycle-engine-1706z` (sealed `a796551420a5f1adc4ba0fa34adb0ae9f88007bd` at 21:31 UTC November 14) are not extended or replayed. NEW single-use engine window `2026-11-15-owner-offcycle-engine-0806z`: player notice 07:45 UTC, admission 08:06 UTC through fixed 09:25 UTC November 15 (02:06 to 03:25 Chicago), predecessor `a7965514`, content minimum `2b57621aa92bc8a20ce0150c4ad701568761d7ff` (so #10927, #10923, #10793, #10892, #10867, #10906). At 23:53 and 23:54 Chicago the owner ordered the PLO changes cut over by themselves as fast as possible ("4 AM IS TOO LATE"): the custodian dispatches the certified candidate containing the Omaha made-hand defense repair (#10937); the per-option Horse switch, fixed-limit maniac adaptation and Hold'em tight-respect repair follow in a separate cutover. Default-off options stay off; Pillar 2, R7/R8, leak maps and held-out datasets stay disabled. Booked with `scripts/release/book-owner-engine-window.py`.

**November 14 owner-authorized off-cycle engine cutover (second):** in Claude session `session_01UxDLnLoXL6Rev3yYEpx7Tj` at 08:39 Chicago November 14 the owner wrote: "I authorize you, as release custodian, to fix the blockers and execute the earliest qualifying off-cycle engine cutover now. Do not defer to another 3 AM or 4 AM window." The consumed booking `2026-11-14-owner-offcycle-engine-0506z` (sealed `06d45e7d5b64c1e6f0ff4a318c7eed5dcd935ec1` at 06:17 UTC) is not extended or replayed, and the routine 04:00 Chicago preparation of November 14 kept serving. NEW single-use engine window `2026-11-14-owner-offcycle-engine-1706z`: player notice 16:40 UTC, admission 17:06 UTC through fixed 23:00 UTC November 14 (11:06 to 17:00 Chicago), predecessor `06d45e7d`, content minimum `6203a79bc9eaa8386fbb91da880e22f1c35749c6` (#10774, so #10767, #10786, #10787, #10792, #10794, #10799 and the Mystery Bounty fix 0aca5e03 with #10802). Default-off options stay off; Pillar 2, R7/R8 and held-out datasets stay disabled. Booked with `scripts/release/book-owner-engine-window.py`.

**November 14 owner-authorized off-cycle engine cutover:** in Claude session `session_01UxDLnLoXL6Rev3yYEpx7Tj` at 20:54 Chicago November 13 the owner wrote: "You are authorized to perform an off-cycle engine cutover at the EARLIEST SAFE, QUALIFIED TIME. Start working on it now. Use the first eligible protected window once the required preparation is complete. Do not default to the routine 3:30 AM preparation or 4:00 AM cutover merely because that route already exists." The consumed booking `2026-11-13-owner-asap-engine-0736z` (sealed `533608409f2b05e702c9fbd097bcab48b9e59dad` at 08:08 UTC November 13) is not extended or replayed. Single-use `2026-11-14-owner-offcycle-engine-0506z` admits one qualified replacement of exact serving `533608409f2b05e702c9fbd097bcab48b9e59dad` containing `566b7fcbd1a2f0e2a8ad93d199a39bb8af573817` (#10768, and so #10683 and #10750). Declared notice 04:40 UTC November 14; admission 05:06 through fixed 07:30 UTC (23:06 November 13 through 01:30 November 14 Chicago), ending before the 03:30 routine preparation. The announcement guard (:05:30 to :49:00) is unchanged. The release owner dispatches as soon as the fresh certificate exists; the later expiry exists only so one re-certification can still be used. RELEASE-CONTROL HOLD from this merge until SEALED, abandonment or expiry: no other lane merges a change to `server/release/**`, `server/scripts/engine-release-*`, the release workflows or the selector scripts, and Apply Merged Migration is paused; ordinary merges continue. Strategy options merged OFF or in shadow stay so; Pillar 2, R7/R8 and held-out packs stay disabled. No guard, reserve, runtime strategy or SQL bytes change. Order of work: `docs/ENGINE-OWNER-WINDOW-CUTOVER-PLAYBOOK.md`.

**November 13 owner as-soon-as-possible engine cutover:** bookings `2026-11-13-owner-now-55-break-engine-0338z` and `2026-11-13-owner-now-55-break-engine-0538z` both lapse unused, undispatched, and are not extended or replayed. The second target `6068a6f03077e95bcb57202c868f604451cc92cd` was certified at 05:18 UTC with production's exact schema, but #10672 changed `server/release/owner-maintenance-windows.json` at 05:34 UTC, so it no longer carried main's release controls ("control owner authorization differs"). The owner then ordered in Claude session `session_01TLQer6CUX4ykkbdyPE9d8M` at 23:38 Chicago: "NO! I WANT IT DONE AS SOON AS POSSIBLE! NOT AT 2:38 AM!!". Single-use `2026-11-13-owner-asap-engine-0736z` admits one qualified replacement of exact serving `08c27924101c63621263d291279cae2dca5aa9cf` containing `c6b61cd577290bf7652ee69dd81ca0bf69184a78`. Declared notice 07:15 UTC; admission 07:36 through fixed 09:00 UTC (01:36 through 03:00 Chicago), ending before the 03:30 routine preparation. The announcement guard is unchanged. The release owner dispatches as soon as the fresh certificate exists; the later expiry exists only so one re-certification can still be used. RELEASE-CONTROL HOLD: from this booking's merge until the release owner posts SEALED or ABANDONED, no merge may touch `server/release/**`, `server/scripts/engine-release-*`, `server/src/maintenance/**`, the release workflows or the selector scripts, and ordinary migration installs are paused under the owner's authorization; the rebuy database window `2026-11-13-rebuy-invariant-db-0220z` shares the rolling hour and changes the schema, so the engine goes first. Every qualification, fresh current-schema Backup with full 1,800-second soak and both-direction rehearsal, drain, freeze, proof, rollback, seal, v3 thaw and post-seal Backup safeguard applies unchanged. Pillar 2, R7/R8 and held-out datasets stay off. No migration, new tournament-start hold, extra feature, automatic renewal, watcher or competing dispatcher.

**November13 owner-authorized reschedule of the unused rebuy attempt:** After original run43336881677 rolled back with a lock timeout and completed its thaw, Dan explicitly answered "Authorize one additional protected window" in Codex chat `01a1d045-0813-7122-8b4d-a129439e84d1`. NEW single-use `2026-11-13-rebuy-invariant-db-0220z` installs only the corrected qualified migration151009 from protected PR10666 through the existing Stage database-only route (`request_engine_release=false`, `request_database_break=true`). Notice06:15UTC November13, admission06:50UTC through fixed08:00UTC November13 (00:50-02:00November13 Chicago). Preserve the consumed prior booking and receipt unchanged. The protected engine bookings remain unchanged and this database notice begins after their06:00UTC expiry; independently observe this new notice as primary for twenty minutes before dispatch. Every existing source/engine ownership lock, rolling-hour spacing, last-hand lead, drain/freeze,285-second admission,150-second opening/100-second commit reserve,1s lock/5s statement/8s transaction budget, one attempt and originalv3thaw safeguard remains. No engine replacement, financial operation, new-start hold, watcher, automatic retry, renewal or extension. Installation and live proof remain required. Dan subsequently answered "Authorize rescheduling the same unused attempt" to the explicit00:50-02:00Chicago question in this same chat; that answer authorizes this later fixed expiry for the SAME unused attempt, without another operation.

**November 13 rebooked owner-ordered cutover at the next :55 break:** the single-use `2026-11-13-owner-now-55-break-engine-0338z` window lapses unused and is not extended or replayed. Its target `44a9cd1515f312a03234f8b89d653ba519e08b17` was certified at 03:15 UTC on a Backup copy restored at 02:19 UTC, but ordinary migration `20261113021529` was installed in production at 03:05 UTC, so the copy no longer equals production and the selector must refuse it; a new 55-minute certification cannot finish before the 04:00 UTC expiry. Under the same owner order in Claude session `session_01TLQer6CUX4ykkbdyPE9d8M` ("STOP SLEEPING. GET THIS FINISHED AND CUT OVER NOW", "BUT ONLY AT A NORMAL BREAK AT THE :55"), single-use `2026-11-13-owner-now-55-break-engine-0538z` admits one qualified replacement of exact serving `08c27924101c63621263d291279cae2dca5aa9cf` containing `c6b61cd577290bf7652ee69dd81ca0bf69184a78`. Declared notice 05:15 UTC November 13; admission 05:38:00 through fixed 06:00 UTC (23:38 through midnight Chicago). The announcement guard (:05:30 to :49:00) is unchanged, so the only break that fits ends before the hourly tournament break; a deferred next-hour announcement cannot fit and is refused, leaving the routine 04:00 route. Observe twenty minutes of the actual primary public notice. Every qualification, fresh current-schema Backup with full 1,800-second soak and both-direction rehearsal, drain, freeze, proof, rollback, seal, v3 thaw and post-seal Backup safeguard applies unchanged. A production migration installed after the fresh Backup copy invalidates it again: engine lanes hold ordinary migration merges until the seal. Pillar 2, R7/R8 and held-out datasets stay off. No migration, new tournament-start hold, extra feature, automatic renewal, watcher or competing dispatcher.

**November 13 owner-ordered cutover at the :55 break:** in Claude session `session_01TLQer6CUX4ykkbdyPE9d8M`, which the owner assigned the engine cutover at 18:32 Chicago November 12, he ordered at 18:59 "STOP SLEEPING. GET THIS FINISHED AND CUT OVER NOW" and at 19:00 "BUT ONLY AT A NORMAL BREAK AT THE :55". Custodian `01a1d015` had closed with nothing in flight; the cancelled 20:55 scheduled attempt dispatched nothing and is not resurrected. Single-use `2026-11-13-owner-now-55-break-engine-0338z` admits one qualified replacement of exact serving `08c27924101c63621263d291279cae2dca5aa9cf` containing `c6b61cd577290bf7652ee69dd81ca0bf69184a78` (#10650, the unsupported #10628 rule stays opt-in and off) and the Backup restore-role correction #10665. Declared notice 03:15 UTC November 13; admission 03:38:00 through fixed 04:00 UTC (21:38:00 through 22:00 Chicago November 12). The maintained announcement guard (:05:30 to :49:00) is unchanged, so an engine break cannot cover :55 to :00: the window opens at 21:38 and expires at 22:00 Chicago so the only break that fits ends before the hourly tournament break and play returns as that break begins; an announcement deferred to the next hour cannot fit and is refused, leaving the routine 04:00 route. Observe twenty minutes of the actual primary public notice. Every qualification, compatible current-schema Backup with full 1,800-second soak and both-direction rehearsal, drain, freeze, proof, rollback, seal, v3 thaw and post-seal Backup safeguard applies unchanged. Pillar 2, R7/R8 and held-out datasets stay off. Prior bookings and claims stay unchanged. No migration, new tournament-start hold, extra feature, automatic renewal, watcher or competing dispatcher.

**November 12 rebuy enforcement database window:** Dan explicitly answered "Authorize one protected database window" in Codex chat `01a1d045-0813-7122-8b4d-a129439e84d1`, replacing that task handoff's prohibition on a new window. Single-use `2026-11-12-rebuy-invariant-db-2220z` installs only qualified migration `20261112151009_rebuy_and_addon_stack_invariants_survive_registered_updates.sql` from protected main through the existing Stage database-only route (`request_engine_release=false`, `request_database_break=true`). Notice declares22:00UTC November12, admission22:20UTC through fixed02:00UTC November13 (16:20-20:00 Chicago November12). The earlier engine notice remains primary until22:00UTC; independently observe this window's own primary public notice for twenty minutes before dispatch. Preserve unchanged engine identity, exact ownership, rolling-hour spacing,120-second last-hand lead, hand-boundary drain, durable freeze,285-second admission reserve,150-second installer opening,100-second commit reserve,1s lock/5s statement/8s transaction budgets, one attempt and original v3 thaw. Verify ledger, exact enabled trigger/function, catalog/current instances and natural awards separately. No engine replacement, credits, reversals, resurrection, new-start hold, automatic retry or extension. Prior orders and unknown outcomes remain unchanged.

**November 12 missed-engine takeover:** The owner in Codex chat `01a1d015-07d5-7151-b522-1f8e0574318d` ordered immediate complete changeover and transferred ownership to this root. Fresh protected database-only windows `2026-11-12-missed-engine-db-bank-win` (15:35-16:20 UTC) and `2026-11-12-missed-engine-db-rebuy` (16:35-17:20 UTC) install only their named queued files, one each, through the existing installer; retain rolling-hour spacing and verify each original outcome and thaw. Their notices declare15:15 and16:15UTC. Fresh single-use engine window `2026-11-12-complete-missed-engine-1700z` admits one qualified successor of `f7735cca` containing `7608c4721d136aa7f3a8b1e5f3457ea68de64b39` from17:00 through fixed22:00UTC (11AM-4PM Chicago); notice16:40UTC. Actual primary notice must be independently visible for twenty minutes. Install prerequisites before fresh current-schema Backup certification; preserve full soak, both-direction rehearsal, exact qualification/images, drain/freeze, proof/rollback reserves, seal, thaw and post-seal Backup. Old orders/claims remain unchanged. No new tournament-start hold, strategy feature, direct restart, automatic renewal or competing dispatcher.

**November 12 rebooked corrected Horse engine cutover:** the single-use `2026-11-12-horse-corrections-10525-engine-0030z` window expired unused after release-check defect #10574 was found and fixed, and the routine 04:00 Chicago date was already reserved by push run 43155291080 on `bb384e80`, whose cutoff refuses because #10574 changed release controls after the reservation. In Claude session `session_01BNteGZTxx5Us7e16gLZecW`, which holds sole release custody, the owner answered "Book Thursday 1:00-3:15 AM (Recommended)". Single-use `2026-11-12-horse-corrections-engine-0700z` admits one qualified replacement of exact serving `f7735cca6862b9add06841b8a41c305b3f3ebe01` containing #10574 `465afb718c91e2339ec880f9bd7f580d515ced14` (and so #10525, #10551, #10563, #10569 and the #10519 producer). Declared notice 06:40 UTC November 12; admission 07:00 through fixed 09:15 UTC (01:00 through 03:15 Chicago), ending before the 03:30 routine preparation. Every qualification, compatible Backup/full soak, drain, freeze, proof, rollback, seal, thaw and post-seal Backup safeguard applies unchanged. Prior bookings/claims stay unchanged. No migration, new tournament-start hold, extra feature, automatic renewal or competing dispatcher. `owner-window-ready.yml` only notifies; after all gates qualify the agent starts one maintained Stage operation with this owner-window ID.

**November 11 corrected Horse engine cutover (#10525):** in Claude session `session_01BNteGZTxx5Us7e16gLZecW` the owner answered "YES" at 15:39 America/Chicago to this session taking sole release custody after the outgoing Codex root `01a1cbbb` ceased provider mutations, then answered "ASAP tonight (Recommended)" to the cutover question, the option described as one new single-use owner window booked through a protected PR. The unconsumed `2026-11-11-horse-realtime-10454-engine-1930z` booking keeps its fixed 22:30 UTC expiry and is not extended or replayed. Single-use `2026-11-12-horse-corrections-10525-engine-0030z` admits one qualified replacement of exact serving `f7735cca6862b9add06841b8a41c305b3f3ebe01`, containing the #10525 merge `d58e1c206a521dbb33583fbb94ac7a64eceda647` (public multi-board pacing correction and bounded live Hybrid choice wiring on top of #10454, #10455 and the #10519 receipt producer). Declared notice 00:10 UTC November 12; admission 00:30 through fixed 05:30 UTC November 12 (18:30 through 23:30 Chicago November 11). Observe twenty minutes of the actual primary public notice after publication; later visibility delays admission within expiry. Require exact protected target/control and immutable image qualification, compatible Backup against current production schema and predecessor with full 1,800-second soak, all drain/freeze/proof/rollback reserves, original single-use Stage/receiver custody, SEALED identity, healthy full thaw and fresh post-seal Backup. Worker manifests, metrics ingestion, natural execution through committed actions and all 1,000 effective configurations are verified separately from observed use. Rejected features and Pillar 2 remain disabled and zero opportunities remain explicit gaps. Prior bookings/claims stay unchanged. No migration, new tournament-start hold, extra feature, automatic renewal or competing dispatcher. `owner-window-ready.yml` only notifies; after all gates qualify the agent starts one maintained Stage operation with this owner-window ID.

**November 11 approved Horse real-time upgrade #10454:** the owner explicitly authorized one fresh ASAP cutover outside the routine daily window at 11:36:59 America/Chicago in chat `5634b740`, supplied in Codex chat `01a1cbbb`, and directed this Codex agent to implement through publication and live verification. Read-only reconciliation found the prior custodian completed and no pending host or active release transaction. Single-use `2026-11-11-horse-realtime-10454-engine-1930z` admits one qualified replacement of exact serving `f7735cca6862b9add06841b8a41c305b3f3ebe01`, containing reviewed merge `1094cd8ca7a6e99abc29bdfe89aa26c2964bd4df` with final source/configuration inclusion verified. Declared notice 19:10 UTC November 11; admission 19:30 through fixed 22:30 UTC (13:30 through 16:30 Chicago). Observe twenty minutes of the actual primary public notice after publication; later visibility delays admission within expiry. Require exact protected target/control and immutable image qualification, compatible Backup against current production schema and predecessor with full 1,800-second soak, all drain/freeze/proof/rollback reserves, original single-use Stage/receiver custody, SEALED identity, healthy full thaw and fresh post-seal Backup. This root then verifies individual worker manifests, metrics ingestion/denominators, natural feature execution through committed actions, and all 1,000 effective configurations separately from observed use. Rejected features remain disabled and zero opportunities remain explicit gaps. Prior bookings/claims stay unchanged. No migration, new tournament-start hold, extra feature, automatic renewal or competing dispatcher. `owner-window-ready.yml` only notifies; after all gates qualify the agent starts one maintained Stage operation with this owner-window ID.

**November 11 necessary exact-clock clone correction:** the first #10346 delivery sealed `05ab41c30fc21a8a98001827e9921ffc314b81e7` at 05:30:05 UTC and fully thawed at 05:32:55.327 UTC, but live receipts exposed lost private clock metadata at both HandContinuationLane clone boundaries. Under the ongoing direct instruction "Continue through verified delivery" and "If a technical gate blocks you, identify its exact failed condition and resolve it within scope," the release owner records this necessary corrective delivery as an interpretation of existing task authority, not a claim the human separately named a second window. Fresh single-use `2026-11-11-horse-clock-clone-engine-0650z` admits one qualified successor of exact serving `05ab41c30fc21a8a98001827e9921ffc314b81e7` containing protected #10457 `57d56c0d6417b08fbb847fb842c03c968a25f698`, nominally 08:00–10:30 UTC November 11, with a fresh 07:40 UTC notice declaration. Consumed 0050 and older 0650 orders, claims and immutable generations stay unchanged. The prior 0050 notice remains unchanged and expires at 06:30 UTC; the corrective promise starts no earlier than 07:40 UTC and cannot qualify before 08:00 UTC after twenty minutes of actual public visibility. Later publication delays admission within the fixed expiry. The first unmerged 06:10/06:30 draft failed the required premerge future-booking gate at 06:40:14.851 UTC; this connected correction changes only that unmerged order, retaining the failed evidence and every safeguard. Root retains sole release custody and every qualification, compatible Backup/full soak, drain, freeze, rollback, seal, thaw and fresh post-seal Backup safeguard. No new feature, migration, start hold, direct restart, automatic renewal or replay.

**November 10 exact-clock receipt successor:** the owner directly authorized a new ASAP engine replacement outside the routine daily window in chat `01a1bbdd` at 15:34 Chicago, specifically for #10346. New single-use `2026-11-11-horse-clock-receipts-engine-0050z` admits only one certified successor of exact serving `840429a332ecb536d19b3b719fa6809e7bc63ca7` from 03:40 UTC through 06:30 UTC November 11. The notice declares 03:20 UTC November 11; independently observe twenty minutes of actual public visibility after publication before dispatch. Root retains sole custody and all exact qualification, compatible Backup/full soak, drain, freeze, rollback, seal, thaw and fresh post-seal Backup checks. The consumed 0650 order and every prior entry remain unchanged. No new features, migrations, start hold, automatic extension or replay. This same unconsumed booking was deliberately amended under the original earliest-safe bounded-window instruction after concurrent migration 20261110233909 invalidated the earlier Backup copy. Preserve prior notice priority: the changed receipt promise becomes primary at 05:00 UTC after the cash notice expires, requiring actual visibility through at least 05:20 UTC before dispatch; later publication delays it further.
**November 10 owner-authorized cash Horse action cutover:** in Claude chat `session_01BNteGXa3Wmbom5UJdN3PhE` the owner answered "ASAP today (Recommended)" to the cutover question for the merged cash Horse action change #10350 (`63c92858`), meaning one single-use owner window opening once Backup certifies with this Claude agent as sole cutover custodian. Window `2026-11-10-owner-asap-engine-2350z` admits one certified replacement of serving `840429a332ecb536d19b3b719fa6809e7bc63ca7` from 23:50 UTC November 10 through 05:00 UTC November 11, containing `63c92858` and all engine work merged since `840429a3`. It overlaps the separately booked database-only retry window `2026-11-10-closed-person-name-policy-db-retry` (23:35 UTC to 04:00 UTC), whose operation it never runs alongside; until 04:00 UTC players see that earlier-starting notice, which already covers a break through 04:00 UTC, and after 04:00 UTC admission waits for twenty minutes of this window's own visible notice. It carries no migration or new-start hold, and its player notice publishes from 23:30 UTC with the actual twenty-minute visible lead. Every existing qualification, fresh Backup/schema, full soak, drain, freeze, proof, rollback, single-use and thaw safeguard applies unchanged; earlier bookings are preserved and not renewed.

**November 10 explicit amendment of the unconsumed 0650 booking:** the owner replied "Authorize through 10:30 UTC" in current chat `01a1bbdd`. The same single-use `2026-11-10-owner-asap-engine-0650z` now declares an updated notice from 08:30 UTC, earliest admission 08:50 UTC and fixed expiry 10:30 UTC. Fresh actual public visibility for twenty minutes is required after publication; the 06:47 observation of the former 08:30 end cannot prove this updated promise. Later visibility delays admission within the fixed expiry. Sole root custody, BFF predecessor, all qualification, schema, full soak, drain, freeze, rollback and thaw guards remain unchanged. No new booking, automatic extension or replay is authorized.
**November 10 owner-authorized 08:30 UTC successor:** the owner directly replied "Authorize successor through 08:30 UTC" after the corrected 0440 booking and remaining schema required a fresh exact Backup and full thirty-minute soak after the current operation. Single-use `2026-11-10-owner-asap-engine-0650z` publishes its separate notice from 06:30 UTC after protected merge, admits no earlier than 06:50 UTC, and expires finally at 08:30 UTC. Actual twenty-minute public visibility must be independently observed; the prior 04:50 notice cannot prove this new notice. Earlier 0440 notice priority remains until 06:30; later publication or observation delays admission, and the existing announcement-minute guard may defer it further. Root retains sole Stage/receiver/Backup/installation custody. All exact qualification, current schema, full soak, drain, freeze, rollback and thaw safeguards remain. No migration, new-start hold, replay or automatic extension.
**November 10 owner-authorized ASAP successor:** in current Codex chat `01a1bbdd`, the owner replied "Authorize successor ASAP through 06:30 UTC" after explicitly transferring cutover custody to this root Codex agent. New single-use window `2026-11-10-owner-asap-engine-0440z` admits one certified BFF successor from 05:10:38 to 06:30 UTC, containing `de2e7976` and all engine work merged since BFF. It carries no migration or new-start hold and preserves the original 2230 booking unchanged. The new notice was observed publicly at 04:50:37.347 UTC after the original protected booking merged at 04:43:28 UTC; its twenty-minute lead permits admission no earlier than 05:10:38 UTC. This corrects the same unconsumed booking without extending expiry. Exact qualification, fresh Backup/schema equality, full 1,800-second soak, drain, freeze, proof, rollback, single-use custody and healthy thaw remain mandatory. Root owns Stage/receiver/Backup/installation; no replay, automatic extension or replacement operation.

**November 9 owner follow-up ASAP cutover:** after the sealed `bff6eed3` cutover the owner told the Claude engine-cutover release owner at 20:58 UTC November 9: "NO CUT OVER HAPPENS AS SOON AS ITS AVALILABLE, NOT 4AM". The single finite window `2026-11-09-owner-asap-engine-2230z` admits only one certified replacement of `bff6eed3522ee894da747f91a532b35a3d8cee4f`, between 22:30 UTC November 9 and 04:30 UTC November 10, after the published 22:10 UTC notice. It contains `de2e7976` (#10208), carries no migration, and neither renews nor replays `2026-11-09-owner-asap-engine-1530z`. Every existing qualification, Backup contents, drain, freeze, proof, rollback and thaw safeguard applies unchanged.

**November 9 owner ASAP cutover:** the owner ordered "GET THEM LIVE NOW, DO NOT WAIT UNTIL 4AM, DO IT ASAP" in overlay chat `01a1b950` (relayed on PR #10063 comment 6741660924) and confirmed it to the Claude engine-cutover release owner at 13:54 UTC November 9. The single finite window `2026-11-09-owner-asap-engine-1530z` admits only one certified replacement of `391f7bc0d57c71637bd4af5181f70520661e3593` containing the Horse overlay rescue `f21499f` and add-on timing fix `debe1ef`, between 15:30 and 21:30 UTC November 9, after the 15:10 UTC player notice has actually been available for at least twenty minutes. Exact qualification, a Backup certificate matching current production's installed schema, protected target/control, hand drain, full freeze/proof/rollback reserve and thaw remain required. The frozen November 9 original daily selection stays immutable; this does not renew any earlier booking or change the standing daily schedule.

**November 8 Horse study continuation:** the owner directed completion now in chat `01a1af6b-2112-7fc2-b6bf-f6b5f0e9f430`. The single successor `2026-11-08-horse-study-successor-engine-1820z` preserves the expired prior booking and admits only one certified replacement of `391f7bc0d57c71637bd4af5181f70520661e3593`, between 18:20 UTC November 8 and 00:20 UTC November 9, after the published 18:00 UTC November 8 player notice has actually been available for at least twenty minutes. Exact qualification, Backup, protected target/control, hand drain, full freeze/proof/rollback reserve and thaw remain required. This does not renew the expired prior operation or change the standing daily schedule.

# Engine release runbook: Backup, certification and the 04:00 cutover

Written 2026-11-07 on the owner's instruction to write down "any and all things
that need to be done, and how they are supposed to be done when adding things
to the engine, testing, building etc., step by step how things should be added
to the Backup or clone engine, step by step how the engine should be cut over
properly at 4 AM, and any and all other things that any agent stepping in and
managing a 4 AM reset can do without a human telling them to do".

This is the single operating document for the engine lane. `PUBLISHING.md`
("Backup and daily engine launch") holds the owner's policy statement and the
trace examples; `CLAUDE.md` section 13 holds the maintenance invariants. This
file holds the procedure. Every claim below names the file that implements it.
`tests/the-runbook-names-what-it-cites.law.test.ts` checks that every path and
workflow this file cites exists and that every constant it quotes matches the
code, so a stale sentence here turns a test red instead of misleading the next
agent.

Owner direction of November 6, 2026 (chat `01a1b095-8bd5-7d42-afcf-1a0843448274`),
restated once and binding for everything below: engine upgrades are staged and
certified on isolated Backup during the day; production replacements require a
certificate for the exact version and may activate ONLY in the 04:00-04:05
America/Chicago window, after the 03:58 notice and every custody, freeze,
proof, rollback and thaw safeguard; the hourly, urgent, degraded and owner
window replacement exceptions are revoked; a sealed release triggers a fresh
Backup copy; a failed or missing certificate leaves the current engine running.

**Owner-ordered cutover outside 04:00:** follow `docs/ENGINE-OWNER-WINDOW-CUTOVER-PLAYBOOK.md`, the step order, booking template, input lock, preflight and failure modes from the November 13, 2026 release.

## 1. Scope and authority

### 1.1 What an agent does unprompted

Everything in this document. Specifically, without asking anyone:

- merge a reviewed engine change through its protected PR and watch its Backup
  certification run (section 2);
- certify one exact SHA on Backup by hand, or force a Backup refresh, with
  `gh workflow run backup-engine.yml` (section 3.5);
- read the 03:30 preparation run, the receiver run, the host receipt and
  `/health`, and decide from the table in 1.3 (section 4);
- run the post-cutover checklist and record the result (section 5);
- declare a migration for the daily window and read the morning's verdict
  (section 6);
- rerun a failed GitHub job (`gh run rerun <id> --failed`), reattach the host
  observer to an existing run, or submit the one permitted Backup-only refresh
  after a verified seal (sections 4.9, 7.2);
- open the follow-up PR that fixes whatever the morning showed, and merge it
  (CLAUDE.md 10.11: fix at the root; 10.12: never a repair loop).

### 1.2 What an agent never does

| Never                                                                                   | Why, and where it is written                                                                                                                                                                                                                                                                                                                                                                                                         |
| --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Edit the live engine, its container, image tag or `.env` by hand, or the running Backup | Owner direction 2026-11-06 (top of `CLAUDE.md`); `.claude/skills/deploy-hetzner/SKILL.md` ("never replace the container, repoint its image tag, prune retained rollback images, reduce the proof reserve or extend a live freeze by hand")                                                                                                                                                                                           |
| Restart or replace the engine outside 04:00-04:05 Chicago                               | `server/scripts/engine-release-transaction.sh` line 1480 `daily_cutover_clock` (a scheduled cycle hour, minute under 5) and line 4563; receiver gate `.github/workflows/auto-deploy-hetzner.yml` step `daily_release`; `tests/the-backup-day-ends-with-only-a-four-am-release.law.test.ts`                                                                                                                                           |
| Send a release for a SHA without `backup-engine/certified = success`                    | Receiver step `backup_certificate`; host `require_backup_certificate` (transaction line 1421); `tests/the-live-engine-only-receives-a-backup-certified-version.law.test.ts`                                                                                                                                                                                                                                                          |
| Apply a migration from a branch, a local file or the Supabase MCP `apply_migration`     | `CLAUDE.md` section 2 rules 8 and 11; `PUBLISHING.md`; `tests/unit/migrationsInstallFromMain.test.ts`                                                                                                                                                                                                                                                                                                                                |
| Apply a `-- @install-window: daily-maintenance` file by hand                            | `CLAUDE.md` section 2 rule 10; `tests/a-window-migration-waits-for-the-daily-break.law.test.ts`                                                                                                                                                                                                                                                                                                                                      |
| Add a watcher, timer, cron, reconciler, retry agent or repair loop for a release        | `CLAUDE.md` 10.12, 10.85 and section 13; `AGENTS.md`                                                                                                                                                                                                                                                                                                                                                                                 |
| Schedule anything on the Claude scheduler                                               | `CLAUDE.md` 10.85                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Force an older SHA over a newer sealed release to "get a matching number"               | `PUBLISHING.md` "Concurrent deliveries"; the host enforces forward-only ancestry (`auto-deploy-hetzner.yml` step `freshness`)                                                                                                                                                                                                                                                                                                        |
| Use the owner's personal account, print a secret or read a `.env` value                 | `CLAUDE.md` 10.10 and 10.84                                                                                                                                                                                                                                                                                                                                                                                                          |
| Mark routine work urgent to skip the window, or call a missed window an emergency       | `CLAUDE.md` section 13                                                                                                                                                                                                                                                                                                                                                                                                               |
| Invent an owner window                                                                  | The one route outside 04:00 is an entry the owner ordered in his own words, recorded in `server/release/owner-maintenance-windows.json` through a protected PR with its exact bounds and a `releaseWitness`; the receiver and host admit only such an entry (2026-11-07 entry `2026-11-07-horse-fold-provenance-engine-1800z`, #9903, released 391f7bc0 at 21:16Z). An agent's own urgency, a deadline or "it is ready" is never one |
| Call a release "deployed" before the seal, the public `/health` and the receipt agree   | `CLAUDE.md` 1.4                                                                                                                                                                                                                                                                                                                                                                                                                      |

### 1.3 Decision table: what is seen at 03:30 or 04:00, and what the agent does

Read each row with the commands in section 8. "Keep serving" means do nothing
to production; the current engine keeps running by design.

| Observed                                                                                      | Agent does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Law or file                                                                                                                                                                                            |
| --------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| No certified candidate: the `signal` job printed "No Backup Engine certified commit"          | Keep serving. Find why: `gh run list --workflow backup-engine.yml`; read the newest certify run's `certificate.json` line. Fix the cause in a PR, merge, let Backup certify. Tomorrow's window takes it.                                                                                                                                                                                                                                                                                                                                              | `stage-engine-release.yml` step `certified`; owner direction ("a failed or missing certificate leaves the current engine running")                                                                     |
| Certificate failed (`backup-engine/certified = failure`, reasons in the status description)   | Keep serving. Open the Backup run, read the reasons (`never_became_live`, `did_not_recover_from_crash`, `no_hands_dealt_during_soak`, `fatal_log_lines:N`, `lifecycle_fatal_events:N`, `lifecycle_logs_unreadable`, `hand_gap_unintended_delay_exceeded`, `hand_gap_check_unreadable`, `tournament_freeze_qualification_failed`, `database_refresh_failed`). Reproduce locally where possible, fix at the root, merge. Never re-dispatch the same SHA hoping for a different answer; a `refresh=true` dispatch is for `database_refresh_failed` only. | `server/standby/standby-engine.sh` `cmd_certify`; `.github/workflows/backup-engine.yml` job `certify`                                                                                                  |
| A queued window migration was refused (run summary `REFUSED n of m ... skipped`)              | Nothing to undo: its transaction rolled back. Read the refusal (usually 55P03 lock timeout). Fix the file on main (a needless `DROP TRIGGER`, a wider lock than declared) in a PR; it stays queued and is sent again at the next 04:00. The files behind it were still sent (since 2026-11-07).                                                                                                                                                                                                                                                       | `scripts/ci/install-window-migrations.mjs`; `CLAUDE.md` section 2 rule 10; `docs/changelog/2026-11-07-a-refused-window-migration-no-longer-holds-the-queue-and-a-superseded-backup-run-steps-aside.md` |
| Window install ended UNKNOWN (exit 3)                                                         | Read `schema_migrations` for that version through `execute_sql` before anything else. Recorded: it installed; nothing to do. Not recorded: still queued; the run stopped on purpose. Do not apply by hand.                                                                                                                                                                                                                                                                                                                                            | `scripts/ci/install-window-migrations.mjs` header "OUTCOMES"; `CLAUDE.md` 10.86                                                                                                                        |
| Cutover stalled on the host (observer log shows the transaction waiting or a container fault) | Do not touch the host. The systemd unit owns the transaction and `recover_on_exit` restores the sealed desired state inside the break; the receiver reattaches up to 40 times within its own budget. Read the receipt afterward. On 2026-11-07 the first host attempt faulted and the automatic retry sealed at 16:38:57Z.                                                                                                                                                                                                                            | `engine-release-transaction.sh` line 839 `recover_on_exit`; `auto-deploy-hetzner.yml` step `release` (`reattach`)                                                                                      |
| Receipt sealed but the GitHub run is red                                                      | Trust the receipt and `/health`, not the colour. Confirm the SHA and instance at `/health` match `/var/lib/club-arena/engine-release-results/<run>-<attempt>.json`. Reattach the observer to the original run (section 4.9). Check the Backup run ID recorded by the sealed receiver and its physical restore. If the provider lost the handoff, use the single Backup-only recovery (section 7.2). Do not re-run the cutover.                                                                                                                        | `backup-engine.yml` job `plan` (step `seal`); `PUBLISHING.md`; `docs/changelog/2026-11-07-observer-retired-completion-invocation.md`                                                                   |
| Health never comes back after 04:05                                                           | Read the receipt. `ENGINE_RELEASE_RESULT` absent and the container down means the transaction's recovery ran or is running (`engine-supervisor.sh` with `ENGINE_SUPERVISOR_FORCE_DESIRED=1`). Watch `/health` for the previously sealed SHA. If still down after `NON_BREAK_RECOVERY_MAX_SECONDS` (300 s, line 105), it is an incident: the supervisor and the container's own restart policy are the only levers; record every timestamp, and fix the boot cause in a PR. No hand restart.                                                           | `engine-release-transaction.sh` lines 105 and 838; `server/scripts/engine-up.sh` is the single start path                                                                                              |
| Freeze never confirmed (`fn_platform_frozen` false through the break)                         | Nothing cut over: `maintenance_certificate` (line 1553) refuses without `readyForRestart` and the database row. The installer also refuses. Read `engine_maintenance_break` and the engine log for why the announcement failed (a lock timeout on the row write is the known cause). Fix at the root.                                                                                                                                                                                                                                                 | `server/src/maintenance/MaintenanceBreak.ts`; `CLAUDE.md` section 13 invariant 1                                                                                                                       |
| Rollback happened (receipt `result` not `sealed`, `/health` shows the previous SHA)           | The previous engine is serving by design. Read the transaction log for the failed witness (candidate proof, database leader proof, window doors). Fix at the root; the next window retries with a new certificate. Never shorten a reserve.                                                                                                                                                                                                                                                                                                           | `engine-release-transaction.sh` lines 52-53 and 2842 `prove_rollback_readiness`                                                                                                                        |

### Every ordinary candidate migration must be installed before dispatch

Run `python3 -B server/scripts/engine-release-installed-migrations.py candidate-ready --repo . --serving SERVING_SHA --sha TARGET_SHA` using the configured read-only `DATABASE_URL`, or supply `--production FRESH_SCHEMA_EVIDENCE_JSON` from a fresh installed listing. It checks all ordinary added or changed candidate files, including byte-bound recordings whose installed name differs from their filename. Missing versions, wrong installed names and malformed or ambiguous recording claims refuse. Retain the separate certified-copy equality and required-function checks. A changed recording manifest requires fresh release and physical Backup qualification; this command never installs or replays SQL.

### 1.4 Freezing main for an owner window says when it ends

**Scope (owner, 2026-11-19; and 2026-09-11, no merge freeze ever): an engine window never blocks main.** `freeze` writes only `MAIN_RELEASE_FREEZE` with scope `release-controls`; it writes no ruleset. The check "Release inputs are steady for the engine window" (`.github/workflows/release-inputs-hold.yml`, `scripts/ci/release-freeze-scope.mjs`) turns red on a pull request that touches a GUARDED release input (release controls, release workflows, standby, maintenance) while the window is live (either via `MAIN_RELEASE_FREEZE` or directly from an active unsealed booking in `server/release/owner-maintenance-windows.json` and `server/release/activation-floor.json`), as information for its agent; it is not a required check and must not become one. Client, docs, tests, engine source and migrations keep merging through the window; migration installs use the existing pause (`scripts/release/resume-migration-installs.sh`). `thaw` lifts the variable and also disables a whole-main ruleset somebody made by hand, which is the only use left for the ruleset described below.

No tool applies a freeze of `refs/heads/main` any more (the hand-made `RELEASE FREEZE` repository ruleset, id 27627940, stays disabled). The engine window is published and lifted only with `scripts/ci/main-freeze.mjs`, and only for a window booked in `server/release/owner-maintenance-windows.json`:

```bash
node scripts/ci/main-freeze.mjs freeze --window <window id>          # dry run: prints the variable it will write
node scripts/ci/main-freeze.mjs freeze --window <window id> --apply  # needs Variables: write; main stays open
node scripts/ci/main-freeze.mjs thaw --apply                         # enforcement=disabled, same ruleset id
```

Freezing renames the ruleset to `RELEASE FREEZE until <notAfter>Z (<window id>) <sha8 of contains>` and writes the repository variable `MAIN_RELEASE_FREEZE` (JSON: `state`, `windowId`, `notBefore`, `notAfter`, `release`, `rulesetId`). It refuses a window that is not booked or has already ended, so a freeze never claims an end the bookings do not support. Thawing disables the same ruleset (the id stays stable), resets its name to the bare prefix and marks the variable `lifted`. Neither touches the database freeze `smarter_private.ca_release_freeze`, the engine or any bypass list.

Any session reads the state with one command, read-only:

```bash
node scripts/ci/main-freeze-status.mjs          # or --json
```

It prints `main: OPEN`, `main: FROZEN` (ruleset, window, until, release) or `main: UNKNOWN` (rulesets unreadable; never reported as open), any booked windows open now, and the next booked window. A ruleset applied by hand without a label is still bounded: the helper reports the latest-ending booked window covering now, marked `INFERRED`. `OVERDUE` means the booked `notAfter` has passed and the ruleset is still active; the custodian thaws it, nothing lifts it on a clock. Do not poll the ruleset to learn when merges resume: read the `until` line and come back then. Tests: `node --test tests/operations/main-freeze-status.test.mjs` (fixtures only, no network).

## 2. Adding to the engine

1. **Claim an owned worktree.** `bash scripts/agent-workspace.sh <agent> <slug> --print-path`
   creates the tree and branch off current `origin/main`. Never work in the
   shared clone (`scripts/guard-shared-clone.sh` refuses pushes from it).
   Install both dependency sets: `npm ci` at the root and `npm ci` in `server/`.
   Done looks like: `node_modules` present in both, `git status` clean.
2. **Know where engine code lives.** Runtime under `server/src/` (entry
   `server/src/index.ts`, `server/src/GameServer.ts`, engines under
   `server/src/engine/`, maintenance under `server/src/maintenance/`). Release
   control under `server/scripts/` (built into the host's control generation,
   never into the image). Backup control under `server/standby/`. Only
   `server/**` changes outside `*.test.ts`, `server/sim/**`,
   `server/qualification/**` and `server/standby/**` owe a release
   (`stage-engine-release.yml` step `change`, the `LATEST_REQUIRED` log filter).
3. **Keep the laws green.** Before pushing: `cd server && npx tsc --noEmit`, then
   `cd server && npx vitest run --shard=N/4` for N in 1..4 (the receiver runs
   exactly this, `auto-deploy-hetzner.yml` step "Compile and test the exact
   server tree"), then the root laws your change touches, at minimum
   `npx vitest run tests/the-break-clocks-agree.law.test.ts tests/the-backup-day-ends-with-only-a-four-am-release.law.test.ts tests/the-live-engine-only-receives-a-backup-certified-version.law.test.ts`.
   If your change touches a maintenance constant, change every pinned surface
   in the same commit (`CLAUDE.md` section 13 invariant 7). Preview the hosted
   checks with `node scripts/ci/execution-preview.mjs --working-tree`.
4. **Database doors.** If the engine calls a new database function, the
   migration ships in the same PR. The receiver's `engine-doors` job
   (`scripts/ci/check-engine-doors-exist.mjs`) refuses a build whose doors are
   missing from production, except a door that a queued window migration
   creates, which is `conditional` and re-read inside the break by
   `server/scripts/engine-release-window-doors.py`. A non-window migration must
   be installed through Apply Merged Migration before the engine that calls it
   can release (section 6).
5. **Isolated PostgreSQL accounting qualification.** Money paths run in CI
   against a native PostgreSQL 17 (`.github/workflows/ci.yml`, the `Server
Engine shard N/4` jobs and the accounting job joined by `Server Engine
(typecheck + tests)`). A skipped or cancelled shard is a failure, not a pass.
6. **PR body.** State: what runtime behavior changes; which laws you touched
   and why; the migration versions and their route (ordinary or window); and
   the one-line Backup expectation ("certify on Backup; release at the next
   04:00"). Add your changelog `docs/changelog/YYYY-MM-DD-<slug>.md`.
7. **Push and merge.** `bash scripts/agent-push.sh` from the worktree (never a
   bare `git push` over SSH). Read the real check results with
   `node scripts/ci/pr-status.mjs <n>` (exit 3 is UNKNOWN, not green). Merge
   with the shell tokens removed, because the exported `GH_TOKEN` can push but
   is refused `mergePullRequest`:
   `env -u GH_TOKEN -u GITHUB_TOKEN gh pr merge <n> --squash --match-head-commit <sha>`.
   The repository is `Smarter-Software-PIQ/Smarter-Poker-Club-Arena`. The
   autopilot opens a PR for every pushed branch; find it with
   `gh pr list --head <branch>` and replace its body rather than opening a
   second one. Two Mac-only refusals and their causes (2026-11-07): a hook
   that fails `fatal: this operation must be run in a work tree` in tests that
   pass elsewhere means the canonical clone `~/Documents/club-arena/.git/config`
   has `core.bare = true` again (repair: `git -C ~/Documents/club-arena config
--local core.bare false`, as `scripts/prune-stale-worktrees.sh` prints); and
   a pre-push run whose heavy suites die without a failure line is the machine
   under other lanes' load (`uptime` load above 20): rerun the push, do not
   weaken the test.
8. **After the merge, record two run ids.** The push to main starts
   `stage-engine-release.yml` (job `detect` says whether a release is owed; the
   `signal` job sends nothing outside the 03:30-03:50 window) and, for a
   `server/**` change, `backup-engine.yml` (your certification). Record both:
   `gh run list --workflow stage-engine-release.yml --branch main -L 3` and
   `gh run list --workflow backup-engine.yml --branch main -L 5`. A push whose
   Backup run says `SUPERSEDED` was replaced by a newer engine push; the newer
   one is the candidate (section 3.6).

Done for this section: the squash commit is on `main`; `backup-engine/certified`
on that commit (or a newer main commit containing it) reads `success`; nothing
has touched production.

## 2a. Engine settings change without a cutover (runtime settings)

Owner order, November 19, 2026, 12:54 Chicago: stop requiring an engine cutover
for upgrades, improvements and fixes. A change to a VALUE the engine already
reads is now a settings change, not a release.

- **What is live without a cutover.** Every key in
  `server/src/engine/runtimeSettings/registry.ts`: the Horse river raise shade
  (`horse.v67RiverRaiseShade`), turn shade cap (`horse.v65TurnShadeCap`), air
  shade scale (`horse.v68AirShadeScale`) and tournament call bar bump
  (`horse.tournamentFlatBump`), and the Lightning Horse fast-fold timing
  (`lightning.fastFold*`: floor, median, spread, ceiling, tempo range). The
  Horse on/off option switches (`server/src/engine/HorseOptionSwitch.ts`,
  every registered option including the per-variant strategy toggles) were
  already live without a cutover and keep their own table and authority rules.
- **How to publish.** Either a migration that calls
  `fn_ca_engine_runtime_settings_publish(settings, note, actor)` (the reviewed
  route; `npx tsx scripts/runtime-settings-publish.ts --sql <file> --note "<why>"`
  from `server/` prints the line), or the publisher script with
  `--publish <file> --note "<why>" --actor "<who>"`. Check a file first with
  `--check <file>`. A key left out keeps its compiled default. Roll back with
  `--rollback <version>` (or `fn_ca_engine_runtime_settings_rollback`), which
  publishes that version's values as a new version.
- **When it goes live.** The engine reads the active version every 30 seconds
  and applies it at each table's next hand boundary: a hand already dealt
  finishes on the version it started with. No cutover, no restart, no notice.
- **What the engine refuses.** A version with a key the serving release does
  not register, a value of the wrong kind or outside its range, or a broken
  cross rule (floor below ceiling, tempo min not above max) is refused whole,
  and the last good version keeps serving. A failed read keeps the current
  settings. Before the first good read after a restart the compiled defaults
  serve. So publish only keys the serving release registers.
- **Audit.** `ca_engine_runtime_settings_hand_use` gets one row each time a
  table (scope `table:<id>`, hand number) or a Lightning Cluster (scope
  `lightning:<cluster>`, hand id) starts pinning a different version; a hand
  used the version of the latest row of its scope at or before it.
- **What still needs a cutover.** New code: a new setting key, a new option, a
  new code path, a changed compiled default, or any change to how a value is
  used. Adding a key is a normal engine change; once it ships, its value is
  live-tunable from then on. Version 1 (migration
  `supabase/migrations/20261119211354_engine_settings_change_at_the_next_hand_without_a_cutover.sql`)
  equals the compiled values exactly; the engine code that reads the channel
  ships in the first engine release after it merges.

## 3. The Backup (clone) engine, step by step

### 3.1 What it is

A 1:1 clone of the serving engine on its own Hetzner host
(`club-arena-engine-standby`, `5.161.236.0`, SSH only, pinned host key in
`backup-engine.yml`), running against an isolated database copy: production's
schema restored from a read-only `pg_dump`, plus a horse-only seed
(`server/standby/seed-extract.py`). The host holds no production credential,
its runtime network can reach private addresses only, and
`server/standby/standby-engine.sh` `assert_isolated` refuses to run if the
production database host is reachable. The engine boots with
`ENGINE_STANDBY_CLONE=1` (`write_env`).

### 3.2 What starts a run

| Trigger                                                                        | Effect                                                                                                                                                                                                                                                                                                             |
| ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Push to `main` touching `server/**`                                            | Certify that main commit (superseded if a newer push run exists, 3.6)                                                                                                                                                                                                                                              |
| Nightly cron `7,23,41 5/6 * * *` UTC (after 00:00 Chicago)                     | Refresh the production structure and seed once per Chicago date, then certify main                                                                                                                                                                                                                                 |
| `workflow_dispatch` with `sha` and optional `refresh`                          | Certify exactly that SHA; `refresh=true` forces a copy first                                                                                                                                                                                                                                                       |
| `repository_dispatch` of `run-post-deploy-e2e` with the original verified seal | Post-seal: prove the seal (refused if the sealed SHA is no longer serving), then force a copy and certify the NEXT candidate, the newest `server/` or release-control commit ahead of the sealed SHA at the run's own commit, rehearsed against the sealed SHA; nothing ahead ends in seconds with no status (O24) |

Runs are serialized (`concurrency: backup-engine`, `queue: max`).

A push run also asks whether the candidate's ENGINE SOURCE is identical to an
ancestor that already holds `success` (#9967, step `inherit`). Its release-authority
projection, `server/standby` rehearsal/seed inputs and migration tree plus latest
migration commit identity must also match. Changed or unreadable qualification
inputs stop the walk and run full certification; they are never skipped to find
an older success.
`bash scripts/ci/engine-source-identity.sh <sha>` prints a sha256 over
exactly what `server/Dockerfile` copies into the image at that commit after
applying `server/.dockerignore` (plus the Dockerfile, `.dockerignore` and the
script itself), read from git objects; `--manifest` lists the inputs. Walking the first-parent history (60 commits), the nearest
ancestor with the same identity decides: `success` there is written on the
candidate as `Inherited from <sha>: identical engine source (<12hex>)` and
the run plans nothing; `failure` or `error` there, a different identity, an
unreadable status, or a status that cannot be written all mean a full
certification instead. Only push runs inherit; a dispatch, the nightly and
the post-seal refresh always certify. So a docs-only or tests-only push to
`server/**` is certified in seconds, and a candidate the selector offers
must still supply a physical exact-target artifact, a current restored schema,
the actual serving predecessor and both reconnect proofs. Inherited status alone
does not qualify; unchanged controls allow selection of the older physical
candidate.

### 3.3 What `standby-engine certify <sha> 900` does

In `server/standby/standby-engine.sh` `cmd_certify`:

1. `assert_valid_copy`: `database.json` says `restoreValidated: true`,
   `restoreErrors: 0`, `ownersSha256` matches `server/standby/standby-owners.sql`;
   `seed.json` says `cashClusterParentsValidated: true` and `tablesFailed: 0` and `seededAt >= restoredAt`.
2. `cmd_run`: builds `club-arena-engine-standby:<sha>` from `git archive <sha> server`
   with `GIT_COMMIT_SHA` (`cmd_build`), writes the env, starts the container with
   `--restart unless-stopped`.
3. Waits up to 600 s for `liveness` `ok` or `standby`; checks `/health.releaseSha == sha`.
4. Reads the production `/health` baseline and rehearses the swap from the
   serving SHA to this one (`trial_swap` in `server/standby/standby-trials.sh`);
   an unreadable baseline or unavailable rehearsal is a failure
   (`docs/changelog/2026-11-07-backup-pretrial-dealing.md`).
   Before each swap, the original SQL must witness a fresh committed hand after
   open play resumes, with healthy and unchanged runtime identity. The existing
   300-second open-play and 1,200-second overall limits remain. An older
   predecessor's fleet metric is unavailable below three tables; that absence
   does not negate the fresh database witness. Current engines publish the
   observed count at that size while retaining the fleet-silence denominator.
5. Crash test: SIGKILLs PID 1 through a pidfd and waits up to 600 s for
   Docker's restart policy to bring the same container back on the same SHA.
6. Soak for `soak_s` (900 from the workflow since 2026-11-26; 1800 before):
   running, liveness ok, no restart, no container change, hands dealt
   (`dealRate.handsInWindow` must rise when seats exist). Every loop pass
   (about 15 s) also samples the engine's `/health` `memory.rssMb` and the
   container's `docker stats` reading; after the soak
   `judge_soak_memory_growth` refuses a build whose median pairwise slope is
   over 141 MiB per minute across the whole soak and over half of that in
   each half (`memory_growth_exceeded`), and withholds the certificate when
   fewer than 8 samples covering half the soak were readable
   (`memory_growth_unreadable`). The full check is the certificate's
   `memoryGrowthCheck`; the selector accepts a soak under 1800 s only with
   that check at `pass`
   (`tests/a-shorter-soak-judges-memory-growth.law.test.ts`). Then `check_soak_hand_gap_delay`
   runs `fn_ca_hand_gap_unintended_delay` over the steady-state soak window
   (when installed on the copy) and judges each graded (kind, shape) cell as
   a sample, not by its slowest hand (since 2026-11-24): any single gap more
   than 5,000 ms over what it owed fails at any sample size (`hard_ceiling`);
   a cell of at least 10 graded hands fails when its count of hands over the
   250 ms budget is improbable at a 5 % allowed share (one-sided exact
   binomial, 95 % confidence; `over_budget_share`); cells under 10 hands are
   pooled per kind and tested the same way (`over_budget_share_pooled`).
   Either records `hand_gap_unintended_delay_exceeded`; the run log and the
   certificate's `handGapCheck.breaches[].verdict` name the cell, n, the rule
   and the slowest hands' ids. An unreadable check records
   `hand_gap_check_unreadable`.
7. `qualify-tournament-freeze-fixes.py`, then a fatal-log scan
   (`FATAL ERROR|Uncaught|unhandledRejection|heap out of memory|Segmentation fault`)
   and `check_engine_lifecycle_logs`: queries `public.engine_lifecycle_logs`
   on the Backup database (when the table exists) across the candidate's
   boot and soak window, prints the exact error and stack of any
   `fatal_error`, `shutdown_failed`, `shutdown_deadline`, unexpected
   `leadership_shutdown`, or `level = 'fatal'` row, and fails closed
   (`lifecycle_fatal_events:N`, or `lifecycle_logs_unreadable` when
   unreadable; `tests/backup-cert-checks-lifecycle-logs.law.test.ts`).
8. Writes `/var/lib/club-arena-standby/certificates/<sha>.json`
   (`club-arena-standby-certificate/v1`: verdict, reasons, boot and crash
   recovery seconds, memory, `peakHandsInWindow`, `lifecycleLogCheck`,
   `handGapCheck`, the database stamp) and prints it as the last line of the
   job log.

### 3.4 How the certificate is written and read

The `certify` job writes commit status `backup-engine/certified` on the exact
SHA: `pending` at start, then `success` or `failure` with the reasons in the
description and the run URL as `target_url` (`backup-engine.yml` step "Publish
the verdict on the exact commit"). A run that fails BEFORE the Backup host
judges anything (a GitHub 5xx, the dispatch proof, a checkout) has no verdict:
it writes `error` ("Backup Engine reached no verdict"), never `failure`, and if
it had not yet written its own `pending` it leaves an existing `success` on
that SHA untouched (it writes nothing when that status cannot be read). The
dispatch proof and its fetch retry a 500/502/503/504 or network error up to
three more times inside the step; a 4xx fails at once. Fixed 2026-11-14 after
run 43565758486 wrote "refused" over an hour-old certificate on one HTTP 502.
Readers accept only `success`, newest status first:

- `stage-engine-release.yml` step `certified` walks main's first-parent line
  from the owed SHA (60 commits) and offers the newest `success`;
- `auto-deploy-hetzner.yml` step `backup_certificate` refuses any request
  whose SHA is not `success`;
- the host transaction re-reads it at line 3698 (before the cycle), line 4505 (before preparation) and line
  4562 (before the replacement).

Read it yourself:

```sh
repo=Smarter-Software-PIQ/Smarter-Poker-Club-Arena
gh api "repos/$repo/commits/<sha>/statuses?per_page=100" \
  --jq '[.[] | select(.context == "backup-engine/certified")][0] | {state,description,target_url,updated_at}'
```

### 3.5 Certify one SHA or force a refresh by hand

```sh
gh workflow run backup-engine.yml -R "$repo" --ref main -f sha=<40hex>
gh workflow run backup-engine.yml -R "$repo" --ref main -f sha=<40hex> -f refresh=true
```

Then `gh run list --workflow backup-engine.yml -L 3` for the run id, and
`gh run view <id> --log` to read `database.json`/`seed.json` stamps (the
`refresh` job prints `copy=<restoredAt> newestMigration=<ts> due=<bool>`) and
the certificate JSON (last line of the `certify` step). A manual run is never
superseded.

### 3.6 Superseded runs

A `push` run whose `plan` job finds a newer push run of `backup-engine.yml`
(larger run id, different head SHA) ends in seconds, writes no status, and
prints `SUPERSEDED` to the job summary. Manual, nightly and post-seal runs are
never superseded; an unreadable GitHub answer proceeds (CLAUDE.md 10.86).
Fixed 2026-11-07 (#9906) after the post-seal refresh waited about 4.5 h behind
stale certifications.

While an owner engine window is booked on main, not yet closed and not yet
serving, the booked candidate goes first (2026-11-14). A push run reads one
verdict from `scripts/ci/backup-candidate-priority.py` (GitHub GETs and the
public `/health` only; the window, close and consumed rules are the ones in
`scripts/ci/owner-window-ready.py`, the controls rule is `policy()` in
`server/scripts/engine-release-activation-floor.py`):

| Verdict           | Meaning                                                                                                                                    | Push run does                                                                           |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------- |
| `booking`         | First main commit whose `activation-floor.json` and `owner-maintenance-windows.json` equal main's                                          | Certifies exactly that commit: prints `PRIORITY`, is not superseded and not retargeted  |
| `booking_pending` | Carries main's two control files after the booking commit, while the booking commit does not yet carry `backup-engine/certified = success` | `DEFERRED`: nothing planned, no status written; yields the Backup host to the booking   |
| `candidate`       | Carries main's two control files after the booking commit, and the booking commit already carries `backup-engine/certified = success`      | Unchanged (superseded by a newer push run, or retargeted to the newest server commit)   |
| `predates`        | Its control files differ from main's, so an owner selection refuses it while the window is open                                            | Unchanged if superseded or retargeted; otherwise `DEFERRED`: nothing planned, no status |
| `none`            | No owner window on main, or it closed, or its release is serving                                                                           | Unchanged                                                                               |
| `unknown`         | Anything unreadable or malformed                                                                                                           | Unchanged (CLAUDE.md 10.86)                                                             |

So the booking commit's own push run certifies it; do not also dispatch it by
hand (a manual run never reads ALREADY CERTIFIED and would certify the same SHA
a second time), and a later control change on main (another lane's booking) makes
that later commit the `booking`. A failed refresh is always a refusal: the verdict step reads `needs.refresh.result`
and writes `failure` even when a provider answer stopped the job before certify
(review of #10805). Owner-window priority itself does not cancel a running
certification: a booking commit, freeze baseline, manual, nightly, or post-seal
soak always runs to completion.

The standby host turn wait (`turn` step of `backup-engine.yml` `refresh` job)
allows up to 120 minutes (`7200` s; `refresh` `timeout-minutes: 180`, host
lease TTL `9000` s) so a queued candidate behind an active refresh plus 55-min
certification does not time out right before its turn (2026-11-21, E3). While
still waiting for the lease in `turn`, an ordinary `push` run yields cleanly as
`SUPERSEDED` (writing no `error` or `failure` status) only when a strictly newer
active (non-completed) push run exists on `main` with a different head SHA AND a
different `scripts/ci/engine-source-identity.sh` (or a diff to
`.github/workflows/backup-engine.yml`); completed newer runs and identical-source
pushes never disrupt a waiting run (2026-11-21, O2). `booking`,
`freeze_baseline`, manual and nightly runs are never superseded, and
any unreadable GitHub or git answer keeps waiting (CLAUDE.md 10.86). A post-seal
run certifying the next candidate (O24) yields here exactly as a push run does;
a post-seal run that fell back to the sealed SHA is never superseded.

Immediately after acquiring the Backup host turn (and never dropping an
already-acquired lease for a newer ordinary push), `late_retarget` checks
`main`'s newest server commit (`head`) for non-`booking`, non-`freeze_baseline`
push runs: if `head` descends from `SHA` and `GITHUB_SHA`, does not modify
`.github/workflows/backup-engine.yml`, and does not already carry
`backup-engine/certified = success`, the run retargets in-place (`sha="$head"`,
`control_sha="$head"`, checking out `$head` and forwarding the updated target
to `refresh` and `certify` outputs) (2026-11-21, O2). Right after
`late_retarget`, `late_inherit` re-checks whether the target SHA is already
certified or whether a first-parent ancestor with identical
`scripts/ci/engine-source-identity.sh` and `backup_projection`
(`scripts/ci/read-engine-prequalification.py`) gained
`backup-engine/certified = success` while it waited; if so, it inherits the
certificate, releases the host lease at once, and skips refresh and `certify`.
Before `certify`, `late_priority` still yields the host lease for an owner
window booked while the run waited (`predates` or `booking_pending`), but never
throws away an already-acquired lease for a newer ordinary push.

During `certify`, `cmd_certify` on the offline standby host remains strictly
network-free (`server/standby/standby-engine.sh` is unchanged). For ordinary
`push` runs only (never `booking`, `freeze_baseline`, `workflow_dispatch`,
`schedule`, or `repository_dispatch`), the GitHub Actions runner executes the
SSH `standby-engine certify` command in the background while a bounded
runner-side loop checks every 60 s (2026-11-21, O1). If and only if ALL FOUR
conditions hold - (a) a newer active push run of `backup-engine.yml` is queued
or in progress on `main`, (b) `projection(SHA)` from
`scripts/ci/read-engine-prequalification.py` or `supabase/migrations` on
`origin/main` already differs from `SHA` (proving `SHA` can never be selected
against current `main`), (c) the time to the next scheduled three-hourly or
daily cutoff (`THREE_HOURLY_START_HOURS`) could be read (since O35, 2026-11-26,
it no longer has to be under 75 minutes: an unselectable soak yields at once), and
(d) every read succeeded (any unreadable check keeps soaking per CLAUDE.md
10.86) - the runner terminates the SSH certify command, stops the standby
container cleanly via `/usr/local/sbin/standby-engine`'s `stop_for_restore`
helper over SSH, releases the standby host lease, records `YIELDED_OBSOLETE` in
the step summary, writes NO `failure` or `error` commit status, and exits `0` so
the waiting selectable commit can immediately acquire `ca-backup`.

A `cancelled` Backup run is a different thing and is not explained by this
repository: nothing in `.github/` cancels `backup-engine.yml` (the only
canceller, `scripts/ci/retire-superseded-pr-ci.mjs`, acts on `ci.yml` runs of
pull requests), and `concurrency: backup-engine` with `cancel-in-progress:
false` queues rather than cancels. Several push runs were found `cancelled` on
2026-11-07 with no actor in the run's log. Treat one as "no verdict": the
commit has no certificate, the selector walks past it, and
`gh run view <id> --json conclusion,event,triggering_actor` plus the run's
annotations are where to look before re-running it by hand (3.5). Do not
write a retry loop for it (CLAUDE.md 10.12).

### 3.7 What a refused certificate means

Nothing changed anywhere. The commit keeps `failure`; the daily selector
walks past it to the newest `success` behind it, or offers nothing. The reasons
list is the diagnosis; a `database_refresh_failed` reason points at the copy
(re-run with `refresh=true` after reading the `refresh` job), every other
reason points at the engine build.

### 3.8 Testing on Backup

Agents contribute to Backup only through Git: a push to main, or a dispatch of
an exact SHA. Nobody edits the running clone (owner direction). Backup can:
build and boot any main commit, rehearse the swap from the serving release,
survive a crash, soak with horse-only tables dealing, and run the trials in
`server/standby/standby-trials.sh` (`swap`, `break`, `table-kill`). Backup
cannot: reach production or the internet, hold a production credential, or
exercise a human browser session. A human-visible change still needs its
client proof through `publish-club-arena.yml` and `post-deploy-e2e.yml`.

## 4. The daily 04:00 cutover, minute by minute (America/Chicago, DST-aware)

The engine announces the break by itself every day (`server/src/maintenance/MaintenanceBreak.ts`
`scheduleNextAnnouncement`, `server/src/maintenance/maintenanceSchedule.ts`:
announce 120 s before 04:00, break 300 s). A release rides the break; the
break does not wait for a release.

### 4.1 03:30-03:50 preparation (`stage-engine-release.yml`)

For a daily or three-hourly selection, the receiver carries the verified cutoff into the durable host request. The selected cycle starts 30 minutes after cutoff and closes five minutes later. A deploy job that leaves the queue after closing refuses before staging. A host already waiting ends certificate admission at closing and retains its recovery reserve. On a refusal, read the original transaction and its terminal receipt. A later cycle has its own selection and request.

- **Admission** (job `detect`, step `admission`): the first eligible Stage run (push, schedule, or completion of a protected-main push Backup that succeeded, failed or timed out; O32, 2026-11-26)
  created from five elapsed hours before 03:30 through 03:50 Chicago owns the date.
  Every event, a push included, is judged by its own run's `created_at`, the one clock the election reads for every other run; a push is never judged by its payload's push time, so a run the election counts is always a run that claims (2026-11-23: a push made at 04:49:59Z whose run was created at 04:50:01Z judged itself by the push time, missed the 01:00 cycle's 04:50:00Z opening, and every later run deferred to it; `docs/changelog/2026-11-23-a-reservation-is-elected-by-the-moment-it-claims.md`).
  The preparation itself stays 03:30-03:50 for the 04:00 anchor, and opens 30 minutes before every other three-hourly cycle (`WINDOW_MINUTES = 20`); later runs refuse by name; an unreadable run list
  prepares nothing. Crons `31,35,39,43 3,8 * * *` and `31,35,39,43 4,9 * * *` UTC are only chances to be
  first (`tests/daily-preparation-does-not-wait-for-a-punctual-cron.law.test.ts`). Operator deliveries may enter this same election only inside 03:30-03:50; they cannot reserve early or displace an earlier automatic owner.
- **Cutoff** (step `cutoff`): the elected job waits once, at most five hours, until 03:30. It refreshes protected main and binds the newest cutoff commit. If release-control bytes changed since reservation, or the job misses 03:50, it keeps serving. The job has a 315-minute limit, below GitHub's six-hour maximum. On November 9 the early boundary is November 8 22:30 CST; DST boundaries use elapsed UTC time.
- **Operator fallback.** If GitHub has delivered no Stage run by 03:35 Chicago,
  the release owner may issue the dispatch once from an authenticated GitHub user
  account with repository write access, before 03:50 Chicago. Check event, branch
  and creation time in the Stage run list first,
  then read the original run's admission result and selection artifact.
  GitHub supplies the event time and protected default branch. The operator
  supplies no SHA, date, migration or receiver inputs. The 03:30 cutoff still
  applies to every candidate. When an earlier eligible run exists, follow it.
  After 03:50 the next ordinary window is the next opportunity.
  Since 2026-11-26 this step runs on a real clock: the OpenClaw cron
  `ops/openclaw/ca-cutover-operator-preparation.json` on the Mac Studio runs
  `scripts/ops/cutover-operator-preparation.mjs` three and eleven minutes after
  every cycle's preparation opens. It sends the dispatch below only when no Stage
  run can own the cycle, and follows an owner that exists
  (`tests/every-cycle-gets-an-owner.law.test.ts`). A person sends it by hand only
  when the Mac is off.

  ```sh
  gh run list -R Smarter-Software-PIQ/Smarter-Poker-Club-Arena --workflow stage-engine-release.yml --branch main --limit 20 --json databaseId,event,createdAt
  gh api --method POST repos/Smarter-Software-PIQ/Smarter-Poker-Club-Arena/dispatches -f event_type=prepare-daily-engine
  ```

- **Detect** (step `change`): is a release owed? Changed engine tree, or
  production's `/health.releaseSha` behind main's newest engine commit.
- **Window migrations** (job `window-migrations`): runs only on the admitted
  run; `scripts/ci/install-window-migrations.mjs` lists queued window files,
  validates them at 03:30, sleeps once until just before 04:00, then waits for
  the database's own freeze predicate (section 6).
- **Signal** (job `signal`): picks the newest `backup-engine/certified = success`
  main commit at or behind the owed SHA and sends one `repository_dispatch`
  `deploy-club-arena-engine` with `ref_sha`; verifies a receiver run titled
  `Engine Release <sha>` appeared (one bounded retry).

Observe: `gh run list --workflow stage-engine-release.yml --created ">=<today>T08:00:00Z" -L 10`;
`gh run view <id> --log | grep -E "Daily preparation|certified|Receiver run"`.
Failure handling: no admitted run means no eligible original event reserved the date,
or its owner failed a required gate. Nothing was prepared; there is no retry.
The next date can reserve independently. Do
not dispatch the receiver yourself to make up a missed window.

### 4.2 Receiver preflight (`auto-deploy-hetzner.yml`)

Four shards of job `preflight`: prove the SHA is on protected main; require the
Backup certificate (step `backup_certificate`); require the 03:30-03:50 clock
or the recorded November 7 owner window (step `daily_release`); `npm ci`,
`npm run build`, `npm test --shard N/4`. Then `engine-doors` (section 2 step 4).
Observe: `gh run view <id> --json jobs --jq '.jobs[] | {name,conclusion}'`.
A red preflight released nothing; fix the cause in a PR.

### 4.3 Host staging (job `deploy`, before 04:00)

Steps `freshness`, `admit` (`server/scripts/engine-release-activation-floor.py prepare`),
`ssh`, `stage` (control bytes from the CONTROL SHA archived into
`/var/lib/club-arena/control-staging/<run>-<attempt>` on the host, never the
host checkout), `prepare` (builds `club-arena-engine:<sha>` on the production
host with `server/scripts/build-engine-image.sh` and pre-warms it with
`server/scripts/prewarm-engine-image.sh`; the image is therefore already built
and resident before the window), `floor` (waits for the activation floor), then
`release`: `server/scripts/install-engine-intake.sh` installs the root-owned
systemd release unit, and `server/scripts/observe-engine-release.sh` follows it.
From here the host owns the transaction; the GitHub job is an observer that
reattaches on uncertain exits (codes 124, 255, 75, 76, 128+) up to 40 times
within a 12,000 s job budget.

### 4.4 03:58 last-hand notice

`MaintenanceBreak.announceLastHand`: every table finishes its hand, no new hand
starts, the row in `engine_maintenance_break` is written (retried only on lock
or statement timeout). `/health.maintenance.phase` reads `last_hand`.

### 4.5 04:00 freeze

`beginCountdown`: every table parks; `fn_platform_frozen` turns true through
the `zz_freeze_guard` triggers (freeze lives in Postgres, `CLAUDE.md` section
13 invariant 1); `/health.maintenance.readyForRestart` opens when no hand is in
flight and no payout is mid-settlement.

### 4.6 The host transaction's phases (`server/scripts/engine-release-transaction.sh`)

| Phase              | What                                                                                                                                                                                                                                                                                                                                                                                    | Budget                                                                                                   |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Cycle reservation  | the Backup certificate re-read at line 3698, image lease and candidate validation (`create_image_lease` line 3358, `validate_candidate_image` line 3405, `prewarm_candidate_image` line 3441)                                                                                                                                                                                           | Before the window                                                                                        |
| Window doors       | `window_doors_ready` (line 356) re-reads pg_proc and PostgREST's cache for every door a queued window migration creates (`docs/changelog/2026-11-07-release-window-resilience.md`)                                                                                                                                                                                                      | Inside the break, before the lock                                                                        |
| Certificate        | `maintenance_certificate` (line 1553): `daily_cutover_clock` true, `readyForRestart` true, `unparkedTables == 0`, the durable break row, and enough break left: the strict `MIN_BREAK_REMAINING_MS` for a legacy checkpoint, otherwise `BREAK_ADMISSION_MIN_BREAK_MS` = 285000 minus a 25 s certificate lag = 260000 ms (lines 167 and 185), because the countdown is never read at t=0 | `MIN_BREAK_REMAINING_MS` = (150 + 135 + 0) s = 285000 ms of the 300000 ms break (lines 52, 53, 109, 115) |
| Rollback readiness | `prove_rollback_readiness` (line 2842): the sealed engine is the exact live local and public process and the fresh database leader                                                                                                                                                                                                                                                      | Inside the 150 s proof                                                                                   |
| Cutover            | `server/scripts/engine-up.sh` under the engine lock: stop the old container at a hand boundary (already parked), start the candidate, prove local `/health`, public `/health` and the database leader (`server/scripts/engine-release-database-proof.py`)                                                                                                                               | `BREAK_CUTOVER_PROOF_SECONDS` = 150                                                                      |
| Rollback reserve   | If any witness fails before the seal, `recover_on_exit` (line 839) aborts the seal and runs `engine-supervisor.sh` with `ENGINE_SUPERVISOR_FORCE_DESIRED=1` to restore the previously sealed desired state                                                                                                                                                                              | `BREAK_ROLLBACK_RESERVE_SECONDS` = 135, always held                                                      |
| Seal               | `persist_result sealed` (line 4727 via `persist_result` line 2683): `engine-release-seal.py record-result` writes the per-run receipt and prints `ENGINE_RELEASE_RESULT=sealed`, `ENGINE_RELEASE_SHA`, image id, container id                                                                                                                                                           | Inside the proof budget                                                                                  |
| Thaw               | The new engine reads the break row, re-parks until `break_ends_at`, then `end()` thaws every deadline (`fn_thaw_platform`) and resumes in `RESUME_WAVES` waves; `/health.maintenance.resumeWaves` shows the rollout                                                                                                                                                                     | 04:05                                                                                                    |

Receipt path on the host: `/var/lib/club-arena/engine-release-results/<run-id>-<attempt>.json`
(`server/scripts/engine-release-seal.py`, `ENGINE_RELEASE_RESULT_DIR`). The receiver's
`record-receipt` job writes the same outcome as one append-only database row per
run and a second row naming the exit path (`engine_deploy_exit_paths`: `stage`,
`outcome`, `error`); both are best-effort writes that never change the verdict.

### 4.7 Independent proof (step `verify`)

Over SSH: desired SHA and image from the seal equal the running container's
labels; local `/health` is `running`, `releaseSha == SHA`, `liveness ok`, with
an `instanceId` matching `^[1-9][0-9]*-[0-9a-f]{8}$`; database leader proof
within 60 s; then public `/health` reports the same `instanceId`. Output
`verified=true` is what makes `shipped=true`.

### 4.8 Post-seal

- `certify-production` dispatches `run-post-deploy-e2e` with the exact engine
  SHA; `post-deploy-e2e.yml` job "Live-table and engine verification" plays
  real hands and reconnects against that exact serving version. Job "Client
  browser verification" is the client's own proof and has no engine dependency.
- `backup-engine.yml` consumes the same event when it carries a sealed engine
  receipt. It verifies the original receiver attempt and serving instance. Only
  the first Backup run for that seal goes on (section 3.2), and since
  2026-11-24 (O24) it certifies the NEXT candidate instead of the serving SHA:
  the newest first-parent commit of the run's own commit touching `server/` or
  a `CONTROL_INPUTS` path, when that commit is ahead of the sealed SHA. It
  forces the restore, waits at most 25 minutes (inside the existing `due`
  read) for migrations merged in the last day to install, hands the host back
  if any is still uninstalled or if the target already holds a success for
  production's current installed set rehearsed against the sealed SHA, and
  otherwise certifies with the rollback rehearsed against the sealed SHA.
  Nothing ahead of the sealed SHA: the run ends in seconds, takes no host and
  writes no status. Inside the nightly freeze certification window the freeze
  baseline rule alone decides its target. An unreadable checkout certifies the
  sealed SHA as before. The receiver records the accepted Backup run ID.

### 4.9 Reattaching the observer after a red run with a sealed receipt

Through the scoped observer procedure on the release host:
`observe-engine-release.sh --sha <sha> --run-id <run>-<attempt>` from that
run's control staging directory. Match `ENGINE_RELEASE_SHA` and
`ENGINE_RELEASE_RESULT=sealed` to the receipt and to public `/health`. Since
#9892 the observer attests a retired recovery completion instead of comparing a
stale systemd InvocationID (`docs/changelog/2026-11-07-observer-retired-completion-invocation.md`).
A failed observer never authorizes another cutover.

## 5. Verification checklist after a cutover

For authenticated spectator continuity, open the original receiver's `sealed-spectator-<release-run>-<attempt>` artifact. The same WebKit context and reserved identity observe the predecessor, natural reconnect and committed hand on the same occupied cash table. The receiver compares the witness with its sealed instance and container start after fixture cleanup. The spectator may attach while the predecessor is idle or inside its announced last hand (the two minutes before the freeze); the witness names which in `armedPhase`. Arrival after the freeze began, or after the candidate serves, is reported as NOT OBSERVED (late); a boot or setup failure before attaching (such as `smarter.poker` returning HTTP 402/5xx during `tests/e2e/global-setup.ts`) emits a structured `cutover-spectator-not-observed.json` (`outcome: not-observed-setup`, e.g. `spectator_boot_http_402` or `spectator_setup_failed`) and is reported as NOT OBSERVED (setup). Both yield a warning on the spectator jobs, a `spectator-not-observed-<release-run>-<attempt>` artifact, and no `sealed-spectator` artifact. Read that as unverified, never as a pass and never as a product failure. Loss of the table, missing evidence or cleanup failure leaves this observation unverified and red. The release owner proceeds independently.

Run every line; record the outputs in the changelog for the day.

```sh
repo=Smarter-Software-PIQ/Smarter-Poker-Club-Arena
sha=<certified 40hex>

# 1. Health: certified SHA, a NEW instanceId, maintenance idle, tables resumed, hands dealing
curl -fsS "https://engine.smarter.poker/health?nocache=$(date +%s)" | jq '{
  releaseSha, version, instanceId, liveness, running,
  leadership: {instanceId: .leadership.instanceId, role: .leadership.role},
  maintenance: {phase: .maintenance.phase, readyForRestart: .maintenance.readyForRestart,
                reason: .maintenance.reason, schedule: .maintenance.schedule,
                resumeWaves: .maintenance.resumeWaves},
  handsInWindow: .dealRate.handsInWindow, dealableTableCount, stalledTableCount, wholeFleetStalled,
  tournamentLease, settlementStatus, equityGovernorScale: .equityGovernor.scale }'
# Expect: releaseSha == $sha; instanceId differs from before 04:00; maintenance.phase idle or absent;
# resumeWaves complete; handsInWindow > 0 within ten minutes of 04:05; wholeFleetStalled false.

# 2. Stage and receiver runs terminal
gh run list -R "$repo" --workflow stage-engine-release.yml -L 5
gh run list -R "$repo" --workflow auto-deploy-hetzner.yml -L 5
gh run view <receiver-run> -R "$repo" --json status,conclusion,jobs \
  --jq '{status,conclusion,jobs:[.jobs[]|{name,conclusion}]}'

# 3. Receipt sealed (host, scoped read): /var/lib/club-arena/engine-release-results/<run>-<attempt>.json
#    result == "sealed", sha == $sha, instanceId == /health.instanceId

# 4. Window migrations installed: read history through execute_sql, never list_migrations
#    SELECT version, name FROM supabase_migrations.schema_migrations
#     WHERE version IN ('<each queued version>') ORDER BY version;

# 5. Post-seal Backup refresh started and certified
gh run list -R "$repo" --workflow backup-engine.yml -L 5
gh api "repos/$repo/commits/$sha/statuses?per_page=100" \
  --jq '[.[] | select(.context == "backup-engine/certified")][0] | {state,updated_at}'
# Expect: the repository_dispatch run named Backup after seal <run>-<attempt>. Its plan log names the target:
# "POST-SEAL NEXT CANDIDATE: <sealed> sealed and is serving; certifying <next>" (read the status of <next>, not $sha:
# refresh due=true, state success, updated after the seal), or "NOTHING TO CERTIFY AFTER THE SEAL" (no status is written).

# 6. Post-deploy E2E
gh run list -R "$repo" --workflow post-deploy-e2e.yml -L 3

# 7. Client provenance (unchanged by an engine release, but prove the player route is whole)
curl -fsS https://ca-static.smarter.poker/build-info.json
curl -fsS https://smarter.poker/hub/club-arena/build-info.json
```

Done means every line answers as expected. Anything else goes to the table in
1.3. The scheduling objectives are 15 minutes from 04:00 to resumed games and 30
minutes to a verified seal and gameplay (`PUBLISHING.md`); a target never
shortens a safeguard.

## 6. Window migrations

1. **Declare.** A migration that needs ACCESS EXCLUSIVE (or SHARE, SHARE ROW
   EXCLUSIVE, EXCLUSIVE) on `clubs`, `tables` or `hand_history` puts
   `-- @install-window: daily-maintenance` on its own header line. Create the
   file with `node scripts/new-migration.mjs "<what it does>"`; never type a
   version. Keep it to DDL in one transaction; no own override, no freeze
   bypass, no longer timeouts, no sleeps, no advisory locks, no CONCURRENTLY
   preamble (`scripts/ci/maintenance-window-migrations.mjs` `validateWindowMigration`).
   A file whose lock is on a hot relation also names it on one header line,
   `-- @locks: public.clubs, public.tables`: the installer sends undeclared
   files first, then declared files grouped by shared relation, and a refusal
   names the relation it lost (#9953, `docs/changelog/2026-11-07-a-window-migration-names-the-lock-it-needs.md`).
   An unparseable `@locks` value is refused before the run waits.
2. **Queue.** Merge through the protected PR. `apply-merged-migration.yml`
   refuses the file as QUEUED (nothing sent). Queued means on main and not in
   `schema_migrations`; there is no queue table.
3. **Install.** The admitted 03:30 run's `window-migrations` job runs
   `scripts/ci/install-window-migrations.mjs`: one transaction and one attempt
   per file through `scripts/ci/apply-recorded-migration.mjs --maintenance-window`,
   oldest version first, with the break-window override reason recorded in
   `ca_break_window_migration_overrides`, 1 s `lock_timeout`, 5 s statements,
   an 8 s budget asserted before COMMIT, started only while the freeze is
   confirmed with at least `START_RESERVE_SECONDS` left, and a quiet-moment
   wait before each lock (`QUIET_HOLDER_AGE_MS`). Immediately before a file that
   declares `-- @locks:`, one statement that re-confirms the freeze terminates
   only postgres-family sessions left idle in transaction (at least
   `IDLE_HOLDER_MIN_IDLE_MS`) holding a conflicting lock on a declared relation,
   recording each in `ca_window_install_terminations`; never an active query,
   a superuser, a Supabase role or pg_cron, and still one attempt.
   The job does not need the engine detector to succeed: when the release
   controls changed during the reservation the engine keeps serving, and the
   `window_source` step still names protected main at the cutoff for the
   installer (missed on 2026-11-10 and 2026-11-11; pinned by
   `tests/a-window-migration-does-not-wait-on-engine-release-controls.law.test.ts`).
4. **Read the verdict.** The run summary names each file: installed, SKIPPED
   (refused, rolled back, still queued) or UNKNOWN. Exit 0 all installed or
   nothing queued; 1 at least one refused; 3 UNKNOWN. Native proof:
   `scripts/ci/test-maintenance-window-migrations.sh` in
   `maintenance-window-migrations.yml`.
5. **A skipped file.** Fix the cause on main (it stays queued). Because order is
   no longer guaranteed across days, a window file that depends on an earlier
   window file asserts its prerequisite itself and fails loudly if it is absent.
6. **Ordinary migrations** (no window declaration) install minutes after merge
   through `apply-merged-migration.yml` (dispatch `apply-merged-migration` with
   `{migration}`), once, from merged bytes; ALREADY-APPLIED for a version
   production holds. Never from a branch or the MCP (`CLAUDE.md` section 2 rule 11).

## 7. Rollback and emergencies

### 7.1 What the transaction does on its own

- Refuses to start the cutover without the certificate, the Backup status, the
  rollback proof and 285 s remaining (section 4.6).
- On any failure after preparation: aborts the seal, restores the previously
  sealed desired state through `engine-supervisor.sh` inside the 135 s reserve,
  releases the lock, and lets the break thaw on time. The previous engine is
  then serving; `/health.releaseSha` says which.
- After the window (`BREAK_END_EPOCH` passed): recovery may only restore sealed
  desired state, never prepare or cut over a candidate, for at most
  `NON_BREAK_RECOVERY_MAX_SECONDS` = 300 s (line 105).
- A withdrawal of a waiting (not yet mutating) transaction exists as the
  receiver's `withdraw-waiting-release` job; it never touches a running engine.
- A rollback drill against the protected floors runs through
  `.github/workflows/engine-rollback-drill.yml` on Backup-style evidence, never
  against live play.

### 7.2 What an agent may trigger

- Reattach the observer (4.9).
- Re-run a failed GitHub job that released nothing:
  `env -u GH_TOKEN -u GITHUB_TOKEN gh run rerun <id> --failed`.
- For an original seal whose automatic event was lost, check the Backup queue,
  original sealed result and current serving instance first. Deliver the original
  receipt to the same Backup verifier using its dedicated recovery event. Use the
  original result file read through the scoped observer. The event has no gameplay
  or engine deployment receiver. Duplicate events reuse the first Backup run for
  the original seal. A failed existing run needs investigation before recovery.

  ```sh
  jq -ec '
    select(.result == "sealed") | {event_type:"refresh-sealed-engine-backup",
      client_payload:{engine_sha:.sha,release_run_key:.runId,
        gameplay_receipt:({runId,sha,result,instanceId,startedAt,
          completionRuntime:{instanceId:.completionRuntime.instanceId}} | tojson)}}' "$sealed_result" |
    gh api --method POST "repos/$repo/dispatches" --input -
  ```

- For a Backup-only forced refresh after proving the sealed SHA is serving:

  ```sh
  served=$(curl -fsS https://engine.smarter.poker/health | jq -er .releaseSha) &&
    [ "$served" = "$sha" ] &&
    gh workflow run backup-engine.yml -R "$repo" --ref main -f sha="$sha" -f refresh=true
  ```

- Nothing that restarts, replaces or reconfigures the live engine.

### 7.3 The degraded-engine emergency, exactly

`recovery_window_reason` (transaction line 2031) names `engine-degraded` only
when live `/health` shows `liveness == "dead"`, `wholeFleetStalled == true`, or
`tournamentManagersQuarantined >= RECOVERY_QUARANTINED_MANAGERS`. That is the
whole definition; a request deadline, a missed window, a red run or a slow
queue is not one (`CLAUDE.md` section 13). Since the owner direction of
2026-11-06 that reason cannot admit a replacement outside 04:00-04:05: the
receiver's `daily_release` step admits only the 03:30-03:50 preparation (or the
recorded November 7 owner window), the host's `daily_cutover_clock` is checked
again at line 4563, and `stage-engine-release.yml` offers nothing outside the
daily preparation. A degraded engine during the day is therefore an incident
to diagnose and fix at the root (section 10.11), with the container's own
`unless-stopped` restart policy and the host supervisor as the only recovery
levers, and the fix ships at the next 04:00 with its own certificate. Evidence
to record before calling anything degraded: the exact `/health` body with its
timestamp, `dealableTableCount`, `stalledTableCount`, the leader heartbeat age
(`engine-release-database-proof.py`), and the engine log lines around it.

## 8. Read-only tools

| Question                                                  | Command                                                                                                                                                                                                                          |
| --------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| What is serving right now?                                | `curl -fsS https://engine.smarter.poker/health \| jq '{releaseSha,instanceId,liveness,maintenance}'`                                                                                                                             |
| Is this SHA certified?                                    | `gh api repos/$repo/commits/<sha>/statuses?per_page=100 --jq '[.[]\|select(.context=="backup-engine/certified")][0]'`                                                                                                            |
| Which SHA would tonight offer?                            | Walk `gh api "repos/$repo/commits?sha=main&per_page=60" --jq '.[].sha'` and take the first with `success` (what `stage-engine-release.yml` step `certified` does)                                                                |
| Did today's preparation run, and who owned it?            | `gh run list --workflow stage-engine-release.yml -L 10`, then `gh run view <id> --log \| grep "Daily preparation"`                                                                                                               |
| What did the receiver do?                                 | `gh run view <id> --json jobs --jq '.jobs[]\|{name,conclusion}'`; `gh run view <id> --log-failed`                                                                                                                                |
| Why did a job fail when the log host is blocked?          | Run the same `gh` command in the host terminal (`AGENT-PLAYBOOK.md`); a log you could not read is UNKNOWN                                                                                                                        |
| Which window files are queued?                            | `grep -l "@install-window: daily-maintenance" supabase/migrations/*.sql`, minus versions present in `schema_migrations` (read through `execute_sql`)                                                                             |
| Is an engine release in flight (hold migration installs)? | `node scripts/ci/engine-release-in-flight.mjs` (advisory only: JSON `inFlight` true/false, `null` with exit 2 when GitHub is unreadable, which counts as in flight; it gates nothing)                                            |
| Is a migration installed?                                 | `SELECT version, name FROM supabase_migrations.schema_migrations WHERE version = '<v>'` through `execute_sql` (never `list_migrations`, section 2 rule 8)                                                                        |
| Is the platform frozen right now?                         | `SELECT public.fn_platform_frozen()` and `SELECT * FROM public.engine_maintenance_break` through `execute_sql`                                                                                                                   |
| What is the PR's real check state?                        | `node scripts/ci/pr-status.mjs <n>` (exit 3 UNKNOWN)                                                                                                                                                                             |
| Which checks will my tree trigger?                        | `node scripts/ci/execution-preview.mjs --working-tree`                                                                                                                                                                           |
| Is my clone current?                                      | `bash scripts/check-checkout-freshness.sh`                                                                                                                                                                                       |
| What will tonight's 04:00 do, and why?                    | `node scripts/ops/release-plan.mjs --summary` (exit 0 READY/NOTHING_OWED, 1 NOT_READY, 3 UNKNOWN); `evening-release-plan.yml` runs it at 20:00 Chicago and on dispatch, read-only, and goes red for NOT_READY or UNKNOWN (#9958) |

The owner and token facts behind these commands: the repository is under
`Smarter-Software-PIQ`; the exported `GH_TOKEN` reads and pushes but cannot
merge or rerun, so merge and rerun with `env -u GH_TOKEN -u GITHUB_TOKEN gh ...`
(measured 2026-11-06, `PUBLISHING.md`). Re-check in one call before routing
around either claim (`CLAUDE.md` 10.86).

## 9. Proposed, not built

Each item was deferred for the reason given. None is authority to build it;
each needs its own PR, law and changelog.

1. **Park rather than cancel unused boards before the window.** Today every
   club accrues about 12 cancelled tournaments, 12 closed tables and 12
   receipts per day from boards that the 03:00 Spin and Sit and Go stop and the
   04:00 window never let start (`server/src/maintenance/dailyWindow.ts`).
   Parking the board and resuming it at 06:00 would remove that residue.
   Deferred: it changes the lifecycle every tournament spawner and the database
   policy row share (`smarter_private.daily_window_policy`, owner rule of
   2026-11-03), so it needs its own measured design, law and changelog rather
   than a line in this document.
2. **Break-aware termination of a lock blocker during the confirmed freeze.**
   The 2026-11-07 refusal was a 1 s lock timeout behind pg_cron readers that
   run through the break (`docs/changelog/2026-11-07-release-window-resilience.md`).
   Cancelling a reader's transaction inside the confirmed freeze would let the
   install proceed. Deferred: `fn_ca_writer_lock_sentinel` already cancels
   blockers on a 15 s rule, and a second canceller is the shape of a repair loop
   (`CLAUDE.md` 10.12) until the specific jobs are shown to be safe to cancel.
3. **Pre-warming the image on the production host.** Verified built: the
   receiver's `prepare` step runs `server/scripts/build-engine-image.sh` on the
   production host before the window and `server/scripts/prewarm-engine-image.sh`
   loads it, and the transaction re-checks with `validate_candidate_image` and
   `prewarm_candidate_image` (lines 3028, 3033). Not pre-warmed: the node
   process itself (module load, snapshot rebuild of every table, the first
   Monte Carlo sample). A warm-standby process on the production host is the
   remaining idea. Deferred: two engines on one host contend for the single
   core the Monte Carlo already saturates (`CLAUDE.md` section 2).
4. **Boot-time reduction under database degradation.** Five to eight minute
   boots have been measured while the database was degraded
   (`engine-release-transaction.sh` header above line 52); the reserve
   arithmetic is sized for a healthy database. Deferred: needs a measured
   profile of the boot's database reads before any change to the 150/135 split,
   and `tests/the-break-clocks-agree.law.test.ts` pins every surface.
5. **A second standby host.** Backup is one host and serializes every
   certification (about 45 minutes each). Superseding stale push runs (#9906)
   removed most of the queue; a second host would let a certification and a
   post-seal refresh run at once. Deferred: cost, a second pinned host key and
   egress lock, and no measured day yet where the single host was the limit
   after #9906.

### Explicit finite owner selection

A separately protected, currently open owner order can use the existing Stage
workflow with `request_engine_release=true`, its exact `owner_window_id`, and
`request_database_break=false` on `main`. Only the protected pinned
`nov7-owner` validator admits this branch; arbitrary, old or expired orders
fail. This does not change the daily election or grant authority from a chat.
The release owner must first verify the actual public notice and required lead.

This branch freezes the Stage SHA as control and selects the newest qualified
protected ancestor with identical release-control inputs and the same pinned
owner floor and order. Unrelated later main commits do not discard valid
qualification; changed release controls require new evidence. The candidate's
exact Backup, schema freshness, both-direction rollback rehearsal, four engine
qualification shards and immutable images must already qualify at the original
Stage run's creation time. The original
single-attempt `owner-engine-selection-<owner_window_id>` artifact contains
`daily-selection.json`; the existing signal passes its run ID to the existing
receiver. The receiver verifies the archive digest, exact original successful
selection job, cutoff, owner identity and still-open protected admission before
handoff. Missing or changed evidence keeps the current engine serving. The
host's one-use predecessor, actual notice, custody, freeze, proof, rollback and
thaw checks remain mandatory. Do not dispatch the receiver directly.

An open owner window tells its release owner; it never starts itself (owner
order 2026-11-09). `.github/workflows/owner-window-ready.yml` runs
`scripts/ci/owner-window-ready.py` on protected pushes and successful push
Backup or prequalification completions. When the window is open, the served
client has carried the booked notice for at least twenty minutes, 420 s still fit
before the window closes, the protected owner admission passes, a candidate has
complete current evidence, no release of this window is serving and no owner
selection or receiver is running, it opens or comments on the GitHub issue
`Owner Window <owner_window_id> Is Ready To Start`, once per window and
evidence. It holds no `actions: write` and dispatches, retries and cancels
nothing (`tests/an-open-owner-window-only-notifies-its-owner.law.test.ts`). The
release owner then starts the selection above by hand.

### Capped satellite awards: schema before compatible engine

Follow the capped satellite compatibility section in `PUBLISHING.md` for migration
`20261108154158_capped_frozen_satellite_cohort_awards.sql`. Install and verify its
three declared live function postimages through the protected migration route
before selecting the compatible engine. The old executor refuses attached capped
remainders without payment; the successor retains the original terminal request
and generation. After the usual exact certificate, daily activation and seal,
read the affected event's canonical settlement and table completion. Preserve an
unknown or committed outcome across rollback; never replay its financial effects.

Schema changes under `supabase/migrations/**` trigger both existing Backup and engine prequalification push workflows on protected main. A migration-only push retains its exact SHA when the latest server commit is older; changed migration inputs require full Backup certification and the existing schema-refresh decision. Later client-only changes can use that earlier physical certificate and exact prequalification when the selector's current schema, controls and serving-predecessor checks still pass. No new schedule or client-only qualification trigger is introduced.

### Comparing the original Backup copy with installed production schema

Follow the Backup installed schema evidence procedure in `PUBLISHING.md`. The normal export requires matching captures around its dump, then binds the original manifest to the dump hash. The normal restore verifies actual required function bodies through `server/standby/schema-evidence.py` before marking the copy valid. Existing copies without verified evidence refresh through the maintained Backup workflow. The certificate artifact retains `schema-evidence.json`; its hash is recorded in the certificate's database evidence.

At admission, use the configured production database connection for a fresh `capture` and compare it with that original retained manifest. This checks installed versions and names as well as definitions, including a body change at the same migration version. A Git commit timestamp or a historical successful status cannot substitute for this comparison.

### Finite PLO Lightning lifecycle witness

After the lifecycle migration is installed and the certified engine is sealed
and fully thawed, dispatch `run-plo-lightning-lifecycle-proof` through the existing
Post-Deploy E2E workflow with client payload `{"engine_sha":"FULL_SERVING_SHA"}`.
This is an explicit finite verification, never a release action. The fixed 1/2
PLO game must be empty in feeder mode with ON10/OFF4 and heads-up enabled.
The job creates reserved player/cashier accounts, uses normal cashier funding,
actual pre-play disclosure/consent and player controls, and normal cash-out.
It records individual arrivals, the 5–15 minute startup and eight minutes of
continued gameplay after departure. Read its result and owned balance cleanup
separately; unknown financial intents retain identities for authoritative
readback instead of another purchase or transfer. Only result JSON and public
screenshots are uploaded, never private account files. It does not retire the
house club or its tables. A refusal or missing evidence is not a live pass.

For an interrupted PLO witness whose funding is reconciled but owned account
retirement failed, the same explicit event accepts `cleanup_run_id` beside
`engine_sha`. It retrieves that exact protected original run artifact, verifies
its binding and authoritative closed cash-out. It resumes normal owned wallet
claim-back with the original or stable operation key, verifies its ledger and
zero balance, then invokes the guarded retirement owner. It never creates a
new purchase or repeats an unknown financial intent under a new key. Read `cleanup-only`
separately from live gameplay acceptance; unknown money remains retained.

### Read-only EngineReleaseFailed triage, inspection, and sanctioned claim

When an `EngineReleaseFailed` incident handoff arrives, do not run ad-hoc local `psql` calls or touch `.env` credentials. Use the manual-only `.github/workflows/triage-engine-release-incident.yml` workflow on `main`:

- **Triage live health vs. target SHA (read-only, no DB secret):**
  `gh workflow run triage-engine-release-incident.yml --ref main -f operation=triage -f target_sha=<40-char-sha>`
- **Inspect incident row and recent observations/events (read-only, `ci-main` DB secret):**
  `gh workflow run triage-engine-release-incident.yml --ref main -f operation=inspect -f incident_id=<uuid>`
- **Claim incident via `smarter_private.fn_claim_reliability_incident`:**
  `gh workflow run triage-engine-release-incident.yml --ref main -f operation=claim -f incident_id=<uuid> -f agent_session=<session> -f branch=<branch> -f pull_request=<pr> -f ttl_hours=4`
- **Resolve an engine-alerts incident by its original episode (the only sanctioned manual resolve):**
  `gh workflow run triage-engine-release-incident.yml --ref main -f operation=resolve -f incident_id=<uuid> -f agent_session=<session> -f resolution_note='<why, with evidence>'`
  It appends one resolved `engine_alerts` row per open firing member through `public.fn_record_engine_alerts`, copying the firing row's exact alertname, component, fingerprint, startsAt and `labels.engine_alert_episode_id`, then reads back the intake disposition and fails unless each member resolved (`scripts/ci/resolve-engine-alert-episode.mjs`). It refuses another source family, a closed incident, an incident with no open firing member, and a member with no producer episode (rows raised before 2026-11-21). Never `UPDATE` an `engine_alerts` or `operational_alert_events` row to close an incident, and never insert a resolve by hand: a row without the firing row's episode is recorded `resolved_not_of_this_episode` and resolves nothing (incident 484c4cee).

## 9. Cutover Preflight, Acceleration, Canary & Hardening Guide For Future Agents (2026-11-28)

This section summarizes the shift-left CI guards, 8-shard prequalification, Backup Engine loop hardening, cutover-time safety helpers, and non-negotiable invariants introduced across PRs `#12238`-`#12385` (full forensic records and live proofs live in `docs/ops/cutover-fix-verification-and-hardening.md` and `docs/hardening/2026-11-21-dedicated-cutover-hardening.md`).

### 9.1 Shift-Left Pre-Merge Guards (Run Locally Before Push)

Every guard below runs automatically in PR CI (`ci.yml`, `window-migrations-install-before-merge.yml`, `wire-protocol-compat.yml`) and can be invoked directly from an SSD2 worktree:

- **N-1 migration backward-compatibility (`scripts/ci/check-migration-n-minus-1-compat.mjs`):**
  Scans changed ordinary and `-- @install-window: daily-maintenance` migrations (including PL/pgSQL `DO` headers and dynamic `EXECUTE` / `EXECUTE format(...)` SQL) for destructive DDL (`DROP TABLE`, `DROP COLUMN`, `ALTER COLUMN ... TYPE`, `DROP FUNCTION`/`PROCEDURE`/`ROUTINE`, `RENAME`, or `ADD COLUMN ... NOT NULL` without `DEFAULT`/`GENERATED`) still referenced by `server/src/` or `src/`. Use expand-and-contract DDL or an explicit lexed `-- @n-minus-1-safe: <reason (>= 10 chars)>` waiver when provably safe.
  - Local check: `node scripts/ci/check-migration-n-minus-1-compat.mjs --base origin/main`
- **Client-engine wire-protocol compatibility (`scripts/ci/check-wire-protocol-compat.mjs`):**
  Wired in `wire-protocol-compat.yml`. Scans shared WebSocket message/event unions and RPC names between `server/src/` and `src/` against `--base origin/main`, checking chronological overload arity in `supabase/migrations/` before failing retired outbound `supabase.rpc()` calls. Additive changes pass cleanly; breaking removals or renames fail with exit `1` (unreadable base exits `3`).
  - Local check: `node scripts/ci/check-wire-protocol-compat.mjs --base origin/main`
- **Server test determinism ratchet (`scripts/ci/check-server-test-determinism.mjs`):**
  Wired in `ci.yml` (`Invariant guards (parallel)`). Refuses unpinned `Date.now()` and `Math.random()` calls in `server/src/` tests (lexing template `${...}` expressions and regexes accurately) unless explicitly mocked/pinned (`vi.useFakeTimers()`, `vi.spyOn(Date, 'now')`, etc.) or documented with `// @determinism-exempt: <reason>`. Pre-existing debt is frozen in `scripts/ci/server-test-determinism-baseline.json` (zero allowance for new files; baseline may only shrink).
  - Local check: `node scripts/ci/check-server-test-determinism.mjs`
- **Cutover CI budgets & Docker context hygiene (`scripts/ci/check-cutover-ci-budgets.mjs`):**
  Wired in `ci.yml`. Enforces positive-glob `server/.dockerignore`, `<= 90 MiB` total / `<= 8 MiB` single-file `server/` Docker build context with zero leaked test/fixture files, mega-benchmark split budgets (`HoldemPersonaReplayVsMain*.test.ts` >= 4 files; `HorseV54RiverBluff*.test.ts` >= 3 files), and a 2,000-line ceiling on new `server/src/` test files.
  - Local check: `node scripts/ci/check-cutover-ci-budgets.mjs`
- **Production `server/Dockerfile` + native addon smoke (`scripts/ci/server-dockerfile-smoke.sh`):**
  Wired as `server_dockerfile_smoke` in `ci.yml` (gated under `Server Engine (typecheck + tests)`). Builds the exact production `server/Dockerfile` and runs an offline `--network=none` container probe proving compiled ESM output, `public_hist215_wtl.node`, `legacy-census.node`, `GIT_COMMIT_SHA`, and `/app/release-evidence`.
  - Local check (requires Docker): `bash scripts/ci/server-dockerfile-smoke.sh`
- **Row-scale hot-table `EXPLAIN` rehearsal (`scripts/ci/rehearse-window-queue.sh` & `scripts/ci/window-queue-rehearsal.mjs`):**
  Wired in `window-migrations-install-before-merge.yml`. Captures non-sensitive production table cardinality (`pg_stat_user_tables` + `pg_class`), seeds `pg_class.reltuples`/`relpages` via `REHEARSAL_ADMIN_PSQL` (`supabase_admin`, failing closed if `seed-stats` fails), and runs rolled-back `EXPLAIN (FORMAT JSON)` per changed migration (including same-migration preceding DDL, `INSERT`, and PL/pgSQL blocks) to refuse unindexed `Seq Scan`s on hot tables (`hand_history`, `chip_ledger`, `diamonds_ledger`, `table_seats`, `tournaments`, `est_rows >= 50000`). Complemented by `scripts/ci/migration-cost-shape.mjs` (unbounded watcher/high-timeout install probe refusal) and `scripts/ci/migration-pre-lock-wait.mjs` (pre-`BEGIN` read-only `pg_locks` backoff in `scripts/ci/apply-recorded-migration.mjs`).
  - Local check (with rehearsal PG17 container env set): `REHEARSAL_ADMIN_PSQL="<admin-url>" bash scripts/ci/rehearse-window-queue.sh`

### 9.2 8-Shard Prequalification & Backup Engine Loop Hardening

- **8-Shard Lockstep Prequalification (`engine-release-prequalification.yml` & `ci.yml`):**
  Both workflows run shards `1/8` through `8/8` in exact lockstep (`tests/the-pull-request-builds-what-ships.law.test.ts`), with `RetainedHistoricalCheckpointQualification.test.ts` placed on Shard 7 (fastest shard), `legacyCensusNativeQualification.test.ts` run alone on Shard 5 before the sharded run (pull-request CI: Shard 2; it holds a 30-second production deadline and must not share cores with other test workers), and mega-benchmarks split across sibling files (`HoldemPersonaReplayVsMain*.test.ts`, `HorseV54RiverBluff*.test.ts`).
  After all 8 `qualify` shards and `prestage` pass on `main`, job `prequalification` (`Retire superseded prequalification runs`) performs a 1-file sparse checkout of `scripts/ci/retire-superseded-prequalification.mjs` (least-privilege `actions: write`, `continue-on-error: true`) and cancels strictly older ancestor prequalification runs verified by `git merge-base --is-ancestor`. `scripts/ci/read-engine-prequalification.py` requires all 8 shards and `prestage` to conclude `success`, while treating non-fatal `retire` conclusions (`success`, `neutral`, `skipped`) safely so a cleanup hiccup never blocks a qualified commit.
- **O37 / O37b Prequal-Aware Step-Down & Loop Prevention (`backup-engine.yml`, `scripts/release/step-down-past-held-migration.py`, `scripts/ci/select-daily-engine.py`):**
  - **O37 / O37b:** `plan` refuses to retarget onto a prequal-failed `head` (`SKIPPED RETARGET`, trust-parity checked against `read-engine-prequalification.py`); `due` steps past held migrations and prequal-failed commits via `step-down-past-held-migration.py`, verifies live `rehearsedServingSha == live_serving` before declaring O10 `ALREADY CERTIFIED`, and yields mid-soak (`YIELDED_OBSOLETE: prequalification_failed`, propagating `outputs.yielded` to `keep-serving-outcome`).
  - **FM2:** Keep-serving runs (`workflow_dispatch` with `after_cycle` and empty `inputs.sha`) honor O7 `held=1` deferral and hand back the Backup host cleanly (`deferred=1`, no status written) when no selectable fallback exists below a held migration.
  - **FM3:** Non-freeze nightly `schedule` runs (`FREEZE_BASELINE != 1`) participate in pre-lease `SUPERSEDED` (`turn`), in-place `late_retarget`, mid-soak O1/O35 `YIELDED_OBSOLETE` (`certify`), and same-day terminal-verdict skip (`copy_day == today && contents_due == false`), so delayed crons never starve fresher push runs.
  - **FM4:** Deterministic `standby-engine certify` failures record `; installed migrations <12> serving <12> proj <12>` (`<= 140` chars) so `due` short-circuits identical-input duplicate soaks (stepping down via O37 or releasing cleanly with `deferred=1`, while retrying normally on `error`, input drift, unreadable APIs, or explicit manual `workflow_dispatch`). Stage's keep-serving dispatch in `stage-engine-release.yml` passes `refresh=false` so `due` refreshes only when `contents_due == true`.
  - **FM5 / FM6:** `scripts/ci/select-daily-engine.py` checks the cited run's live status for `pending` certificates and reports `Backup certificate is stale-pending (run <id> completed without verdict)` when the run already finished without a verdict; `scripts/release/next-candidate-after-cycle.py` classifies `refusedCandidates` newest-first so older orphaned `pending` entries never mask a newer failure.
- **A Build Is Rehearsed On A Fit Copy (2026-12-01, `scripts/release/copy-age.py`, `server/standby/standby-engine.sh`):**
  - **Stale copy:** when a certification will really run and the Backup copy is older than 90 minutes, the `due` step restores it first (`STALE COPY: ...`). An hours-old copy deals no hand in the 300 s a rehearsal allows and was twice read as a failed build (`from_never_dealt`).
  - **Spent copy:** any refused certificate marks the copy spent, so the next build is judged on a fresh copy. A slow table captured in one copy refused two builds in a row on 2026-12-01.
  - **Reading a refusal:** before calling a build bad, compare its engine files with the serving build (`git diff --name-only <serving> <sha> -- server`) and check whether every slow hand in `handGapCheck.breaches[].worstHands` is on one table. Identical engine files plus one table means the copy, not the build.
  - **One GitHub 5xx:** `scripts/ci/read-engine-prequalification.py` retries a 5xx inside the call. If a receiver job still fails before releasing anything, re-run it under 7.2.
- **Backup Host Reclaim, Telemetry & Safe Snapshot Rollback (`server/standby/standby-engine.sh`, `server/standby/standby-trials.sh`, `server/standby/qualify-tournament-freeze-fixes.py`):**
  - **3rd-SHA Fallback Pinning:** `backup-engine.yml` passes `BACKUP_FALLBACK_SHA` (newest certified ancestor excluding candidate and serving SHA) into `standby-engine certify`, so `reclaim_backup_disk` preserves serving, candidate, and fallback images while pruning old qualification runs (`prune_backup_qualifications`) and capping Docker builder storage.
  - **Swap DB-Connection & Clock-Skew Telemetry:** `certified_player_swap` records `swapPeakDbConnections` (warn `> 80`, fail `> 120` or post-swap leak `> 25`) with an `EXIT INT TERM` cleanup trap, and `check_host_clock_skew` records `clockSkewCheck` (`chronyc` / `timedatectl` with `NTPSynchronized`, `Leap: 3`, and multi-unit `Offset:` parsing, warn `>= 250ms`).
  - **Safe CoW Snapshot Restore:** `cmd_restore_snapshot` retains `$old_pgdata` until `docker start` and `wait_db_ready 60` succeed, restoring `$old_pgdata` before falling back on boot failure; `cmd_snapshot_copy` rotates atomically through `$snap_dir.prev.$$`.

### 9.3 Cutover-Time Safety Helpers & Read-Only Invocations

All cutover safety tools are fail-closed (`exit 3` on unreadable input per `CLAUDE.md` 10.86), perform zero mutations in read-only mode, and never add timers or crons:

- **T-15m Read-Only Host Posture Pre-Flight (`scripts/release/check-host-posture.sh`):**
  Wired in `auto-deploy-hetzner.yml` before `:58` notice/swap (fails closed whenever `.ok != true` or exit code is non-zero). Uses only fail-closed SSH aliases `ca-engine` / `ca-backup` (never raw IPs, never retries refused SSH) or `--local`.
  - Read-only Mac invocation: `bash scripts/release/check-host-posture.sh --host ca-engine --warn-inode-pct 70 --max-inode-pct 85 --docker-log-rotation warn`
- **T-15m Pre-Freeze Offline Container Boot Smoke (`auto-deploy-hetzner.yml` step `offline_boot_smoke`):**
  Runs right after `prepare` and `host_posture` (before `floor` and any player maintenance notice) over `$HSSH` using a bounded `30s` `docker run --rm --name "club-arena-boot-smoke-$RUN_KEY" --network=none --read-only --memory=512m --pids-limit=128 -e UV_THREADPOOL_SIZE=2 --entrypoint node "$PREPARED_IMAGE_REF"` with an `EXIT` container cleanup trap and `cleanup_local_credentials` temp-file cleanup. Verifies Node runtime boot on `ca-engine`, `package.json` parse, `dist/index.js` existence and `--check` parse, and required native `.node` addons (`public_hist215_wtl.node`, `legacy-census.node`), failing closed before intake if either addon is missing or fails `dlopen`/ABI loading.
- **Per-Table Freeze-Drain Histogram (`server/scripts/engine-release-transaction.sh`, `freeze_drain_histogram_observe` line 3925):**
  Strictly additive, fail-open telemetry gated to `[T-4m, T+6m]` around scheduled/recovery windows (or when a histogram state file already exists). Tracks each table seen holding `cards_in_air > 0` across real `MaintenanceBreak.ts` phases (`last_hand`, `counting_down`), preserves open blockers as `drained: false` when an uncertified break ends, resets state across multi-break retries, and emits one structured JSON line (`[engine-release-transaction] freezeDrainHistogram: {...}`) with `totalTablesTracked`, `totalDrainSeconds`, `timedOut`, `p50DrainSeconds`, `p95DrainSeconds`, `maxDrainSeconds`, `remainingBlockers`, and `topSlowest` (top-5 slowest tables sorted descending by `drainSeconds`) on clean drain or timeout without ever blocking or delaying a swap. `auto-deploy-hetzner.yml` step `freeze_drain_summary` surfaces a concise Markdown summary line (`p50`/`p95`/`max` drain seconds, sample count, and remaining blocker count) fail-open into `GITHUB_STEP_SUMMARY`.
- **`:45` Pre-Cutover Snapshot & Baseline Diff (`scripts/release/post-cutover-baseline-diff.py`):**
  `auto-deploy-hetzner.yml` captures `:45` `/health` before the swap (artifact `pre-cutover-health-<run_id>-<run_attempt>`), diffs immediately post-seal with `--warmup-mode` (when supported by `post-cutover-baseline-diff.py`), and `post-cutover-receipt.yml` diffs again at `:15` in full steady-state mode without `--warmup-mode` (`exit 0` healthy, `exit 1` hard SLO breach, `exit 2` regression warning, `exit 3` unreadable).
  - Read-only local invocation: `python3 -B scripts/release/post-cutover-baseline-diff.py --pre <pre-health.json> --post <post-health.json> --format markdown`
- **120s Post-Swap Live Canary & Immediate Canary-Recovery Rollback (`scripts/release/post-swap-canary.py`):**
  Runs strictly inside `auto-deploy-hetzner.yml` right after leadership adoption and thaw (default 120s window, 15s interval), verifying `running`, `releaseSha`, `liveness == 'ok'`, `stalledTableCount == 0`, `blockedSettlementCount == 0`, `tournamentManagersQuarantined == 0`, `settlementStatus == 'ok'`, `wholeFleetStalled == false`, and active post-thaw `dealRate.handsInWindow`. On confirmed hard SLO breach (`exit 1`), triggers deterministic rollback through `server/scripts/install-engine-drill.sh` (`--mode rollback --canary-recovery`) -> `server/scripts/install-engine-intake.sh`, where `DRILL_MODE=rollback` in `server/scripts/engine-release-transaction.sh` gets `ROLLBACK_MAX_RUNTIME_SECONDS=14400` (4h budget > 3h inter-break gap), verifies `$RELEASE_SEAL attest-committed-sha` (keeping `owner-stop-engine-replacement`), reads schedule policy from `$CONTROL_SHA`, cleans up `$RB_STAGE` on `EXIT`, and marks `canary_passed=false` before `record-receipt` and alerts. Under explicit owner authorization (2026-11-28, chat `80b1b9da-cdfb-48db-a1ae-34129477d4aa`), `canary_recovery_guard_check` (line 3077) admits an immediate sub-5-minute recovery break ONLY when ALL fail-closed guards pass: `DRILL_MODE=rollback` with `CANARY_RECOVERY=1` (rejected immediately for forward releases and `rollforward`), currently-running release sealed within 900s, target `$SHA` equals the exact immediately-prior sealed SHA in `engine-release-audit.jsonl` and passes `attest-committed-sha`, and no `owner-stop-engine-replacement`. When admitted, the engine announces the full safe cutover protocol (>=120s player notice, hand completion, table freeze, swap back to `$SHA`, independent verification, and thaw) and records `canary_recovery=immediate` with seal age and prior SHA in logs and the drill receipt; otherwise it falls back cleanly to the next scheduled `:00` break.
  - Read-only short smoke invocation: `python3 -B scripts/release/post-swap-canary.py --url https://engine.smarter.poker/health --expected-sha <40-hex-sha> --duration-seconds 30 --interval-seconds 15`
- **Bounded Release-Owned Inode & Host Hygiene (`server/scripts/retain-engine-images.sh`):**
  `server/scripts/install-engine-intake.sh` (unsandboxed root, before the intake unit starts) creates `/etc/systemd/journald.conf.d` (`install -d -m 0755`); the sandboxed `server/scripts/install-engine-supervisor.sh` makes no unguarded write outside its intake unit's `ReadWritePaths` (its journald attempt is best-effort since #12632) (`tests/a-sandboxed-release-unit-writes-only-inside-its-sandbox.law.test.ts`, incident b5780288) and installs a mutable drop-in `/etc/systemd/system/club-arena-engine-release-v1@.service.d/hygiene-write-paths.conf` (`[Service]` / `ReadWritePaths=/etc/systemd/system -/etc/systemd/journald.conf.d`) beside the frozen v1 release template so `ProtectSystem=full` does not block host hygiene while keeping the frozen template byte-identical. Before exact-tag engine image retention, `retain-engine-images.sh` safely removes ancient (`>7d` default via `ENGINE_SCALE_CONTAINER_MAX_AGE_SECONDS`, `status=exited`, `State.Running == false`, never `--force`) `ca-native-scale-*` qualification containers (never touching running containers or `club-arena-engine*`) so abandoned scale-fixture images are unpinned cleanly, and retires orphaned `.lease` files under `ENGINE_RELEASE_IMAGE_LEASE_ROOT` whose run has a terminal `engine-release-results/<key>.json` and no active systemd unit (or >7d old with no live container/unit) so leaked historical `club-arena-engine:*` tags are unpinned safely. After exact-tag engine image retention (preserving sealed, running, active-leased, and 5 rollback tags) and non-fatal batched stale `club-arena-prestage:*` pruning, prunes subdirectories older than 1440 minutes (24h) under `CONTROL_STAGING_ROOT` (gating `collect_active_refs` over `INTAKE_REQUESTS_ROOT` and `ENGINE_RELEASE_REQUEST_ROOT` so a request only pins staging when its `club-arena-engine-intake-v1@<key>` / `club-arena-engine-release-v1@<key>` / `club-arena-engine-legacy-reconciliation-v1@<key>` systemd unit is active/activating OR it lacks a terminal `engine-release-results/<key>.json` and is younger than 24h, failing closed to `<24h` when systemd cannot be queried) and `BUILD_CONTEXTS_ROOT` plus stale (>24h) `.*.freeze-drain-histogram.*.json` dotfiles under `ENGINE_RELEASE_REQUEST_ROOT`, runs best-effort bounded `docker builder prune --force --filter until=168h --max-used-space 10GB` (logging stderr non-fatally on failure; never `docker system prune`), retires completed stale per-run `@<digits>-<digits>` systemd regular unit files and explicit systemd mask symlinks (`-> /dev/null`, refusing symlinks to any other target) under `/etc/systemd/system/` (only when proven inactive via `systemctl` and terminal or >7d old, never touching templates or companion units, followed by one bounded `systemctl daemon-reload` when any are removed, and emitting a non-fatal `WARN` whenever `SYSTEMD_UNIT_DIR` is not writable), enforces an idempotent `journald` disk cap (`/etc/systemd/journald.conf.d/90-club-arena-retention.conf` with `SystemMaxUse=1G` and `MaxRetentionSec=14day`, emitting a non-fatal `WARN` whenever `JOURNALD_CONF_DIR` is not writable) plus non-fatal `journalctl --vacuum-size=1G`, writes a daily non-fatal backup snapshot of `engine-release-audit.jsonl` and `engine-release-seal.json` with SHA-256 checksums under `/var/lib/club-arena/audit-backups/` (retaining the last 14 daily copies, surfaced fail-open in `auto-deploy-hetzner.yml` step `audit_backup_summary`), never deletes `horse-decisions`, `hvh-preserve-*`, `restoration-archive-*`, `engine-image-leases`, `engine-intake-requests`, or `audit-backups` directories, and logs reclaimed counts plus `df -ih /` root inode usage.
- **Safe Bad-Commit Draft-Revert Helper (`scripts/release/draft-revert-bad-commit.py`):**
  Dry-run by default (`--dry-run`, zero repository mutations; never pushes or merges). Verifies confirmed failed `engine-release-prequalification.yml` or refused `backup-engine.yml` evidence with secret-redacted log tails and emits an exact SSD2 worktree revert plan and draft PR body naming unblocked commits above the bad commit.
  - Read-only invocation: `python3 -B scripts/release/draft-revert-bad-commit.py --sha <40-hex-sha> --repo Smarter-Software-PIQ/Smarter-Poker-Club-Arena`

### 9.4 Hard Invariants Future Agents MUST NEVER Break

1. **Never carve sub-exclusions under `/server`, `/supabase`, `/scripts/ci`, or `/tests` in `server/standby/qualify-tournament-freeze-fixes.py`'s `DOCKERIGNORE_EXCLUDES`.** Runtime modules import `server/src/benchmark/` and read `server/release-evidence/`, and native PG17 qualification probes resolve fixtures under `scripts/ci/` and `tests/` dynamically (FM1 incidents `46135124209` and `46148552900`). Enforced by bidirectional prefix bans and static path checks in `server/standby/test_qualify_tournament_freeze_fixes.py`.
2. **Never bypass `CONTROL_INPUTS` merge-window discipline.** Merge PRs touching any `CONTROL_INPUTS` path (classified by `scripts/ci/release-control-paths.mjs` / `scripts/ci/read-engine-prequalification.py`, enforced by `tests/a-release-control-change-merges-only-after-a-cycle.law.test.ts`) ONLY inside the `[S + 10 m, S + 27 m)` post-seal merge window. Keep non-control PRs (including docs, standby helpers, and shift-left guards) strictly free of `CONTROL_INPUTS` (`releaseControlChanges` = `[]`) so active Backup certificates stay selectable.
3. **Always complete the 6-step Owner Standing Order close-out checklist in `docs/ops/cutover-fix-verification-and-hardening.md`** before reporting any release-route fix done: (1) independent line-by-line read and bug/wiring audit; (2) failing-first regression tests on unmodified `origin/main`; (3) full law harness (`tests/the-runbook-names-what-it-cites.law.test.ts`, `tests/every-guard-has-a-reader.law.test.ts`, `tests/a-release-control-change-merges-only-after-a-cycle.law.test.ts`, and affected law/operations suites); (4) push ONLY via `scripts/agent-push.sh`; (5) verify the first live proof directly from the real production run log; and (6) record the fix in both `docs/ops/cutover-fix-verification-and-hardening.md` and `docs/hardening/2026-11-21-dedicated-cutover-hardening.md`, including the 6-step procedure and pointer in every handoff prompt.
