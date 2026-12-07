# 2026-12-07 - a guaranteed MTT nobody entered is held through late registration (built, switched OFF)

Owner order (2026-12-06): far fewer horse-only hands, to cut database load. This is the version of
`2026-12-07-a-guaranteed-mtt-nobody-entered-is-not-dealt.md` that keeps the players that one would have lost. It
ships switched off and changes nothing until the setting below is published as 2.

## Why the first version stayed off

Cancelling at the start (value 1) takes events away from real players. Measured on production, 21 days to
2026-12-07, completed ordinary paid guaranteed MTTs: 460 events, 54 had a person (24 different people). In 44 of
those 54 the first person entered after the start, through late registration (22 different people, on average
38 minutes after the start). Value 1 would have cancelled all 44 before they arrived: about two events a day.

## What value 2 does

For an ordinary paid guaranteed MTT (same scope and exemptions as value 1):

1. Before the start: unchanged. Horses pre-register, the lobby is today's, and a person who enters before the
   start gets the normal event at the normal time with its guarantee covered.
2. At the start with entrants and no person among them: the event is not dealt and not cancelled. It stays
   REGISTERING, open to enter, with its horse field and its guarantee as advertised. The engine records the hold
   on the board once (`public.tournament_demand_holds`).
3. A person enters during the hold: the roster is read fresh at most every 15 seconds, so the event is offered
   to the normal start authority within 15 seconds and deals as any start does (seating the field takes the
   usual seconds). It starts fresh: level 1, a full starting stack for everyone, and `started_at` is the real
   start, so late registration, rebuys and the add-on run their normal length from that moment.
4. The hold closes with no person: one `atomic_cancel_tournament`, the same path value 1 uses. Every entry is
   refunded in full, a horse exactly as a person, the event's banks close at zero, no hand was dealt and no
   guarantee is owed.
5. Anything it cannot tell starts the event as today: an unreadable roster (four reads in a row), unreadable
   entry terms, a hold the board would not record, a refused cancel, an unredeemed ticket or satellite seat.

### How long the hold lasts (`guaranteedMttHoldCloseMs`)

Late registration is closed by the event's level cap (`late_reg_levels`, or `rebuy_levels` when that is not
set) and, where set, by `late_reg_mins`; whichever comes first. The hold closes at:

- the advertised start, plus
- the sum of the first `late_reg_levels` entries of the event's own blind ladder (or `late_reg_mins` if that is
  shorter, or the only one set), plus
- five minutes for every synchronized :55 break that level clock would have crossed (events with
  `synchronized_breaks`), plus
- the add-on break (`addon_break_minutes`) for an add-on event, plus
- a fixed 10 minute grace,

and never more than 3 hours after the start (the database refuses a hold longer than 4). The breaks, add-on and
grace are there because a running event's door stays open through them: in the same 21 days six people entered
between 1.2 and 17.4 minutes after the bare ladder window, four of them as the first person in the event. With
breaks and add-on counted the largest gap left was 6.4 minutes, so the grace is 10. Holding longer costs
nothing, because no hand is dealt. An event with no late registration at all is cancelled at its start, as
value 1 does. Measured windows: 55 to 96 minutes of levels.

### Checked against the rest of the tournament

- Payout and guarantee: the horse field stays entered through the hold, so the pool and the overlay cover are
  exactly what they would have been. Nothing in payout, refund or statistic code reads the rule.
- Rebuy and add-on windows: both run from the real start (`started_at` and the level clock), so they are whole.
- Synchronized :55 breaks: unchanged; a started event takes them as any running event does.
- Satellites and tickets: an event with a satellite seat or an unredeemed ticket is never held or cancelled.
- Recurring schedule: `start_time` is never moved, so the next occurrence is spawned from its own slot as today.
- Multi-day events: excluded (`is_multi_day` or `total_days` other than 1 start as today).
- Table balancing: the event starts through the normal start authority with its whole field, as today.
- Unregistering: the database already refuses an unregister at or after the advertised start, so a person who
  enters during a hold stays entered; one who left before the start leaves a held event.

## The monitors: "held for a person" is a recorded state, not a wider threshold

Migration `20261207163937_a_guaranteed_mtt_held_for_a_person_is_not_a_late_start.sql`. Three readings counted any
entered MTT still registering after its start as a failure: `fn_tournament_metrics` (alert
`TournamentNeverStarted`, start + 10 minutes), `fn_tournament_launch_lateness_metrics` (alert `MttStartedLate`,
240 seconds) and `fn_ca_launch_health` (15 minutes). Each now measures from
`fn_ca_tournament_demand_start(id, start_time)`: the advertised start, or for a held event the end of its hold
(the release, never later than the recorded close). Every threshold is unchanged, the alert rule files are
unchanged, and an event with no hold row reads exactly as before.

- Held and open: not overdue, not late, not red; listed under `held_for_demand` in `fn_ca_launch_health`.
- Released and not dealt within the same thresholds: pages as an on-time event does.
- Hold closed and the event still registering (the cancel did not land): pages, counted from the close.
- The database bounds a hold: only a registering, undealt MTT at or past its start, a close inside 4 hours, the
  first record and the first release win, service_role only, no foreign key, no lock on `tournaments`.

