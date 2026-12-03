import assert from 'node:assert/strict';
import test from 'node:test';
import { requireFixtureNativeResult } from '../../scripts/ci/fixture-native-gate.mjs';

const verified = {
  eventName: 'pull_request',
  credentialResult: 'success',
  compileResult: 'success',
  chipJournalResult: 'success',
  fleetThroughputResult: 'success',
  diffResult: 'success',
  fixtureChanged: 'true',
  nativeResult: 'success',
  nativeVerified: 'true',
  sourceSha: 'a'.repeat(40),
  nativeSourceSha: 'a'.repeat(40),
};

test('affected ready or draft source requires genuine successful native outcome', () => {
  assert.match(requireFixtureNativeResult(verified), /required native fixture verification passed/);
  for (const nativeResult of ['skipped', 'failure', 'timed_out', '', undefined]) {
    assert.throws(
      () => requireFixtureNativeResult({ ...verified, nativeResult }),
      /FIXTURE_GATE_NATIVE_SUCCESS_REQUIRED/
    );
  }
  // A cancelled native job is no verdict: still refused, under its own name.
  assert.throws(
    () => requireFixtureNativeResult({ ...verified, nativeResult: 'cancelled' }),
    /FIXTURE_GATE_NO_VERDICT_CANCELLED/
  );
});

test('missing or failed classification cannot turn skipped native work green', () => {
  for (const diffResult of ['failure', 'cancelled', 'skipped', '', undefined]) {
    assert.throws(
      () =>
        requireFixtureNativeResult({
          ...verified,
          diffResult,
          fixtureChanged: 'false',
          nativeResult: 'skipped',
        }),
      /FIXTURE_GATE_NATIVE_SUCCESS_REQUIRED/
    );
  }
  for (const fixtureChanged of ['', 'unknown', undefined, false]) {
    assert.throws(
      () =>
        requireFixtureNativeResult({
          ...verified,
          fixtureChanged,
          nativeResult: 'skipped',
        }),
      /FIXTURE_GATE_NATIVE_SUCCESS_REQUIRED/
    );
  }
});

test('successful native work cannot hide skipped or failed credential scan, compilation, or runtime probes', () => {
  for (const credentialResult of ['skipped', 'failure', 'timed_out', '', undefined]) {
    assert.throws(
      () => requireFixtureNativeResult({ ...verified, credentialResult }),
      /FIXTURE_GATE_CREDENTIAL_SCAN_REQUIRED/
    );
  }
  for (const compileResult of ['skipped', 'failure', 'timed_out', '', undefined]) {
    assert.throws(
      () => requireFixtureNativeResult({ ...verified, compileResult }),
      /FIXTURE_GATE_COMPILATION_REQUIRED/
    );
  }
  for (const chipJournalResult of ['skipped', 'failure', 'timed_out', '', undefined]) {
    assert.throws(
      () => requireFixtureNativeResult({ ...verified, chipJournalResult }),
      /FIXTURE_GATE_CHIP_JOURNAL_REQUIRED/
    );
  }
  for (const fleetThroughputResult of ['skipped', 'failure', 'timed_out', '', undefined]) {
    assert.throws(
      () => requireFixtureNativeResult({ ...verified, fleetThroughputResult }),
      /FIXTURE_GATE_FLEET_THROUGHPUT_REQUIRED/
    );
  }
  // Cancelled credential scan, compilation, or either runtime probe is superseded, not failed, and never green.
  assert.throws(
    () => requireFixtureNativeResult({ ...verified, credentialResult: 'cancelled' }),
    /FIXTURE_GATE_NO_VERDICT_CANCELLED/
  );
  assert.throws(
    () => requireFixtureNativeResult({ ...verified, compileResult: 'cancelled' }),
    /FIXTURE_GATE_NO_VERDICT_CANCELLED/
  );
  assert.throws(
    () => requireFixtureNativeResult({ ...verified, chipJournalResult: 'cancelled' }),
    /FIXTURE_GATE_NO_VERDICT_CANCELLED/
  );
  assert.throws(
    () => requireFixtureNativeResult({ ...verified, fleetThroughputResult: 'cancelled' }),
    /FIXTURE_GATE_NO_VERDICT_CANCELLED/
  );
  // A real failure beside a cancellation is still reported as the failure.
  assert.throws(
    () =>
      requireFixtureNativeResult({
        ...verified,
        credentialResult: 'failure',
        compileResult: 'cancelled',
      }),
    /FIXTURE_GATE_CREDENTIAL_SCAN_REQUIRED/
  );
  assert.throws(
    () =>
      requireFixtureNativeResult({
        ...verified,
        credentialResult: 'cancelled',
        compileResult: 'failure',
      }),
    /FIXTURE_GATE_CREDENTIAL_SCAN_REQUIRED/
  );
  assert.throws(
    () =>
      requireFixtureNativeResult({
        ...verified,
        compileResult: 'cancelled',
        nativeResult: 'failure',
      }),
    /FIXTURE_GATE_COMPILATION_REQUIRED/
  );
  assert.throws(
    () =>
      requireFixtureNativeResult({
        ...verified,
        chipJournalResult: 'cancelled',
        nativeResult: 'failure',
      }),
    /FIXTURE_GATE_CHIP_JOURNAL_REQUIRED/
  );
  assert.throws(
    () =>
      requireFixtureNativeResult({
        ...verified,
        fleetThroughputResult: 'cancelled',
        nativeResult: 'failure',
      }),
    /FIXTURE_GATE_FLEET_THROUGHPUT_REQUIRED/
  );
});

