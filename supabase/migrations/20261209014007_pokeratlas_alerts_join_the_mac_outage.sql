-- 20261209014007_pokeratlas_alerts_join_the_mac_outage.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- POKERATLAS ALERTS JOIN THE MAC OUTAGE (2026-12-09).
--
-- 20261208225116 (a host outage is one incident) left PokerAtlas off
-- smarter_private.reliability_producer_hosts because the PokerAtlas scraper
-- was about to move off the Mac Studio. That move did not happen: PokerAtlas
-- sits behind Cloudflare, only the Mac's real browser session gets through,
-- and the move was stopped before any change (no second host, no retired
-- LaunchAgent). The scraper still runs only as the Mac LaunchAgent
-- com.smarter-poker.pokeratlas-daemon.
--
-- So the 2026-12-07 shape is still live: the Mac goes silent, and the
-- PokerAtlas alerts open their own incidents beside the host outage. Two
-- producers report it:
--   * local.pokeratlas-runtime: the Mac runtime's own LocalScraperRuntimeFailure;
--   * workers.scraper-watchdog: runs on the workers VM, but its only source is
--     pokeratlas (src/routes/scraper-watchdog.ts: for source of ['pokeratlas']),
--     so its ScraperStale/ScraperDead alerts are the Mac being down, read from
--     outside. On 2026-12-07 it raised one stale and three dead alerts for the
--     seven-hour Mac outage.
-- Both join the open ops-mac-studio outage incident while the Mac's heartbeat
-- is missing; with the Mac up nothing changes (reliability_apply_signal,
-- unchanged here). If PokerAtlas ever moves, or the watchdog gains a source
-- that does not run on the Mac, these rows are deleted in that change; the
-- law test pins the reason so the two cannot drift silently.
--
-- Data only: two rows. No function changes, no money, no table locks beyond
-- this small private table, nothing scheduled.
--
-- @live-proof: (SELECT count(*) FROM smarter_private.reliability_producer_hosts WHERE host = 'ops-mac-studio' AND source IN ('local.pokeratlas-runtime', 'workers.scraper-watchdog')) = 2

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $pre$ BEGIN
  IF to_regclass('smarter_private.reliability_producer_hosts') IS NULL THEN
    RAISE EXCEPTION 'POKERATLAS_HOST_PREREQUISITE smarter_private.reliability_producer_hosts (20261208225116) is not installed';
  END IF;
END $pre$;

INSERT INTO smarter_private.reliability_producer_hosts (source, host, runs_there) VALUES
  ('local.pokeratlas-runtime', 'ops-mac-studio',
   'LaunchAgent com.smarter-poker.pokeratlas-daemon on the Mac Studio (World Hub scripts/pokeratlas-live-daemon.py); the only PokerAtlas writer'),
  ('workers.scraper-watchdog', 'ops-mac-studio',
   'Runs on the workers VM but watches only pokeratlas freshness, and PokerAtlas is scraped only on the Mac Studio, so its alerts are the Mac being down')
ON CONFLICT (source) DO UPDATE SET host = EXCLUDED.host, runs_there = EXCLUDED.runs_there;

DO $post$ BEGIN
  IF (SELECT count(*) FROM smarter_private.reliability_producer_hosts
       WHERE host = 'ops-mac-studio' AND source IN ('local.pokeratlas-runtime', 'workers.scraper-watchdog')) <> 2 THEN
    RAISE EXCEPTION 'POKERATLAS_HOST_POSTIMAGE rows not present';
  END IF;
END $post$;

COMMIT;
