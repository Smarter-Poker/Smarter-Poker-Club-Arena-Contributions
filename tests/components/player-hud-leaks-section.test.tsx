/**
 * The Leaks section of Player Stats (Smarter HUD study lane, 2026-12-03): its states, its default-off
 * behaviour, and the one line that mounts it on the page.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import LeaksSection, { LeaksSectionView } from '../../src/components/stats/leaks/LeaksSection';
import { detectLeaks } from '../../src/services/playerHud/leaks/detectLeaks';
import type { OwnHudPacketResult } from '../../src/services/playerHud/leaks/leaksService';
import type {
  PlayerHudPlayerPacket,
  PlayerHudStat,
} from '../../src/services/playerHud/playerHudTypes';

const ROOT = resolve(__dirname, '../..');
const read = (rel: string) => readFileSync(resolve(ROOT, rel), 'utf8');

const stat = (id: string, pct: number, n: number): PlayerHudStat => ({
  id,
  label: id,
  pct,
  n,
  tone: null,
  trend: null,
});

const packet = (hands: number, stats: PlayerHudStat[]): PlayerHudPlayerPacket => ({
  v: 1,
  userId: 'u-1',
  family: 'nlh',
  format: 'cash',
  access: 'locked',
  hands,
  confidence: hands >= 300 ? 3 : 1,
  groups: [{ id: 'preflop', label: 'Preflop', stats }],
});

const LEAKY = packet(1240, [
  stat('vpip', 41, 1240),
  stat('pfr', 9, 1240),
  stat('threeBet', 2, 510),
  stat('foldToThreeBet', 78, 64),
  stat('foldToCbetFlop', 66, 120),
  stat('wtsd', 38, 410),
]);
const CLEAN = packet(2000, [stat('vpip', 24, 2000), stat('pfr', 19, 2000)]);
const THIN = packet(120, [stat('vpip', 60, 120)]);

async function mount(result: OwnHudPacketResult | Promise<OwnHudPacketResult>) {
  const load = vi.fn(() => Promise.resolve(result));
  let view!: ReturnType<typeof render>;
  await act(async () => {
    view = render(
      <div className="arena-workspace">
        <LeaksSection format="cash" load={load} />
      </div>
    );
  });
  return { view, load };
}

describe('LeaksSection: default off', () => {
  it('renders nothing when the engine says the feature is not there', async () => {
    const { view, load } = await mount({ status: 'unavailable' });
    expect(load).toHaveBeenCalledTimes(1);
    expect(load).toHaveBeenCalledWith({ format: 'cash', family: undefined });
    expect(view.container.querySelector('.stats-leaks')).toBeNull();
    expect(view.container.querySelector('.arena-workspace')?.childElementCount).toBe(0);
  });

  it('renders nothing when the answer could not be read, or the read throws', async () => {
    const unknown = await mount({ status: 'unknown' });
    expect(unknown.view.container.querySelector('.stats-leaks')).toBeNull();
    const thrown = await mount(Promise.reject(new Error('offline')));
    expect(thrown.view.container.querySelector('.stats-leaks')).toBeNull();
  });

  it('renders nothing while the answer is on its way', () => {
    const view = render(<LeaksSection format="cash" load={() => new Promise(() => {})} />);
    expect(view.container.childElementCount).toBe(0);
  });
});

describe('LeaksSection: states', () => {
  it('thin sample: asks for more hands and lists nothing', async () => {
    await mount({ status: 'ok', packet: THIN });
    expect(screen.getByText('Play More Hands To See Your Leaks')).toBeTruthy();
    expect(screen.getByText('120 Of 300 Hands')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Train This/ })).toBeNull();
  });

  it('no leak: says so', async () => {
    await mount({ status: 'ok', packet: CLEAN });
    expect(screen.getByText('No Leaks Stand Out Right Now')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Train This/ })).toBeNull();
  });

  it('leaks: up to five rows, each with the stat, you against typical, the sample and one key', async () => {
    const { view } = await mount({ status: 'ok', packet: LEAKY });
    const rows = view.container.querySelectorAll('.stats-leaks__row');
    expect(rows.length).toBe(5);
    for (const row of rows) {
      const r = within(row as HTMLElement);
      expect(row.classList.contains('arena-ledger-row')).toBe(true);
      expect(row.querySelectorAll('.arena-meter').length).toBe(3);
      expect(r.getByText('Typical')).toBeTruthy();
      expect(r.getByText('Sample')).toBeTruthy();
      expect(r.getAllByRole('button').length).toBe(1);
      expect(r.getByRole('button').textContent).toBe('Train This');
    }
    const first = within(rows[0] as HTMLElement);
    expect(first.getByText('Too Passive Before The Flop')).toBeTruthy();
    expect(first.getByText('Your PFR')).toBeTruthy();
    expect(first.getByText('9.0%')).toBeTruthy();
    expect(first.getByText('18.0%')).toBeTruthy();
    expect(first.getByText('1,240')).toBeTruthy();
    expect(screen.getByText('1,240 Hands')).toBeTruthy();
  });

  it('lights exactly one key, the first', async () => {
    const { view } = await mount({ status: 'ok', packet: LEAKY });
    const lit = view.container.querySelectorAll('.stats-leaks__primary');
    expect(lit.length).toBe(1);
    expect(view.container.querySelector('.stats-leaks__row .stats-leaks__train')).toBe(lit[0]);
  });

  it('Train This hands the leak to the opener', () => {
    const onTrain = vi.fn();
    const report = detectLeaks(LEAKY);
    render(<LeaksSectionView report={report} onTrain={onTrain} />);
    fireEvent.click(screen.getAllByRole('button', { name: /Train This/ })[1]);
    expect(onTrain).toHaveBeenCalledTimes(1);
    expect(onTrain.mock.calls[0][0]).toBe(report.leaks[1]);
  });

  it('keeps the explanation behind the "?" until it is pressed', async () => {
    await mount({ status: 'ok', packet: LEAKY });
    const help = screen.getByRole('button', { name: 'About Leaks' });
    expect(help.getAttribute('aria-expanded')).toBe('false');
    expect(help.querySelector('img')?.getAttribute('src')).toContain('images/header-help-v4.png');
    expect(screen.queryByText(/Compared With Typical Play/)).toBeNull();
    fireEvent.click(help);
    expect(help.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText(/Compared With Typical Play/)).toBeTruthy();
  });

  it('prints no cash or tournament word: the switch at the top already says it', async () => {
    const { view } = await mount({ status: 'ok', packet: LEAKY });
    expect(view.container.textContent).not.toMatch(/\b(Cash|Tournaments?)\b/);
  });
});

describe('the section is #SmarterDesign and the page mounts it once', () => {
  const css = read('src/components/stats/leaks/LeaksSection.css').replace(/\/\*[\s\S]*?\*\//g, '');
  const tsx = read('src/components/stats/leaks/LeaksSection.tsx');

  it('every rule is scoped under .arena-workspace', () => {
    const selectors = [...css.matchAll(/(^|\})\s*([^{}@]+)\{/g)].flatMap((m) =>
      m[2].split(',').map((s) => s.trim())
    );
    expect(selectors.length).toBeGreaterThan(20);
    for (const selector of selectors) expect(selector.startsWith('.arena-workspace ')).toBe(true);
  });

  it('wears the workspace kit and no painted console, new radius or shadow', () => {
    expect(tsx).toContain('className="arena-case stats-leaks"');
    expect(tsx).toContain('className="arena-section-title"');
    expect(tsx).toContain('className="arena-switch stats-leaks__actions"');
    expect(tsx).not.toMatch(/SpadeConsole|PlateButton|sc-plate/);
    expect(css).not.toMatch(/border-radius|box-shadow|text-transform/);
    expect(css).toContain('border-image-source: var(--arena-active)');
  });

  it('centres every figure in its frame', () => {
    expect(css).toMatch(
      /\.stats-leaks__figures > \.arena-meter \{[^}]*align-items: center;[^}]*justify-content: center;/
    );
  });

  it('PlayerStatsPage mounts it lazily, for the player viewing their own stats only', () => {
    const page = read('src/pages/PlayerStatsPage.tsx');
    expect(page).toContain(
      "const LeaksSection = lazy(() => import('../components/stats/leaks/LeaksSection'));"
    );
    expect(page.match(/<LeaksSection /g)?.length).toBe(1);
    expect(page).toMatch(
      /\{isOwnProfile && !privacyPresentationMode && \(\s*<Suspense fallback=\{null\}>\s*<LeaksSection format=\{gameMode === 'tournament' \? 'tournament' : 'cash'\} \/>/
    );
  });
});
