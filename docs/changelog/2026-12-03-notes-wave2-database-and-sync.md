# Player notes, wave 2: history, cross-device delete, derived kind (2026-12-03)

Branch `agent/notesdb/notes-wave2`, the database lane of the player-notes
wave 2 build. One migration, one client hook, one verify query.

## What was built

### Migration `20261203213645_player_notes_keep_their_history_and_tell_other_devices_when_.sql`

One file, one transaction, ordinary install (no maintenance window).

- `public.player_note_revisions (id, note_id, user_id, target_user_id, notes,
tags, color_label, saved_at)`. One row per saved change of the text, tags or
  colour of an online note, written by the trigger
  `player_notes_history_and_removals`. The newest row is the note as it
  stands. A `last_seen_at` stamp, an `updated_at` touch or a save that changes
  nothing writes no row. Owner-only SELECT for `authenticated`; no client
  INSERT, UPDATE or DELETE grant or policy; nothing for `anon`.
- `public.player_note_removals (user_id, target_user_id, removed_at)`, primary
  key `(user_id, target_user_id)`, on `supabase_realtime`. Ids only.
- `public.player_notes.kind`, `'online'` or `'live'`.
- `idx_player_notes_online_unique` dropped.
- Schema-manifest fragment
  `scripts/ci/schema-manifest.d/player-notes-wave2-history-removals-kind.json`.

### Client: `src/hooks/usePlayerNoteMarkers.ts`

- A second channel, `player-note-removals:<user>`, hears INSERT and UPDATE on
  the player's own removal rows and takes the post-it off that opponent, and
  calls `playerNotesService.invalidate`.
- The first join no longer repeats a first read that is still in flight.

## Decisions, and why

**History is capped inside the trigger at the newest 50 rows per note.** No
cron and no sweep (CLAUDE.md 10.12): the write that adds row 51 deletes row 1.

**Deleting a note deletes its history, in the same statement.** A deleted
note's text should not linger anywhere. The same happens when a note stops
being an online note because its target was cleared (what
`fn_delete_user_gdpr` does to notes ABOUT a deleted account).

**Removal rows are pruned after one day, by the trigger that writes them.** A
removal row is only needed while it is being broadcast: a device that was away
reads the whole set when it comes back. When a note goes because its OWNER's
account is being deleted (the cascade finds no `auth.users` row), no removal
row is written and that owner's rows are cleared.

**No foreign key on either new table** (production DDL policy rule 7). An
orphan row is harmless; a lock on `profiles` or `auth.users` is not. The
trigger does the cleanup a cascade would have done.

**`kind` is derived by a BEFORE trigger, not declared GENERATED.** The brief
asked for a generated column and asked for it to be verified against World
Hub, which shares this table. It could not be verified: this session has no
access to the World Hub repository. Production edge logs for 2026-12-03 show
World Hub (supabase-js 2.112.4) reading `select=*`, and a generated column
refuses any INSERT or UPDATE that names it, so an edit that writes back a row
fetched with `select=*` would begin to fail. The trigger overwrites whatever
was sent, a CHECK constraint pins the value to the target, and readers see the
same thing a generated column would show. If World Hub is later confirmed
never to send `kind`, swapping to a generated column is a three-line
migration; nothing in the client depends on which it is.

**The partial unique index was redundant.** `uq_player_notes_user_target` is a
full unique index on the same two columns; NULL targets are distinct in both.
No constraint or foreign key depends on the partial one (`pg_constraint`,
`pg_depend`), and the upserts in the logs carry
`on_conflict=user_id,target_user_id` with no predicate, which can only infer
the full index.

**The four foreign keys were left alone.** On `target_user_id` they disagree
(CASCADE through `profiles`, SET NULL through `auth.users`).
`fn_delete_user_gdpr` clears the target itself first, so the outcome today is
"the note survives without its target" either way. Dropping either key
is not clearly an improvement, changes what happens to World Hub rows on a
path this lane cannot see, and needs ACCESS EXCLUSIVE on `profiles` or
`auth.users`. Not done.

**Removals ride their own channel.** Supabase Realtime registers all of a
channel's `postgres_changes` bindings in one transaction and refuses the set
when one of the tables is not on the publication ("Unable to subscribe to
changes with given parameters"). A second binding on the notes channel would
therefore take the notes binding down wherever the removals table is not
installed. The second channel shares the first one's generation, scheduler and
health-monitor factory and has no recovery of its own: a failure of it alone
is released from the registry at once (a dead registered channel is announced
as a lost connection every 30 seconds), reported once, and never triggers a
rejoin or a read.

**A removal is ordered against a note by the database's clock only.** A note
row's `created_at` against a removal's `removed_at`; no device clock is
compared with another. A note written again after a delete is a new row with
a later `created_at`, so a removal that arrives late cannot take it off.

## The once-a-minute reads in the 2026-12-03 edge logs

The six accounts named in the brief, and two more with the same pattern, are
post-deploy proof accounts: usernames `PostDeploy<hex>`, each created minutes
before its window, zero notes, every `client_error_events` row for them
`automated = true`, requests from Microsoft and Amazon data-centre addresses
with one pinned Chrome 145 user agent. Each page load of the proof is a new
sign-in and one read. About four in five reads of the set that day (1,322 in
all, from 103 accounts) came from data-centre addresses; 20 accounts read
from anywhere else.

Two things were found in real players' reads while checking:

1. About half of all reads arrived in pairs inside two seconds (460 of 969
   automated, 75 of 250 real). Cause, in this lane's file: SUBSCRIBED asked for
   a read whenever the set was not loaded yet, and the channel often joins
   while the first read is in flight. Fixed, with tests.
2. One real player (an iPhone in an in-app browser) re-read about 65 seconds
   after most page starts. Each of those reads follows a shared-socket loss
   (`Realtime.transport_lost`), and reading once on the rejoin is the designed
   catch-up. Why that socket drops about 65 seconds after start was not
   established and is not in the notes code.

## Verified

- The migration installed twice (idempotent) into a local PostgreSQL 16
  database shaped like production's `player_notes`; real account-deletion
  cascades exercised there.
- `scripts/dev/rehearsals/20261203213645_player_notes_wave2.verify.sql`: 38
  checks pass there, and it reports FAILED when the trigger is removed.
- Not run: the rehearsal against production's schema-only copy (needs a pushed
  branch), and nothing was installed on production.
