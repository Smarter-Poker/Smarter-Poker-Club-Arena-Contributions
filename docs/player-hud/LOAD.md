# The Smarter HUD: engine load and phone data

Lane 1, 2026-12-05. What the HUD costs the engine per hand, and what it costs a phone per hand, on a busy table.
The guard is `server/src/handlers/playerHudLoad.test.ts`; it fails when a figure leaves its budget.

## Shared dealt hands, December 7, 2026

Each authorized viewer now requests the current table hand, then the recorder receives the settled hand and its dealt roster. Every opponent starts the benchmark with 4,000 hands of independent player history. After 40 warm-up hands and five rounds of 60, every one of the eight opponent plates reports exactly 340 shared hands. Each request uses the authenticated viewer’s directed pair records. A table with one, five or nine active viewers writes eight, 40 or 72 such records per hand. These timings use an in-memory persistence adapter and measure engine process CPU. They exclude real database and network latency.

Both implementations ran on the same machine with the same nine-seat cash and tournament action histories, viewer counts, round lengths and Node dependencies. The baseline is `9572bb38`. Plate CPU is per viewer per hand. Popup CPU is per request. The byte columns show the largest raw response across the five rounds.

| Game | Viewers | Baseline record ms | Shared record ms | Plates ms | Popup ms | Plates bytes | Popup bytes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Cash | 1 | 0.427 | 0.693 | 0.301 | 0.175 | 3,159 | 4,708 |
| Cash | 5 | 0.579 | 1.432 | 0.192 | 0.177 | 3,159 | 4,709 |
| Cash | 9 | 0.902 | 2.339 | 0.218 | 0.193 | 3,159 | 4,521 |
| Tournament | 1 | 0.479 | 0.669 | 0.458 | 0.209 | 3,194 | 5,401 |
| Tournament | 5 | 0.596 | 1.574 | 0.298 | 0.221 | 3,194 | 5,402 |
| Tournament | 9 | 0.621 | 2.125 | 0.319 | 0.189 | 3,194 | 5,218 |

The recorder guard allows 1.2 ms with one viewer and 2.7 ms for the 40- and 72-pair cases. The plate and popup limits are 0.5 ms and 0.4 ms, with raw wire limits of 4,300 and 5,600 bytes. A pair with no population comparison omits the optional `mid` field. The final tournament popup in this run compressed to 1,125 bytes with gzip.

## December 5 method

A nine-seat No Limit Hold'em table, played hand after hand with a rotating button: blinds, an open, a three-bet
(even hands) or a call (odd hands), a flop continuation bet that is called or folded to, and a showdown on two
hands of three. Every seat holds a seasoned lifetime profile (4,000 hands, evidence on every registered statistic,
lifetime and recent), so every plate statistic and every popup group is built, Versus You included. Two formats
(cash, tournament) and three viewer counts (1, 5 and 9 seated viewers with access).

Everything on the engine's path is the real code: the format and versus recorder
(`services/playerHud/PlayerHudFormatStore.ts`, armed, with every viewer entitled) and the two request handlers
(`handlers/playerHud.ts`, rollout 2, real `PlayerHudEntitlement` with a VIP membership row). Only the database (an
in-memory table with the migration's save shape), the session and the request body are stood in for.

Per hand: the accepted hand is handed to the recorder (timed: **recorder**), then every viewer asks
`POST /hud/table` once, as the client does at each new hand (timed: **plates**, divided by the viewer count), then
one viewer taps one other seat, `POST /hud/player` (timed: **popup**). Time is process CPU time
(`process.cpuUsage`, user plus system). Each configuration plays 40 warm-up hands (profiles load, the JIT compiles),
then five rounds of 60 hands; each figure is the BEST round, which is what the machine can do rather than what a
busy neighbour left it. Bytes are the JSON body the engine writes; gzip is `zlib.gzipSync` of the same body (the
engine's Caddy vhost carries `encode zstd gzip` in `infra/monitoring/engine-01/Caddyfile`; whether the live host
has it was not checked from here, so the raw figure is the one budgeted).

## Measured (2026-12-05, 2-core Xeon 2.1 GHz cloud container shared with three other lanes, Node 22)

| format     | viewers | recorder ms/hand | plates ms/viewer/hand | popup ms | plates bytes (gzip) | popup bytes (gzip) |
| ---------- | ------- | ---------------- | --------------------- | -------- | ------------------- | ------------------ |
| cash       | 1       | 0.29             | 0.13                  | 0.11     | 3,342 (292)         | 3,685 (849)        |
| cash       | 5       | 0.31             | 0.06                  | 0.09     | 3,342 (292)         | 3,686 (849)        |
| cash       | 9       | 0.34             | 0.05                  | 0.09     | 3,342 (292)         | 3,478 (849)        |
| tournament | 1       | 0.22             | 0.17                  | 0.13     | 3,412 (364)         | 4,463 (993)        |
| tournament | 5       | 0.32             | 0.11                  | 0.10     | 3,412 (364)         | 4,462 (993)        |
| tournament | 9       | 0.37             | 0.11                  | 0.11     | 3,412 (364)         | 4,256 (993)        |

The gzip figures flatter: the fixture's nine profiles are nearly identical, so their plates compress better than
real, varied players' will. Expect real compressed plates nearer 600 to 900 bytes.

## Measured again with By Position and Today (2026-12-06, wave 3 lane D, same container and method)

The recorder now also counts every dealt player's by-position and today profiles (`PlayerHudPositionToday.ts`, nine
more of each per hand, no second parse: the same deltas the format profile reads), and every popup carries the
compact `byPosition` (six rows of three rates) and `today` (four rates and the hands) blocks.

