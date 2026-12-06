# 2026-12-05 Hetzner right-size: what we pay for, what it does, what was cut

Owner order, Dan, 2026-12-05 17:46 Chicago: "DON'T FORGET TO ALSO REDUCE THE
SIZE AND COST OF HETZNER AS WELL. WE SHOULD BE REDUCING THE COST AND BILL
THERE AS WELL IF WE HAVE SIGNIFICANTLY LESS GAMES RUNNING...?"

Since December 3-4 horse-only cash tables fell from about 40 at peak to 2-8,
cash hands from about 57K/day to about 10K/day and Spins from about 107/day
to 30-40/day. Tournaments are unchanged and are now most of the engine's work.

## Inventory (Hetzner Cloud project `Smarter-Poker`, 13956822, read 2026-12-05 ~23:50 UTC)

No Robot (dedicated) servers, no volumes, load balancers, floating IPs,
buckets or storage boxes, and no Hetzner backups enabled on any server. Ten
servers, 20 primary IPs (one IPv4 and one IPv6 per server), two firewalls,
one network, and four forensic snapshots from the August 16 compromise
(19 GB together, about $0.38/month at $0.0199/GB). Month-to-date usage on
December 5 was $157.97. Prices are the console's list prices, excluding VAT.

| server (id)                                 | type  | vCPU / RAM / disk    | where | $/mo   | what it does                                                   |
| ------------------------------------------- | ----- | -------------------- | ----- | ------ | -------------------------------------------------------------- |
| club-arena-engine (132435945)               | CCX43 | 16 ded / 64 GB / 360 | ash   | 329.49 | engine-01: the poker engine, monitoring                        |
| club-arena-engine-standby (174735766)       | CCX33 | 8 ded / 32 GB / 240  | ash   | 165.99 | isolated Backup engine, release certification                  |
| estate-ci-1 (164260920)                     | CPX31 | 4 / 8 GB / 160       | ash   | 73.49  | `ca-static.smarter.poker` static origin (Caddy)                |
| estate-ci-eu-1 (164504876)                  | CPX42 | 8 / 16 GB / 320      | fsn   | 81.99  | retired Club Arena CI runner box                               |
| estate-ci-eu-2 (164504877)                  | CPX42 | 8 / 16 GB / 320      | fsn   | 81.99  | retired World Hub CI runner box                                |
| reels-transcode-worker-20261006 (168974582) | CPX21 | 3 / 4 GB / 80        | ash   | 37.49  | World Hub reels transcode worker (canonical)                   |
| reels-transcode-worker (128782737)          | CPX21 | 3 / 4 GB / 80        | ash   | 37.49  | compromised Aug 16, powered off "for forensics" (still billed) |
| club-arena-turn (163829527)                 | CPX11 | 2 / 2 GB / 40        | ash   | 20.49  | TURN server                                                    |
| openclaw-dispatcher (127861894)             | CX23  | 2 / 4 GB / 40        | fsn   | 6.49   | Open Claw cron dispatcher                                      |
| workers-dispatcher (127930016)              | CX23  | 2 / 4 GB / 40        | fsn   | 6.49   | World Hub cron/HEVC workers                                    |
| **total servers**                           |       |                      |       | 841.40 |                                                                |

## Measured utilisation (Hetzner console graphs, 30 days and 1 week)

CPU is in Hetzner's unit, 100% = one vCPU.

- **engine-01 (CCX43, 16 cores).** 30-day series, 3.6-hour buckets: before
  December 2 the daily average ran 150-500% and the highest bucket 800%;
  December 4-5 the daily average is 112-155% and the highest bucket 260-290%.
  One-week series, 50-minute buckets: the highest bucket fell from 597-671%
  (Nov 29 - Dec 3) to 480% (Dec 4) and 407% (Dec 5). Disk writes fell from
  about 25 MB/s to about 8 MB/s on December 2 and stayed there. `/health` at
  23:54 UTC: release `d93b41ee`, 58 active tables, 53 hands in flight,
  equity governor off (scale 1), horse decision queue depth 0, last compute
  about 5 ms, 0 expired jobs; engine RSS 9.2 GB with 51.9 GB of the host's
  64 GB available.
- **Backup standby (CCX33).** 30-day daily average 25-193%, highest bucket
  418%; it certifies every release, so it is in use.
- **estate-ci-1 (CPX31).** Daily average 1-10%, highest bucket 52%; about
  0.3-1 MB/s out (the static origin).
