# tests/pokeratlas-alerts-join-the-mac-outage.law.test.ts

2026-12-09: the PokerAtlas scraper runs only on the Mac Studio (the move off it was stopped), so both PokerAtlas alert producers (local.pokeratlas-runtime and the workers scraper watchdog, whose only source is pokeratlas) are mapped to the Mac in smarter_private.reliability_producer_hosts and a Mac outage stays one incident; the mapping is pinned to its reason.
