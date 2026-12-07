---
legacy-id: P8
group: Process Defects
options: []
guards: [none]
kind: process
---

### P8. Switch writes through wrappers that bypassed the evidence preflight and the records step

- Symptom: 34 switch writes after audit #211 left `docs/horse-option-switch-state.json` at audit #210 (2026-11-27T19:22Z) while production reached #244: 10 authority-doc State tokens were wrong (for example `omahaAcesReraiseWhenCommitted` OFF against LIVE ON #243), 7 live-ON docs had no State token, and five options were live ON while their cited authority file said "Evidence NOT MET" (WIRING, `l12-wiring/BUILD.md`, 09:50Z and 09:58Z Dec 1).
- Why: lane wrappers called the database function `fn_ca_horse_option_switch_set` directly. The switch tool's evidence preflight (AUTHORITY_EVIDENCE_NOT_MET) and its records step live in `scripts/ops/horse-option-switch.mjs`, so a direct call skipped both; the law that compares authority docs with the live switch passed only because the snapshot it read was itself stale.
- Fix: PR #12461 (docs: the snapshot rebuilt at audit #244 with the tool's own pure functions, the State tokens corrected, the five live options' evidence recorded) and the gate PR #12463 (branch `agent/plo-lead12-01BNteGY/wiring-gate`, migration 20261201101524: the database refuses an `on` write whose authority file it has not read as "Evidence MET", and an executed `set` always runs the records step).
- Guard: the database check of #12463 (it cannot be bypassed by a wrapper, because the wrapper calls the same function) and the tool tests of #12463 (`tests/unit` horseOptionSwitchCli and horseOptionSwitchRecordsPr).
- Gap: the records step still writes a PR; a snapshot can lag production between a write and that PR's merge. Owned by WIRING.