- **estate-ci-eu-1 and estate-ci-eu-2 (CPX42).** 1-2% of one core and no
  measurable network traffic for 30 days, while both repositories ran CI
  every day. Club Arena workflows name GitHub-hosted images, and the World
  Hub's `vars.CI_RUNNER` jobs completed on hosted runners (its latest `main`
  check runs were all complete, none queued). Nothing in either repository's
  workflows or scripts references either box.

## What can and cannot be resized in place

Hetzner Cloud can only move a server to a smaller type if the disk was never
grown, and never to a type with a smaller disk.

- engine-01 was taken to CCX43 **with** the disk upgrade on 2026-10-17
  (338 GB visible on the host), so CCX43 is now its floor. CCX33 (8 dedicated,
  32 GB, 240 GB, $165.99) would fit the measured load (highest 50-minute
  bucket 4.8 cores since December 4, RSS 9 GB), but getting there means a new
  server, not a rescale. See "Planned, not done" below.
- The Backup standby was created as CCX33 (240 GB native), its floor. It
  stays one size below production, as it has been since it was built.
- estate-ci-1 is a CPX31 with its native 160 GB disk; CPX31 is its floor in
  Ashburn.
- The TURN server (CPX11) and the dispatchers (CX23) are already on the
  smallest type in their family and location.

## Done on 2026-12-05 (00:00-00:15 UTC on December 6)

1. `estate-ci-eu-1` (164504876) and `estate-ci-eu-2` (164504877): shut down,
   snapshotted (`estate-ci-eu-1-1796515194`, 117.02 GB, and
   `estate-ci-eu-2-1796515211`, 102.36 GB) and deleted together with their
   primary IPs. Saves $163.98/month; the two snapshots cost about $4.37/month
   at $0.0199/GB and can be deleted once nobody needs them.
2. `reels-transcode-worker` (128782737, the host compromised on August 16 and
   powered off since): a fresh image of its final disk
   (`forensic-2026-12-05-reels-transcode-worker-128782737-final-disk-before-delete`,
   3.87 GB) was taken next to the August 16 forensic image, its delete
   protection was lifted, and the server and its primary IPs were deleted. A
   powered-off Hetzner server is billed in full; the snapshot keeps the
   evidence for about $0.08/month. Saves $37.49/month. The World Hub already
   treats this host as dead (`scripts/yt-transcode-worker/DEPLOY.md`,
   `__tests__/yt-worker-release-safety.test.mjs`), so nothing points at it.

Gross saving **$201.47/month** of $841.40 in servers (24%); net of the new
snapshots about **$197/month**. The project now holds seven servers.

No production host was powered off, rescaled or touched: the engine, the
Backup, the TURN server, the static origin, the transcode worker and the two
dispatchers kept running throughout. After the deletions `/health` read
status `ok`, release `d93b41ee`, 61 active tables, 13 active tournaments,
57 hands in flight, 0 stalled tables, 0 failing tournament resumes, and
`smarter.poker/hub/club-arena/build-info.json` served `a30ab7b0` from the
origin.

## Planned, not done: engine-01 from CCX43 to CCX33 (saves $163.50/month)

This needs a new host, so it is an engine migration, not a five-minute
rescale, and it does not fit a single maintenance break:

1. Confirm the engine host's disk use is under about 180 GB (240 GB less
   headroom for the horse decision journal shards and Docker images) through
   a read-only workflow.
2. Create a CCX33 in `ash`, provision it as the engine is provisioned (same
   image, firewall, Docker, monitoring stack from `infra/monitoring/`),
   run it as a Backup-style certified candidate.
3. In a booked owner engine window: drain, freeze, stop the engine on
   engine-01, power it off, move the primary IPv4 5.161.252.33 (and the IPv6)
   to the new server (Hetzner allows reassigning a primary IP between
   powered-off servers in one location, so DNS and the pinned host key
   question are the only other changes), start, seal, thaw.
4. Keep engine-01 powered off for a day as the rollback, then delete it.

The horse decision lane sizes itself to the core count (8 workers on 16
cores); on 8 cores it will run fewer workers, which the queue depth (0) and
compute time (about 5 ms) at today's load allow, but the next tournament
peak (the Nightly 20K) should be watched on the candidate before the move.
estate-ci-1 (static origin, CPX31 at about 5% of one core) could likewise
move to a new CPX11 ($20.49) for a further $53/month, with the same
new-host-and-move-the-IP route.
