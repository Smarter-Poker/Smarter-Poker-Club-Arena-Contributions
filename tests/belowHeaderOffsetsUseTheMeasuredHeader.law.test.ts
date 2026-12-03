/**
 * LAW: ANYTHING PLACED BELOW THE GLOBAL HEADER READS THE HEADER'S MEASURED
 * HEIGHT (2026-12-03, World Hub parity).
 *
 * GlobalHeader publishes its real rendered height, status-bar inset and the
 * legacy Home Screen clearance included, as --ca-global-header-height (or
 * --ca-in-tab-header-height inside a "+" tab). On World Hub, ten surfaces had
 * guessed the header's bottom as `env(safe-area-inset-top) + N px` and slid
 * behind the header when it grew. Club Arena's lobby already reads the
 * measured value; this law keeps it that way.
 *
 * Fails when a top offset combines the status-bar inset with a literal of
 * 40px or more without reading the measured header height. The allowlist
 * holds the remaining matches, each with the reason it is not a position
 * below the global header.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';

const ROOT = join(__dirname, '..');
const TOP_PROPERTY =
  /(?:^|[\s{;'"(,])(top|inset|scroll-margin-top|scroll-padding-top|scrollMarginTop)['"]?\s*:/;

// file -> why its inset-based offset is not a position below the global header
const ALLOWED = new Map<string, string>([
  ['src/components/common/Toast.css', 'toast layer above every page chrome'],
  [
    'src/components/table/TableChat.css',
    'table page: AppLayout hides the global header; 54px is the 42px tab bar + 12px',
  ],
  [
    'src/components/table/TableHUD.css',
    'table page: AppLayout hides the global header; 54px is the 42px tab bar + 12px',
  ],
  [
    'src/components/tournament/TournamentHUD.css',
    'table page: AppLayout hides the global header; 54px is the tab bar + clearance',
  ],
  [
    'src/pages/MultiTablePage.css',
    'table strip page: the global header is hidden and only appears in-tab with no inset',
  ],
]);

function walk(dir: string, out: string[]): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) walk(path, out);
    else if (/\.(ts|tsx|css|js|jsx)$/.test(entry.name)) out.push(relative(ROOT, path));
  }
  return out;
}

const files = walk(join(ROOT, 'src'), []);

describe('below-header offsets use the measured header height', () => {
  it('no top offset guesses the header bottom from the status-bar inset', () => {
    const offenders: string[] = [];
    for (const file of files) {
      if (ALLOWED.has(file)) continue;
      readFileSync(join(ROOT, file), 'utf8')
        .split('\n')
        .forEach((line, index) => {
          if (!TOP_PROPERTY.test(line) || !line.includes('safe-area-inset-top')) return;
          if (/--ca-global-header-height|--ca-in-tab-header-height/.test(line)) return;
          const literals = [...line.matchAll(/(\d+(?:\.\d+)?)px/g)].map((match) =>
            Number(match[1])
          );
          if (literals.some((value) => value >= 40))
            offenders.push(`${file}:${index + 1}  ${line.trim()}`);
        });
    }
    expect(offenders).toEqual([]);
  });

  it('the allowlist only names files that still need it', () => {
    for (const file of ALLOWED.keys()) {
      expect(readFileSync(join(ROOT, file), 'utf8')).toContain('safe-area-inset-top');
    }
  });

  it('the header still publishes its measured height', () => {
    const header = readFileSync(join(ROOT, 'src/components/navigation/GlobalHeader.tsx'), 'utf8');
    expect(header).toContain("root.style.setProperty('--ca-global-header-height', height)");
    expect(header).toContain('new ResizeObserver(publishHeight)');
  });
});