test('a positively unaffected diff reports its skip without claiming native execution', () => {
  assert.match(
    requireFixtureNativeResult({ ...verified, fixtureChanged: 'false', nativeResult: 'skipped' }),
    /skipped for a verified unaffected diff/
  );
  for (const nativeResult of ['failure', '', undefined]) {
    assert.throws(
      () => requireFixtureNativeResult({ ...verified, fixtureChanged: 'false', nativeResult }),
      /FIXTURE_GATE_UNEXPECTED_NATIVE_OUTCOME/
    );
  }
  assert.throws(
    () =>
      requireFixtureNativeResult({
        ...verified,
        fixtureChanged: 'false',
        nativeResult: 'cancelled',
      }),
    /FIXTURE_GATE_NO_VERDICT_CANCELLED/
  );
});

test('a scheduled or missing event cannot satisfy the pull-request required gate', () => {
  for (const eventName of ['schedule', 'push', '', undefined]) {
    assert.throws(
      () => requireFixtureNativeResult({ ...verified, eventName }),
      /FIXTURE_GATE_PULL_REQUEST_REQUIRED/
    );
  }
});

test('a queued merge group is gated exactly like its pull request', () => {
  assert.doesNotThrow(() => requireFixtureNativeResult({ ...verified, eventName: 'merge_group' }));
});

test('a green wrapper without executed proof or with another source is refused', () => {
  for (const nativeVerified of [undefined, '', 'false', true]) {
    assert.throws(
      () => requireFixtureNativeResult({ ...verified, nativeVerified }),
      /FIXTURE_GATE_EXECUTED_PROOF_REQUIRED/
    );
  }
  for (const sourceSha of [undefined, '', 'main', 'a'.repeat(39)]) {
    assert.throws(
      () => requireFixtureNativeResult({ ...verified, sourceSha }),
      /FIXTURE_GATE_SOURCE_REQUIRED/
    );
  }
  for (const nativeSourceSha of [undefined, '', 'b'.repeat(40)]) {
    assert.throws(
      () => requireFixtureNativeResult({ ...verified, nativeSourceSha }),
      /FIXTURE_GATE_EXACT_SOURCE_REQUIRED/
    );
  }
});
