import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

/**
 * A SEALED RELEASE'S CERTIFICATION WAITS FOR GITHUB TO LIST ITS RUN
 * (2026-12-04, found verifying incident 838c2142).
 *
 * After every sealed cutover, certify-production dispatches the Post-Deploy
 * E2E certification and proves GitHub started it. It looked 12 times, 5 s
 * apart. Measured over 23 releases the run is listed 2-7 s after the POST,
 * but 128 s on 2026-12-02 16:04 and ~300 s on 2026-12-04 01:15 while GitHub
 * was degraded: both sealed releases went red with "no correlated post-deploy
 * E2E run appeared" for a run GitHub created minutes later (47242698390).
 * The Backup acceptance check and the lost-App-answer lookup had the same
 * fixed counts. A budget sized to the latency you usually see is the trap of
 * CLAUDE.md 10.86 rule 4; these now wait to a deadline.
 */

const ROOT = join(__dirname, '..');
const wf = parse(readFileSync(join(ROOT, '.github/workflows/auto-deploy-hetzner.yml'), 'utf8')) as {
  jobs: Record<string, { 'timeout-minutes': number; steps: Array<{ name?: string; run?: string }> }>;
};
const job = wf.jobs['certify-production'];
const step = job.steps.find((s) => s.name === 'Dispatch and prove the exact post-deploy E2E receiver')!;
const run = step.run!;
const num = (name: string) => Number(new RegExp(`^\\s*${name}=(\\d+)\\s*$`, 'm').exec(run)?.[1]);

describe('a certification waits for GitHub to list its run', () => {
  it('waits to a deadline, never a fixed count of short polls', () => {
    expect(run).not.toMatch(/for _ in \$\(seq /);
    expect(run).not.toMatch(/while (true|:)/); // bounded looks only (the-estate-app law)
    expect(run).toContain('wait_for "$RECEIVER_WAIT_S" receiver');
    expect(run).toContain('wait_for "$LOST_ANSWER_WAIT_S" receiver');
    expect(run).toContain('wait_for "$RECEIVER_WAIT_S" backup_run');
  });

  it('the deadlines clear the worst listing latency measured, with room', () => {
    // Worst seen: ~300 s (2026-12-04). Two degraded windows in 23 releases.
    expect(num('RECEIVER_WAIT_S')).toBeGreaterThanOrEqual(600);
    expect(num('LOST_ANSWER_WAIT_S')).toBeGreaterThanOrEqual(128);
  });

  it('the job lives long enough to finish every wait', () => {
    const worst = num('LOST_ANSWER_WAIT_S') + 2 * num('RECEIVER_WAIT_S') + 180;
    expect(job['timeout-minutes'] * 60).toBeGreaterThan(worst);
  });

  it('a miss says it could not tell, not that nothing happened', () => {
    expect(run).not.toContain("no correlated post-deploy E2E run appeared.'");
    expect(run).toMatch(/cannot tell, and that is not a pass/);
  });

  it('the shipped wait_for finds a late run, gives up empty at its deadline, and survives a failing lookup under set -euo pipefail', () => {
    const fn = /wait_for\(\) \{[\s\S]*?\n {0,2}\}\n/.exec(run.replace(/^ {10}/gm, ''))?.[0];
    expect(fn, 'wait_for not found in the step').toBeTruthy();
    const script = `set -euo pipefail
${fn!}
sleep() { :; } # the step's own bounded count decides, not the clock
c=0; late() { c=$((c+1)); echo $c >> "$TMP"; [ "$(wc -l < "$TMP")" -ge 3 ] && echo 4242 || true; }
never() { true; }
broken() { return 7; }
echo "late=$(wait_for 50 late)"
echo "never=$(wait_for 30 never)"
count() { echo x >> "$TMP.n"; }; wait_for 30 count >/dev/null; echo "looks=$(wc -l < "$TMP.n" | tr -d ' ')"
echo "broken=$(wait_for 1 broken)"
echo done`;
    const r = spawnSync('bash', ['-c', script], {
      encoding: 'utf8',
      env: { ...process.env, TMP: join(require('node:os').tmpdir(), `wf-${process.pid}-${Date.now()}`) },
    });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain('late=4242');
    expect(r.stdout).toContain('never=\n');
    expect(r.stdout).toContain('broken=\n');
    expect(r.stdout).toContain('looks=4'); // 30 s / 10 + 1, never unbounded
    expect(r.stdout).toContain('done');
  });
});