Native proof (35 checks, the three readings installed as production holds them, then the migration file
itself): `scripts/ci/test-demand-hold-launch-health-postgres.py`, run by CI shard 2.

## The switch

| Setting                                       | Values                                             | Compiled |
| --------------------------------------------- | -------------------------------------------------- | -------- |
| `tournamentSupply.guaranteedMttWaitsForHuman` | 0 off, 1 cancel at the start, 2 hold (this change) | 0 (OFF)  |

With 0 the block in the start gate is not entered: no extra read, no write, no hold, and a late start books its
advertised start exactly as today (`aGuaranteedMttNobodyEnteredIsHeldThroughLateRegistration.test.ts`, "values
0 and 1 are unchanged"). Value 1 is byte-for-byte the 2026-12-07 rule.

To switch it on (nothing in this change publishes anything):

1. Preconditions. (a) The migration above is installed:
   `SELECT to_regclass('public.tournament_demand_holds') IS NOT NULL;`. Without it the engine cannot record a
   hold and starts every event as today, so nothing is saved. (b) The serving engine carries this code: an engine
   that registers this key with a maximum of 1 refuses a settings version holding 2 and keeps its last good one.
   Check `https://engine.smarter.poker/health` names a release that contains this change.
2. A publish replaces the whole settings object (a key left out returns to its compiled default). Read what is
   published now, `SELECT public.fn_ca_engine_runtime_settings_current();`, save its `settings` object to a
   file and set `"tournamentSupply.guaranteedMttWaitsForHuman": 2`.
3. From `server/`: `npx tsx scripts/runtime-settings-publish.ts --check settings.json`, then
   `npx tsx scripts/runtime-settings-publish.ts --sql settings.json --note "<why>"` for the reviewed migration
   route (or `--publish settings.json --note "<why>" --actor "<who>"`). Engines read it within 30 seconds.

To switch it off or undo it: publish the same object with the key at 0 or left out, or
`npx tsx scripts/runtime-settings-publish.ts --rollback <previous version> --note "<why>" --actor "<who>"`.
An event already cancelled stays cancelled. An event held at that moment is started at once as a late start
(its `started_at` is the advertised start, as every late start's is today; the level cap, which is what closes
late registration on these events, still runs from level 1). The migration can stay installed: with the setting
at 0 or 1 the hold table stays empty and the three readings answer as they do today.

## Expected saving (production, read 2026-12-07, last 7 days of `hand_history`)

| Ordinary paid guaranteed MTTs (in scope) | Events / 7 days | Hands a day |
| ---------------------------------------- | --------------- | ----------- |
| All                                      | 153             | 15,833      |
| No person ever entered                   | 138             | 14,415      |
| First person entered after the start     | about 15        | 1,145       |

- Value 2 removes the 14,415 hands a day of the events nobody enters, and the horse-only stretch before the
  first person arrives in the others. Value 1 removes those plus the rest of the 1,145, by cancelling events
  22 real people played.
- Not touched by either value (exempt): free entry events 22,133 hands a day (1,523 of them in events nobody
  entered), owner-exempt names (Nightly 20K, 40 Chip Freezeouts, Sunday) 14,152 a day (9,705 in events nobody
  entered), satellites 8,778 a day over that week (rule A has cancelled empty ones at their start since
  2026-12-07), events with no guarantee 230 a day.
- People: none lose an event. The 22 people who first entered after the start would find the same event open,
  and when they enter it starts for them at level 1 with a full stack instead of dropping them into a field
  already 38 minutes in on average. It then runs its whole length from that moment, so it ends later than the
  advertised schedule implied, and a person who wanted to join a game already deep in its levels starts at
  level 1 instead.

## What is left, said plainly

- The lobby shows a held event with the labels it already has for a registering event past its start
  ("Starting Soon", "Start Pending"), with its guarantee and its entrants, and Register works. It does not yet
  say that entering starts it. That is a client change (wording and a design review) and is not in this change.
- A person whose registration commits between the cancel's fresh read and its row locks at the close is
  refunded in full and sees the event cancelled. The window is one request long, once per event, at the close.
- If the engine is down for a whole hold, a person who entered waits until it is back; the readings page from
  the hold's close (and the engine-down alerts page at once).
- Horse late arrivals for a started event are planned from the advertised start, so a held event that starts
  late receives its late horse entries over a shorter stretch. The overlay cover and closing rescue read the
  real door and are unchanged.
- Hold rows are kept (about 20 a day, a few hundred bytes each). Nothing prunes them and nothing needs to.
- `server` type-check and the whole suite run in CI; locally the targeted files and the native proof were run.

Law: `server/src/services/aGuaranteedMttNobodyEnteredIsHeld.law.test.ts`
(`docs/laws.d/server-src-services-aGuaranteedMttNobodyEnteredIsHeld.md`).
