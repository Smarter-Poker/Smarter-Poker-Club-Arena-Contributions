# Guaranteed MTTs nobody entered are now held for people (2026-12-08)

Migration `20261208001619` publishes the engine runtime setting
`tournamentSupply.guaranteedMttWaitsForHuman = 2`. Every other setting in
the active version is carried unchanged, and the migration refuses if any
other key would change.

## What players see

An ordinary paid guaranteed MTT whose start time arrives with only horses
entered is no longer dealt to an empty room of horses. It stays in the lobby,
open to enter, for exactly as long as its late registration would have been
open. When a person enters, it starts fresh at level 1 with full stacks and the
normal late registration, rebuys and add-on, and the guarantee is honoured. If
nobody enters before that period closes, the event is cancelled and every entry
is refunded in full, horses exactly as people (CLAUDE.md 10.5).

Exempt and unchanged: free events, Nightly 20K, 40 Chip Freezeouts, Sunday
events, pinned events, satellites, Spins, Sit & Gos, events without a
guarantee, multi-day events, and any event someone holds a seat or ticket for.

The full design, the proofs and the 21-day check are in
[the build changelog](2026-12-07-a-guaranteed-mtt-nobody-entered-is-held-through-late-registration.md).

## Why value 2 and not 1

Value 1 cancels at the start. Over 21 days, 44 of the 54 in-scope events a
person played were first entered after the start, during late registration.
Value 2 loses none of them; the closest call was 3.6 minutes before the
period closed.

## Expected effect

About 14,400 fewer horse-only hands a day
(7-day production read). The cost watch in the daily digest and
`tournament_demand_holds` show it.

## Order

The engine that understands value 2 (PR #12887) must be serving before this
merges: an engine that does not know the value refuses the whole settings
version and keeps its last good one. This file merged only after the serving
engine's revision contained #12887.

## Undo

Publish the active settings with the key at 0 or 1, or roll back to the
previous version with `fn_ca_engine_runtime_settings_rollback`. See
[COST-PROGRAMME-UNDO.md](../COST-PROGRAMME-UNDO.md).
