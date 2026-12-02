import { describe, expect, it } from 'vitest';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';

const ROOT = resolve(__dirname, '..', '..');
const SCRIPT = join(ROOT, 'scripts', 'ops', 'audit-host-inodes.sh');
const TMP_BASE = join(ROOT, 'node_modules', '.tmp');

interface StubOptions {
  dfStyle?: 'gnu' | 'bsd';
  totalInodes?: number;
  usedInodes?: number;
  inodePct?: number;
  diskCapacityPct?: number;
  shards?: Array<{
    name: string;
    segments: number;
    records: number;
    bytes: number;
    maxSegments?: number;
  }>;
  extraDirs?: Record<string, number>;
}

function runAuditWithStubs(opts: StubOptions, extraArgs: string[] = []) {
  mkdirSync(TMP_BASE, { recursive: true });
  const dir = mkdtempSync(join(TMP_BASE, 'audit-inodes-'));
  const binDir = join(dir, 'bin');
  const dataDir = join(dir, 'club-arena-data');
  try {
    mkdirSync(binDir, { recursive: true });
    mkdirSync(dataDir, { recursive: true });

    const total = opts.totalInodes ?? 22_000_000;
    const used = opts.usedInodes ?? 5_280_000;
    const free = Math.max(0, total - used);
    const pct = opts.inodePct ?? Math.round((used * 100) / total);
    const dfScript =
      opts.dfStyle === 'bsd'
        ? `#!/usr/bin/env bash
echo "Filesystem     512-blocks       Used Available Capacity iused      ifree %iused  Mounted on"
echo "/dev/disk3s1s1 1942700360 1554160288 388540072    ${opts.diskCapacityPct ?? 80}%  ${used} ${free}    ${pct}%   /"
`
        : `#!/usr/bin/env bash
echo "Filesystem Inodes IUsed IFree IUse% Mounted on"
echo "/dev/sda1 ${total} ${used} ${free} ${pct}% /"
`;
    writeFileSync(join(binDir, 'df'), dfScript, 'utf8');
    chmodSync(join(binDir, 'df'), 0o755);

    if (opts.shards) {
      const journalDir = join(dataDir, 'horse-decisions');
      mkdirSync(journalDir, { recursive: true });
      for (const shard of opts.shards) {
        const shardDir = join(journalDir, shard.name);
        mkdirSync(shardDir, { recursive: true });
        execFileSync(
          'python3',
          [
            '-B',
            '-c',
            'import sqlite3, sys; db=sqlite3.connect(sys.argv[1]); db.execute("CREATE TABLE archive_meta(id INTEGER PRIMARY KEY, legacy_sha TEXT, bytes INTEGER, segments INTEGER, records INTEGER, max_bytes INTEGER, max_segments INTEGER)"); db.execute("INSERT INTO archive_meta VALUES(1, ?, ?, ?, ?, ?, ?)", (sys.argv[2], int(sys.argv[3]), int(sys.argv[4]), int(sys.argv[5]), int(sys.argv[6]), int(sys.argv[7]))); db.commit(); db.close()',
            join(shardDir, 'horse-journal-archive.sqlite'),
            'a'.repeat(64),
            String(shard.bytes),
            String(shard.segments),
            String(shard.records),
            String(4 * 1024 ** 3),
            String(shard.maxSegments ?? 2_000_000),
          ],
          { encoding: 'utf8' }
        );
      }
    }

    if (opts.extraDirs) {
      for (const [sub, count] of Object.entries(opts.extraDirs)) {
        const subDir = join(dataDir, sub);
        mkdirSync(subDir, { recursive: true });
        for (let i = 0; i < count; i++) {
          writeFileSync(join(subDir, `f-${i}.txt`), 'x', 'utf8');
        }
      }
    }

    const res = spawnSync('bash', [SCRIPT, '--local', '--data-dir', dataDir, ...extraArgs], {
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${binDir}:${process.env.PATH ?? '/usr/bin:/bin'}`,
      },
    });
    const parsed = JSON.parse(res.stdout);
    return { status: res.status, parsed, stderr: res.stderr };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('scripts/ops/audit-host-inodes.sh', () => {
  it('exits 0 on healthy inode usage and reports O(1) horse-decisions shard counts + top consumers', () => {
    const { status, parsed } = runAuditWithStubs(
      {
        totalInodes: 22_000_000,
        usedInodes: 5_280_000,
        inodePct: 24,
        shards: [
          { name: 'archive', segments: 180_000, records: 2_100_000, bytes: 1_500_000_000 },
          { name: 'archive-shard-1', segments: 120_000, records: 1_400_000, bytes: 1_100_000_000 },
        ],
        extraDirs: { logs: 4 },
      },
      ['--daily-growth', '500000']
    );
    expect(status, JSON.stringify(parsed)).toBe(0);
    expect(parsed.ok).toBe(true);
    expect(parsed.severity).toBe('ok');
    expect(parsed.filesystem).toMatchObject({
      totalInodes: 22_000_000,
      usedInodes: 5_280_000,
      freeInodes: 16_720_000,
      usedPct: 24,
      warnPct: 70,
      abortPct: 85,
    });
    expect(parsed.inodesRemainingToAbort).toBe(13_420_000);
    expect(parsed.estimatedDaysToAbort).toBeCloseTo(26.84, 2);
    expect(parsed.horseJournalShards).toHaveLength(2);
    expect(parsed.horseJournalShards[0]).toMatchObject({
      shard: 'archive',
      segments: 180_000,
      source: 'sqlite_catalog',
    });
    expect(parsed.topConsumers[0].path).toContain('horse-decisions/archive');
  });

  it('exits 1 with warning severity and accurate days-to-85%-abort when inodes are at 73%', () => {
    const { status, parsed } = runAuditWithStubs(
      {
        totalInodes: 22_000_000,
        usedInodes: 16_060_000,
        inodePct: 73,
        shards: [
          { name: 'archive', segments: 1_500_000, records: 2_400_000, bytes: 4_500_000_000 },
        ],
      },
      ['--daily-growth', '500000']
    );
    expect(status).toBe(1);
    expect(parsed.ok).toBe(false);
    expect(parsed.severity).toBe('warning');
    expect(parsed.inodesRemainingToAbort).toBe(2_640_000);
    expect(parsed.estimatedDaysToAbort).toBeCloseTo(5.28, 2);
  });

  it('exits 1 with critical severity and 0 days remaining at >= 85%', () => {
    const { status, parsed } = runAuditWithStubs({
      totalInodes: 22_000_000,
      usedInodes: 18_920_000,
      inodePct: 86,
    });
    expect(status).toBe(1);
    expect(parsed.ok).toBe(false);
    expect(parsed.severity).toBe('critical');
    expect(parsed.inodesRemainingToAbort).toBe(0);
    expect(parsed.estimatedDaysToAbort).toBe(0);
  });

  it('fails closed (exit 3) on disallowed SSH hosts, raw IPs, or missing mode', () => {
    for (const args of [
      [],
      ['--host', '5.161.252.33'],
      ['--host', 'engine.smarter.poker'],
      ['--host', 'root@ca-engine'],
      ['--local', '--host', 'ca-engine'],
      ['--unknown-flag'],
    ]) {
      const res = spawnSync('bash', [SCRIPT, ...args], { encoding: 'utf8' });
      expect(res.status).toBe(3);
      const parsed = JSON.parse(res.stdout);
      expect(parsed.ok).toBe(false);
      expect(parsed.exitCode).toBe(3);
    }
  });

  it('parses macOS/BSD 9-column df -Pi inode columns accurately instead of 512-byte disk blocks', () => {
    // Disk Capacity is 88% (would trigger critical if misparsed!), while actual %iused is 12% (healthy).
    const { status, parsed } = runAuditWithStubs(
      {
        dfStyle: 'bsd',
        totalInodes: 1_809_777_686,
        usedInodes: 458_726,
        inodePct: 0,
        diskCapacityPct: 88,
      },
      ['--daily-growth', '500000']
    );
    expect(status, JSON.stringify(parsed)).toBe(0);
    expect(parsed.ok).toBe(true);
    expect(parsed.severity).toBe('ok');
    expect(parsed.filesystem).toMatchObject({
      filesystem: '/dev/disk3s1s1',
      usedInodes: 458_726,
      freeInodes: 1_809_318_960,
      totalInodes: 1_809_777_686,
      usedPct: 0,
    });
  });

  it('rejects inverted or out-of-range --warn-pct / --abort-pct thresholds (exit 3)', () => {
    for (const args of [
      ['--local', '--warn-pct', '95', '--abort-pct', '80'],
      ['--local', '--warn-pct', '85', '--abort-pct', '85'],
      ['--local', '--warn-pct', '70', '--abort-pct', '101'],
      ['--local', '--warn-pct', '70', '--abort-pct', '500'],
      ['--local', '--warn-pct', '0', '--abort-pct', '85'],
    ]) {
      const res = spawnSync('bash', [SCRIPT, ...args], { encoding: 'utf8' });
      expect(res.status, `args=${args.join(' ')} stdout=${res.stdout}`).toBe(3);
      const parsed = JSON.parse(res.stdout);
      expect(parsed.ok).toBe(false);
      expect(parsed.exitCode).toBe(3);
    }
  });

  it('strictly uses only fail-closed ca-engine/ca-backup SSH aliases with zero raw IPs or mutations', () => {
    const src = readFileSync(SCRIPT, 'utf8');
    expect(src).toContain('ssh ca-engine');
    expect(src).toContain('ssh ca-backup');
    expect(src).not.toMatch(/5\.161\.252\.33|5\.161\.236\.0/);
    expect(src).not.toMatch(/BatchMode\s*=\s*no|IdentitiesOnly\s*=\s*no/);
  });

  it('fails closed (exit 3 with valid error JSON) when remote SSH stdout is non-JSON', () => {
    mkdirSync(TMP_BASE, { recursive: true });
    const dir = mkdtempSync(join(TMP_BASE, 'audit-inodes-ssh-'));
    const binDir = join(dir, 'bin');
    try {
      mkdirSync(binDir, { recursive: true });
      writeFileSync(
        join(binDir, 'ssh'),
        '#!/usr/bin/env bash\necho "Welcome to Ubuntu MOTD banner (not JSON)"\nexit 0\n',
        'utf8'
      );
      chmodSync(join(binDir, 'ssh'), 0o755);
      const res = spawnSync('bash', [SCRIPT, '--host', 'ca-engine'], {
        encoding: 'utf8',
        env: {
          ...process.env,
          PATH: `${binDir}:${process.env.PATH ?? '/usr/bin:/bin'}`,
        },
      });
      expect(res.status).toBe(3);
      const parsed = JSON.parse(res.stdout);
      expect(parsed.ok).toBe(false);
      expect(parsed.exitCode).toBe(3);
      expect(parsed.severity).toBe('error');
      expect(parsed.error).toMatch(/valid JSON/i);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('accounts for non-shard subdirectories and loose files inside horse-decisions/', () => {
    mkdirSync(TMP_BASE, { recursive: true });
    const dir = mkdtempSync(join(TMP_BASE, 'audit-inodes-nonshard-'));
    const binDir = join(dir, 'bin');
    const dataDir = join(dir, 'club-arena-data');
    try {
      mkdirSync(binDir, { recursive: true });
      const hdDir = join(dataDir, 'horse-decisions');
      const liveDir = join(hdDir, 'live-unarchived');
      mkdirSync(liveDir, { recursive: true });
      for (let i = 0; i < 7; i++) {
        writeFileSync(join(liveDir, `seg-${i}.json`), '{}', 'utf8');
      }
      for (let i = 0; i < 3; i++) {
        writeFileSync(join(hdDir, `loose-${i}.tmp`), 'x', 'utf8');
      }
      writeFileSync(
        join(binDir, 'df'),
        '#!/usr/bin/env bash\necho "Filesystem Inodes IUsed IFree IUse% Mounted on"\necho "/dev/sda1 22000000 1000000 21000000 5% /"\n',
        'utf8'
      );
      chmodSync(join(binDir, 'df'), 0o755);
      const res = spawnSync('bash', [SCRIPT, '--local', '--data-dir', dataDir], {
        encoding: 'utf8',
        env: {
          ...process.env,
          PATH: `${binDir}:${process.env.PATH ?? '/usr/bin:/bin'}`,
        },
      });
      expect(res.status, res.stdout + res.stderr).toBe(0);
      const parsed = JSON.parse(res.stdout);
      const liveConsumer = parsed.topConsumers.find((c: { path: string }) =>
        c.path.endsWith('horse-decisions/live-unarchived')
      );
      expect(liveConsumer).toBeDefined();
      expect(liveConsumer.inodes).toBe(7);
      const looseConsumer = parsed.topConsumers.find((c: { path: string }) =>
        c.path.endsWith('horse-decisions')
      );
      expect(looseConsumer).toBeDefined();
      expect(looseConsumer.inodes).toBe(3);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
