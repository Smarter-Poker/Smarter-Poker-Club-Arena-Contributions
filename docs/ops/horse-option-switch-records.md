# Horse option switch records

A live switch write and its records are one step. Since 2026-11-24 the records PR comes from the tool.

## What the records are

- `docs/horse-option-switch-state.json`: the committed copy of `public.ca_horse_style_switch`.
- Each option's authority doc under `docs/horse-option-authority.d/`, through its machine-read
  `**State: ...**` token.

`tests/an-authority-doc-states-the-live-switch.law.test.ts` fails when a doc's State disagrees with the
committed snapshot, and when an option with a live row has a doc whose State it cannot read. CI never
reads the database, so the law is only as current as the committed snapshot.

## Why the tool opens the PR

On 2026-11-24 `cashDefenceTrimColdCalls` was switched on (audit #193) through a private wrapper that calls
the switch RPCs directly. Hours later its doc still said "default OFF" and the committed snapshot still
held audit max 189, so the law stayed green while production differed. Nothing made anyone commit the
records.

## How it works now

- `node scripts/ops/horse-option-switch.mjs set ...` opens the records PR itself after every verified
  write. Dry runs and refused writes open nothing. `--no-records-pr` skips it.
- `node scripts/ops/horse-option-switch.mjs records` opens it on demand. **A lane that writes the switch
  through its own wrapper runs this after its read-back.** `records --dry-run` prints what it would change,
  judged against the current checkout, and writes nothing.

The PR is built in a throwaway worktree of `origin/main` (under `$CA_RECORDS_ROOT`, else `$TMPDIR`), so it
judges main and not the operator's branch:

- the snapshot rewritten from the live rows (a read-only query);
- every authority doc whose State disagrees, with only its State token rewritten. The literal
  `Evidence MET` or `Evidence NOT MET` clause inside that token is kept word for word, because
  `holdem-blanket-scoreboard-lib.mjs` and the activation tools parse it;
- one commit, pushed with `scripts/agent-push.sh`, then `gh pr create`. The URL is printed.

It never guesses. An option whose release default is ON with no row, or a doc whose State token cannot be
rewritten safely, is listed in the PR body as needing a person.

The records PR never changes the switch. If it cannot be opened, the switch write stands, nothing is
retried, and the tool prints the one command that finishes it: `node scripts/ops/horse-option-switch.mjs records`.

## An on write needs an authority file the database read as "Evidence MET" (2026-12-01)

Why. Between 2026-11-28 and 2026-11-29 five options were switched on (audits #212, #217, #218, #235, #238)
while the authority file each switch note cited said "Evidence NOT MET". Lane wrappers called
`fn_ca_horse_option_switch_set` directly through the Management API, so this tool's
`AUTHORITY_EVIDENCE_NOT_MET` preflight never ran, and the same wrappers skipped `records`: the snapshot stood
at audit #210 while production reached #244.

The fix is in the database, so no writer can skip it (migration
`20261201101524_the_horse_option_switch_on_needs_a_server_checked_authority.sql`):

- `fn_ca_horse_option_switch_record_authority(option, path, text, actor)` takes the WHOLE file
  (`docs/horse-option-authority.d/<option>.md`), computes its sha256 itself and reads its status paragraph
  exactly as `parseAuthorityDocEvidence` does. "Evidence NOT MET", or no "Evidence MET", is refused.
- `fn_ca_horse_option_switch_set` refuses `on` and `on_shadow` for a non-style option unless that check was made
  for the sha256 its note cites in the last 2 hours. Exempt: `off`, `shadow`, and a write that restores an
  authority an earlier on / on_shadow audit row of the same option already cited (a rollback, or re-writing the
  current row). Every option on today keeps its row, can be rolled back and restored.
- `set` here hands the file's exact bytes (base64) to the database before the write, and an executed `set`
  always runs `records` (`--no-records-pr` is refused).

Per game (lead-12 ruling 2026-12-01). A status paragraph may claim per game ("Evidence MET for PLO5; Evidence NOT
MET for PLO4"). The database and this tool read the MET games less the NOT MET games and admit the on write only
when the published runtime game scope (`horse.omahaGameScope.<option>`, or the ten-hand game list for
`vpipFloorLimpOnlyTenHandWindow`) keeps the option inside them; otherwise the refusal names the scope key to
publish first. The claim must be in the status paragraph (the first paragraph under the title).

Consequence. An option kept on by a lead ruling while its file says NOT MET stays on, but any future on write
for it needs its file to say "Evidence MET" first. A shadow-arbitrated ON therefore needs a docs PR carrying
the live evidence, merged so the serving tree has the file, before the switch.

If a write is refused at 3 AM: run `node scripts/ops/horse-option-switch.mjs set <option> on --authority
docs/horse-option-authority.d/<option>.md ...`, or call `fn_ca_horse_option_switch_record_authority` with the
file text first. If the file says NOT MET, the write is not authorized: land the evidence first.

Regression method. Each wrapper bypass found here was closed at the layer every writer must pass (the database
function), not in a wrapper; the proof runs the migration on a throwaway PostgreSQL built from production's live
function bodies and shows the old wrapper sequence refused, the tool sequence and rollback/restore admitted
(probes in the migration, laws `aShadowOptionKeepsEveryRuleOfOn`, `horseOptionSwitchCli`,
`horseOptionSwitchRecordsPr`).

## A trial is not a switch row (2026-12-03)

A randomised split trial of one option (`server/src/engine/HorseOptionTrial.ts`, migration
`20261203205750_horse_option_trial_instrument_ships_dark.sql`) lives in `public.ca_horse_option_trial`, read through
`fn_ca_horse_option_trial_effective()` and delivered on its own worker message. It is never written into
`ca_horse_style_switch`: a state an older build does not support voids that build's whole option set.

- Only the PLO-OWNER lead writes one, in two database calls: `fn_ca_horse_option_trial_record_admission(option, game,
path, <whole authority file>, actor)` (the file states "TRIAL ADMITTED for <game> bars <sha256>" and a
  "## Trial admission" section with E1..E6 PASS, E7, Replaces, Declared changes), then within 2 hours
  `fn_ca_horse_option_trial_set(option, game, share_bp, days, bars_sha256, code_version, harm_z, min_changed,
chip_cap, actor)`. Caps: 1..2000 bp ON, 1..21 days, one running trial, the option's switch row `off`.
- Anyone stops one at any time: `fn_ca_horse_option_trial_stop(trial_id, reason, actor)`. The database also stops it
  by itself (expiry, harm, broken split, chip cap, three tripped workers).
- The result is read with `node scripts/ops/horse-trial-report.mjs`, which prints no efficacy before the horizon.
- A trial never changes a switch row and never turns an option on. A MET result replaces only the bars its admission
  names; the on write still needs the authority file to say "Evidence MET" and the usual records PR.
