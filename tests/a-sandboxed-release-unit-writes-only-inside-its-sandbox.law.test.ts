import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  heredocAfter,
  refusedWrites,
  unitPolicy,
  writeTargets,
} from './helpers/sandboxWriteScan.mjs';

/**
 * A SANDBOXED RELEASE UNIT WRITES ONLY INSIDE ITS SANDBOX
 * (incident b5780288, run 47174687783-1, 2026-12-03 18:34 UTC).
 *
 * #12620 added `install -d -m 0755 /etc/systemd/journald.conf.d` to
 * install-engine-supervisor.sh. That installer runs inside the frozen intake
 * v1 unit, which sets ProtectSystem=full: /etc is read-only except the
 * unit's ReadWritePaths, and /etc/systemd/journald.conf.d is not one of them.
 * coreutils reported "install: cannot change permissions of
 * '/etc/systemd/journald.conf.d': No such file or directory", intake exited
 * 1, and the 13:00 Chicago release failed at observe (EngineReleaseFailed).
 * Every existing pin asserted the line was PRESENT, so CI stayed green.
 *
 * #12632 made the installer's attempt best-effort (create if it can, warn
 * and skip if the sandbox refuses), which stops the release failing but left
 * a host without the directory unable to ever get it: the release v1 bind is
 * "-"-prefixed, so retain-engine-images.sh WARN-skipped the journald cap for
 * good. The frozen unit cannot be widened, so the directory is provisioned by
 * the one step that runs unsandboxed as root (install-engine-intake.sh, over
 * SSH, before the intake unit starts). This law reads each unit's real policy
 * and statically resolves every write in the seven scripts those units run,
 * so any future unguarded write outside a sandbox fails here, not on the host.
 *
 * A '-' ReadWritePaths entry is silently skipped by systemd when the path
 * does not exist, leaving it read-only: it only counts as writable when the
 * unsandboxed intake installer provisions it before the intake unit starts.
 */

const ROOT = join(__dirname, '..');
const S = 'server/scripts/';
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');

const intakeInstaller = read(`${S}install-engine-intake.sh`);
const supervisor = read(`${S}install-engine-supervisor.sh`);

const intakeUnit = unitPolicy(heredocAfter(intakeInstaller, `cat > "$UNIT_STAGE" <<'UNIT'`));
const releaseUnit = unitPolicy(
  heredocAfter(supervisor, 'cat > "$UNIT_STAGE/club-arena-engine-release-v1@.service" <<UNIT'),
  heredocAfter(supervisor, `cat > "$NEXT_HYGIENE_DROPIN" <<'DROPIN'`)
);

// The scripts each unit executes as its main process (and their children).
const SANDBOXES: Array<[string, ReturnType<typeof unitPolicy>, string[]]> = [
  [
    'intake v1',
    intakeUnit,
    ['install-engine-supervisor.sh', 'engine-release-intake.sh', 'launch-engine-release.sh'],
  ],
  [
    'release v1',
    releaseUnit,
    [
      'engine-release-unit-wrapper.sh',
      'engine-release-transaction.sh',
      'engine-release-recover.sh',
      'retain-engine-images.sh',
    ],
  ],
];

/** '-' paths the unsandboxed intake installer creates before the request exists. */
function provisionedByIntakeInstaller(): Set<string> {
  const requestPoint = intakeInstaller.indexOf('install -d -m 0700 "$INTAKE_ROOT"');
  expect(requestPoint, 'intake installer no longer creates its request root').toBeGreaterThan(0);
  const provisioned = new Set<string>();
  for (const m of intakeInstaller.matchAll(/^install -d -m 0755 (\/\S+)$/gm)) {
    if ((m.index ?? Infinity) < requestPoint) provisioned.add(m[1]);
  }
  return provisioned;
}

describe('a sandboxed release unit writes only inside its sandbox', () => {
  it('both release units keep the ProtectSystem=full sandbox this law reasons about', () => {
    expect(intakeUnit.protectSystem).toBe('full');
    expect(releaseUnit.protectSystem).toBe('full');
    expect(intakeUnit.readWrite).not.toContain('/etc/systemd/journald.conf.d');
  });

  it('the scan resolves real writes, so a clean result is not a vacuous one', () => {
    const paths = writeTargets(supervisor).map((t) => t.path);
    expect(paths).toContain('/etc/systemd/system/club-arena-engine-release-v1@.service.d/bounded-restarts.conf');
    expect(paths.filter((p) => p.startsWith('/usr/local/lib/club-arena')).length).toBeGreaterThan(3);
    // The exact line that broke run 47174687783-1 is refused by the scanner.
    expect(
      refusedWrites(intakeUnit, writeTargets('install -d -m 0755 /etc/systemd/journald.conf.d\n')).map((t) => t.path)
    ).toEqual(['/etc/systemd/journald.conf.d']);
  });

  it('only an unguarded write can abort a set -e script: conditions and || fallbacks are best-effort', () => {
    const probe = [
      'if install -d -m 0755 /etc/a 2>/dev/null && [ -d /etc/a ]; then',
      '  :',
      'fi',
      'install -d /etc/b || true',
      'if ! mkdir /etc/c; then :; fi',
      'mkdir /etc/d',
      'if true; then mkdir /etc/e; fi',
      'mkdir /etc/f && echo made',
      '',
    ].join('\n');
    const guarded = Object.fromEntries(writeTargets(probe).map((t) => [t.path, t.guarded]));
    expect(guarded).toEqual({
      '/etc/a': true,
      '/etc/b': true,
      '/etc/c': true,
      '/etc/d': false,
      '/etc/e': false,
      '/etc/f': false,
    });
    expect(refusedWrites(intakeUnit, writeTargets(probe)).map((t) => t.path)).toEqual([
      '/etc/d',
      '/etc/e',
      '/etc/f',
    ]);
  });

  for (const [name, policy, files] of SANDBOXES) {
    it(`every write in the ${name} unit lands on a writable path`, () => {
      const provisioned = provisionedByIntakeInstaller();
      const refused = files.flatMap((f) =>
        refusedWrites(policy, writeTargets(read(`${S}${f}`)), provisioned).map(
          (t) => `${f}: ${t.path}  <=  ${t.line}`
        )
      );
      expect(refused, `writes refused by ProtectSystem=${policy.protectSystem}`).toEqual([]);
    });
  }

  it("every '-' write path a release unit binds is provisioned unsandboxed before the intake unit can start", () => {
    const provisioned = provisionedByIntakeInstaller();
    const optional = [...intakeUnit.readWrite, ...releaseUnit.readWrite]
      .filter((p) => p.startsWith('-'))
      .map((p) => p.slice(1));
    expect(optional).toContain('/etc/systemd/journald.conf.d');
    for (const p of optional) expect(provisioned, `${p} is never provisioned`).toContain(p);
  });

  it('the provisioning lives outside the frozen intake unit text, so the unit bytes stay frozen', () => {
    const unitText = heredocAfter(intakeInstaller, `cat > "$UNIT_STAGE" <<'UNIT'`);
    expect(unitText).not.toContain('journald.conf.d');
    expect(intakeInstaller).toMatch(/^install -d -m 0755 \/etc\/systemd\/journald\.conf\.d$/m);
  });
});
