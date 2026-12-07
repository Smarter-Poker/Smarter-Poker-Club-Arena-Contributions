/**
 * The Smarter HUD stand-out audit (scripts/ops/hud-horse-standout-report.mjs): read-only SQL, the HUD's own display
 * rules (caps and the minimum sample), the effect sizes, and the verdict on fixture data.
 */
import { describe, expect, it } from 'vitest';
import { assertReadOnlySql } from '../../scripts/ops/holdem-blanket-scoreboard-lib.mjs';
import {
  EXIT_USAGE,
  READ_ONLY_SESSION_PREFIX,
  buildReport,
  buildStandoutSql,
  cohensD,
  cohensH,
  displayedFigures,
  handsBand,
  parseArgs,
  queryReadOnly,
  runCli,
  shownRate,
} from '../../scripts/ops/hud-horse-standout-report.mjs';

/** n seats of one group with the given lifetime hands and a cash VPIP of `vpip` percent over 100 chances */
const seats = (
  n: number,
  horse: boolean,
  hands: (i: number) => number,
  vpip: (i: number) => number
) =>
  Array.from({ length: n }, (_, i) => [
    { src: 'lifetime', family: 'nlh', fmt: null, horse, hands: hands(i), c: null, day: null },
    {
      src: 'format',
      family: 'nlh',
      fmt: 'cash',
      horse,
      hands: hands(i),
      c: { vpip: [100, Math.round(vpip(i))] },
      day: null,
    },
  ]).flat();

describe('the read', () => {
  it('is one read-only SELECT, carries no id out, and is sent behind the read-only prefix', () => {
    const sql = buildStandoutSql({ families: ['nlh'], limit: 500 });
    expect(() => assertReadOnlySql(sql)).not.toThrow();
    expect(sql).not.toMatch(/user_id\s+AS|x\.user_id\s*,|\bk\b,/);
    expect(sql).toMatch(/LIMIT 500/);
    const calls: string[][] = [];
    const out = queryReadOnly(sql, {
      supabaseWorkdir: '/tmp',
      spawn: ((_: string, args: string[]) => {
        calls.push(args);
        return { status: 0, stdout: '[{"rows":[]}]', stderr: '' };
      }) as never,
    });
    expect(out).toEqual([{ rows: [] }]);
    expect(calls[0].at(-1)!.startsWith(READ_ONLY_SESSION_PREFIX)).toBe(true);
    expect(calls[0]).toContain('--linked');
  });
  it('refuses an unknown family and a bad number', () => {
    expect(() => buildStandoutSql({ families: ["nlh'; DROP TABLE x --"] })).toThrow();
    expect(() => parseArgs(['--threshold', '-1'])).toThrow();
    expect(runCli(['--nope'], { stderr: () => undefined })).toBe(EXIT_USAGE);
  });
});

describe('what the HUD displays', () => {
  it('caps the hands and hides a rate below the minimum sample', () => {
    expect(handsBand(7_902)).toBe('500+');
    expect(handsBand(66)).toBe('1-99');
    expect(handsBand(0)).toBe('0');
    expect(shownRate([19, 5])).toBeNull();
    expect(shownRate([40, 10])).toBe(25);
  });
  it('turns position rows into rates and a VPIP spread across positions', () => {
    const figs = displayedFigures([
      {
        src: 'position',
        family: 'nlh',
        horse: false,
        hands: 300,
        c: { 'vpip@EP': [40, 4], 'vpip@CO': [40, 12], 'vpip@BTN': [40, 20], 'pfr@BTN': [5, 5] },
      },
    ]);
    expect(figs.map((f) => f.figure)).toEqual([
      'nlh vpip EP',
      'nlh vpip CO',
      'nlh vpip BTN',
      'nlh VPIP spread across positions',
    ]);
  });
});

describe('the verdict', () => {
  it('effect sizes', () => {
    expect(cohensH(0.5, 0.5)).toBe(0);
    expect(cohensH(1, 0)).toBeCloseTo(Math.PI);
    expect(cohensD([1, 2, 3], [1, 2, 3])).toBe(0);
    expect(cohensD([1, 2, 3], [4, 5, 6])).toBeCloseTo(3);
  });

  it('flags a hand-count band and a uniform VPIP that separate the groups', () => {
    // people: few hands, VPIP spread 15..45; the other group: thousands of hands, VPIP 24..26
    const rows = [
      ...seats(
        30,
        false,
        (i) => 20 + i * 3,
        (i) => 15 + i
      ),
      ...seats(
        30,
        true,
        (i) => 7_000 + i,
        (i) => 24 + (i % 3)
      ),
    ];
    const r = buildReport(rows, { threshold: 0.5, minSeats: 10 });
    const fig = (name: string) => r.figures.find((f) => f.figure === name)!;
    expect(fig('nlh lifetime hands band 500+').verdict).toBe('SEPARATES');
    expect(fig('nlh confidence level 3').verdict).toBe('SEPARATES');
    // same middle, much narrower spread: separates on spread, not on the mean
    expect(fig('nlh cash vpip').verdict).toBe('SEPARATES');
    expect(fig('nlh cash vpip').spreadRatio!).toBeLessThan(1 / 1.5);
    expect(r.separating).toBeGreaterThan(0);
    expect(r.figures[0].verdict).toBe('SEPARATES');
  });

  it('two groups drawn alike blend, and too few seats give no verdict', () => {
    const rows = [
      ...seats(
        40,
        false,
        (i) => 50 + (i % 7) * 60,
        (i) => 15 + (i % 20)
      ),
      ...seats(
        40,
        true,
        (i) => 50 + ((i + 3) % 7) * 60,
        (i) => 15 + ((i + 5) % 20)
      ),
    ];
    const r = buildReport(rows, { threshold: 0.5, minSeats: 10 });
    expect(r.separating).toBe(0);
    const few = buildReport(
      seats(
        3,
        true,
        () => 600,
        () => 20
      ),
      { minSeats: 10 }
    );
    expect(few.figures.every((f) => f.verdict === 'too few')).toBe(true);
  });

  it('the CLI exits 1 when a figure separates, and prints the table', () => {
    const rows = [
      ...seats(
        30,
        false,
        (i) => 20 + i,
        (i) => 15 + i
      ),
      ...seats(
        30,
        true,
        () => 9_000,
        () => 25
      ),
    ];
    const out: string[] = [];
    const code = runCli([], { query: () => [{ rows }], stdout: (s: string) => out.push(s) });
    expect(code).toBe(1);
    expect(out.join('\n')).toMatch(/SEPARATES .* nlh lifetime hands band 500\+/);
  });
});