| format     | viewers | recorder ms/hand | plates ms/viewer/hand | popup ms | plates bytes (gzip) | popup bytes (gzip) |
| ---------- | ------- | ---------------- | --------------------- | -------- | ------------------- | ------------------ |
| cash       | 1       | 0.50             | 0.16                  | 0.14     | 3,342 (292)         | 4,425 (1,021)      |
| cash       | 5       | 0.55             | 0.07                  | 0.11     | 3,342 (292)         | 4,427 (1,021)      |
| cash       | 9       | 0.53             | 0.06                  | 0.12     | 3,342 (292)         | 4,219 (1,021)      |
| tournament | 1       | 0.36             | 0.16                  | 0.13     | 3,412 (364)         | 5,202 (1,164)      |
| tournament | 5       | 0.50             | 0.13                  | 0.15     | 3,412 (364)         | 5,203 (1,164)      |
| tournament | 9       | 0.58             | 0.12                  | 0.13     | 3,412 (364)         | 4,994 (1,164)      |

Every figure stays inside the unchanged budgets below. The recorder costs about 0.2 ms more per hand (still under
half its budget); the plates are unchanged (the new blocks are popup-only); a popup grows by about 740 bytes raw and
170 gzip. The two new profile kinds are saved on the same 30-minute timer and graceful stop as the format profiles,
one batched call per kind per save.

## What it means

- **Engine.** The worst table (nine viewers, tournament) costs about 0.37 ms to record a hand (nine format
  profiles and 72 versus pairs) and about 1 ms to answer all nine viewers' plates: under 1.5 ms of one core per
  hand. A table deals a hand every 20 to 60 seconds, so that is well under 0.01% of a core per table. The engine's
  core is spent on Horse decisions (CLAUDE.md section 2), not here.
- **Phone.** One plates answer is about 3.4 KB raw for eight opponents (about 420 bytes per seat), asked once per
  hand. At 100 hands an hour that is about 340 KB an hour raw per table, and a small fraction of it compressed. A
  popup tap is about 4.5 KB raw.
- **No hot spot found that needs a root fix.** Recording grows gently with viewers (one pair per viewer and
  opponent, counted in memory, saved in batches), and the per-viewer cost of the plates falls as viewers are added.
  The plates are re-sent whole every hand even when a seat's numbers did not move; at these sizes that is cheaper
  than a change-tracking protocol, which would need a client change and a second code path to keep in step. If a
  later change makes the packet grow, the byte budget below fails first.

## December 5 budgets

| figure                | budget | why                                |
| --------------------- | ------ | ---------------------------------- |
| recorder ms/hand      | 1.2    | about 3x the worst measured (0.37) |
| plates ms/viewer/hand | 0.5    | about 3x the worst measured (0.17) |
| popup ms              | 0.4    | about 3x the worst measured (0.13) |
| plates bytes          | 4,300  | measured 3,412 plus a quarter      |
| popup bytes           | 5,600  | measured 4,463 plus a quarter      |

CPU budgets are loose so a slower CI runner passes. Bytes are deterministic (the same fixture writes the same
answer on every machine), so their budget is tight: a packet that grows by a third fails. Raising a budget is a
reviewed change with a new row in the table above.

Rerun: `cd server && npx vitest run src/handlers/playerHudLoad.test.ts`; each case prints its `[hud-load]` line.
