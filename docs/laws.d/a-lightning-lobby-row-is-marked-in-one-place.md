# tests/a-lightning-lobby-row-is-marked-in-one-place.law.test.tsx

The member lobby marks a live Lightning cash row in one place (src/components/lobby/lobbyLightningMarker.ts); every production spec finds it through tests/e2e/support/lightningLobbyRows.ts, and an empty list is a recorded non-verdict only when a cash_games read proves no game is in Lightning mode (since #12640 a pool runs only while a person is in it).
