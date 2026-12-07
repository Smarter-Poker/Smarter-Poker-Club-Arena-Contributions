---
legacy-id: P2
group: Process Defects
options: []
guards:
  [
    server/src/engine/aRuntimeSourceImportsOnlyEmittedJson.law.test.ts,
    tests/operations/engine-build-resource-proof.test.py,
  ]
kind: process
---

### P2. A JSON table missing from server/tsconfig.emit.json (caught by CI in PR #12454)

- Symptom: CI "Compile the engine and contain a real build OOM" failed: `HorseOmahaV38PeopleFoldTables.json`, imported by `HorseOmahaV38PeopleFold.ts`, was not a files root of `server/tsconfig.emit.json`.
- Why: the emitter is noResolve, so it emits only the files it lists. The lane precheck compiles `tsconfig.emit.json` with --noEmit, which passes under noResolve, and vitest resolves the JSON from source.
- Guard: `server/src/engine/aRuntimeSourceImportsOnlyEmittedJson.law.test.ts` (since #11526, 2026-11-20) is exactly this condition in the server suite, and `tests/operations/engine-build-resource-proof.test.py` checks it in hosted CI. The first change of this record added a second law for it (`everyRuntimeJsonImportIsAnEmitRoot`, #12460) without seeing the first; the second change retires that duplicate.
- Why the existing law did not stop it before the push: it reads files, so the pre-push hook's related-test selection does not pick it for a changed source file, and the lane precheck's gate list did not name it. Fix: the lane precheck runs it (2026-12-01).
- Gaps: none in the repository; a lane precheck that omits it repeats the miss.
