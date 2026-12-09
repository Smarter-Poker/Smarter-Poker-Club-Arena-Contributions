# PokerAtlas Alerts Join The Mac Outage (2026-12-09)

`20261208225116` made a host outage one incident and listed the producers that
run on the Mac Studio, leaving PokerAtlas out because the scraper was about to
move to another host. The move was stopped before any change: PokerAtlas sits
behind Cloudflare, plain requests are refused from every network, only the
Mac's real browser session gets through, and the permission system refused
running that browser from new infrastructure. The scraper still runs only as
the Mac LaunchAgent `com.smarter-poker.pokeratlas-daemon`.

So `20261209014007` maps both PokerAtlas producers to `ops-mac-studio`:

- `local.pokeratlas-runtime`, the Mac runtime's own failure alerts;
- `workers.scraper-watchdog`, which runs on the workers VM but watches only
  pokeratlas, so its stale and dead alerts are the Mac being down. On
  2026-12-07 it raised one stale and three dead alerts for one Mac outage.

While the Mac's heartbeat is missing, their new firing alerts join the Mac
outage incident; with the Mac up nothing changes. Data only, two rows.

Pinned by `tests/pokeratlas-alerts-join-the-mac-outage.law.test.ts`: the two
rows, data only, the watchdog's single source quoted, and no PokerAtlas writer
anywhere but the Mac.
