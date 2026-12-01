# tests/player-record-automatic-refreshes-wait-for-the-floor.law.test.tsx

Dan, 2026-10-25 and 2026-11-29: the player record and Player Statistics (part of Player Management) refresh automatically at most once every 180 seconds and never while the tab is hidden: every `record_changed`, channel rejoin, focus, online, visibilitychange and access recheck goes through the one floored refresh in src/lib/flooredRefresh.ts, a read that signals arrived during is applied and gets one follow-up, and only a real access change re-checks at once with one cheap one-day read.
