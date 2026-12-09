# tests/a-satellite-pays-its-place-and-left-over-at-the-bust.law.test.ts

Dan, 2026-12-08, satellite 414b178c: a bust in a satellite whose award plan is
frozen records the player's true finishing place at the bust commit, ranked by
the satellite settlement's own rule so the settlement never changes it, and a
bust on the plan's left over place is paid that left over in the same commit,
once, through `fn_ca_satellite_pay_left_over_locked`, the door the settlement
also calls. The settlement admits exactly that prepaid obligation, payout and
prize cache, refuses a left over paid to anyone else, writes one critical
`financial_alerts` row (`satellite.hand_dealt_after_seats`) when a hand started
after the field reached the seats, and still settles. Seat and left over
winners get one `tournament_cash` notice each (`notice_key`), delivered by the
existing notification to push mirror. Behaviour is proved on a schema-only copy
of production by the rehearsal verify query named in the test.
