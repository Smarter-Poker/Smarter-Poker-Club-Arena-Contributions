# server/src/engine/everyRuntimeJsonImportIsAnEmitRoot.law.test.ts

Every JSON table a runtime engine source imports (`from './x.json'`, test and test-support files excluded as in the CI census) exists and is a files root of server/tsconfig.emit.json, whose noResolve emitter emits nothing it does not list (PR #12454 omitted HorseOmahaV38PeopleFoldTables.json; only hosted CI's engine-build-resource-proof.test.py caught it). The same census in the server vitest suite runs before a push.
