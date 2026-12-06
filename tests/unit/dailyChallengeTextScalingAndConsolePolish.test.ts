/**
 * Regression tests for 200% text scaling on ArenaWorkspace masts, Daily Rewards
 * touch targets & engraved typography, and #SmarterDesign chrome framing on
 * HudSessionRecap.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { sliceBetween } from '../helpers/sourceWindow';

const ROOT = resolve(__dirname, '../..');
const read = (p: string) => readFileSync(resolve(ROOT, p), 'utf8');

describe('ArenaWorkspace mast 200% text scaling and #SmarterDesign console polish', () => {
  it('scales .arena-workspace-mast h1 with root rem font-size so 200% browser text zoom reaches >= 1.5x', () => {
    const arenaCss = read('src/components/lobby/ArenaWorkspace.css');
    const mastRule = sliceBetween(
      arenaCss,
      '.arena-workspace .arena-workspace-mast h1 {',
      'text-shadow: 0 1px 2px #020812;'
    );
    expect(mastRule).toContain('rem');
    expect(mastRule).not.toContain('clamp(26px, 5.9cqi, 52px)');
    expect(mastRule).toContain('overflow-wrap: anywhere;');

    const tournamentArenaCss = read('src/pages/tournament/TournamentDetailsArena.css');
    expect(tournamentArenaCss).toContain('font-size: 1.625rem;');
    expect(tournamentArenaCss).not.toContain('font-size: 26px;');
  });

  it('gives Daily Rewards controls >= 44px touch targets, 1rem textarea font, and engraved silver titles without background-clip:text', () => {
    const mrCss = read('src/components/member-rewards/memberRewards.css');
    expect(mrCss).toContain('min-height: 44px;');
    expect(mrCss).not.toContain('min-height: 42px;');
    expect(mrCss).toContain('min-width: 44px;');
    expect(mrCss).toContain('font-size: 1rem;');
    expect(mrCss).not.toContain('background-clip: text');
    expect(mrCss).not.toContain('-webkit-background-clip: text');
  });

  it('frames HudSessionRecap in #SmarterDesign chrome-case.webp and chrome-active.webp with solid border fallback', () => {
    const hudRecapCss = read('src/components/session/HudSessionRecap.css');
    expect(hudRecapCss).toContain("url('/assets/club-buttons/arena-chrome-v1/chrome-case.webp')");
    expect(hudRecapCss).toContain("url('/assets/club-buttons/arena-chrome-v1/chrome-active.webp')");
    expect(hudRecapCss).toContain('border-style: solid;');
    expect(hudRecapCss).toContain('border-radius: 0;');
    expect(hudRecapCss).not.toContain('border-radius: 999px');
  });
});
