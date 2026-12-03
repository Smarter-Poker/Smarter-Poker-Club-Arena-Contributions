# tests/a-live-credential-never-lands-in-a-tracked-file.law.test.ts

A change to this public repository never adds a live credential or a committed env file: the pre-commit scan and the credential gate carried by TypeScript Check refuse it without printing the value.
