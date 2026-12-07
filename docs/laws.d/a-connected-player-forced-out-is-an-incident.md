# tests/a-connected-player-forced-out-is-an-incident.law.test.ts

A player whose app is still connected when the timeout ladder force-sits them out opens a client_health reliability incident at that instant (fn_ca_player_timeout_signal, service_role only, never scheduled, no horse filter), it resolves when they sit back in, and the record's Timeout Report RPC applies the roster access rule.
