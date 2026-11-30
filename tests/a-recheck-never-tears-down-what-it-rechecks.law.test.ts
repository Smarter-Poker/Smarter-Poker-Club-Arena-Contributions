/**
 * A RECHECK NEVER TEARS DOWN WHAT IT RECHECKS (Dan 2026-11-29)
 *
 * Dan: the Player Management page "KEEPS RESETTING" and glitches over and
 * over; find every bug of that family, fix it at the root and make sure it
 * cannot come back.
 *
 * The family: GAME_MANAGEMENT_ACCESS_CHANGED carries `recheck: true` when
 * nothing is known to have changed - a tab return, a network return, an
 * account-channel rejoin (src/hooks/useProfileAccountSync.ts), relayed to
 * every open tab. Each listener that answered a recheck like a real change
 * tore something down: ClubPrivateDataBoundary and AgentDashboardPage
 * restarted their pages, the cashier statement revoked itself and cancelled
 * a download on the server, the operations readings blanked, the menu and
 * rail doors vanished and came back, and Table Management sent its five
 * board reads past its rate limit.
 *
 * The law: every subscriber of GAME_MANAGEMENT_ACCESS_CHANGED in src/ that
 * revokes, cancels, clears what is on screen, bumps a key, generation or
 * revision, or forces an immediate refresh, must handle `recheck` BEFORE it
 * does so. A subscriber handed a function by name cannot be read here, so it
 * is listed below with the reason it only re-reads quietly. A file that names
 * the event without a subscription this scanner can read fails, so a new
 * subscriber cannot slip past in a shape it does not know.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..');
const EVENT = 'GAME_MANAGEMENT_ACCESS_CHANGED';

/** Files that name the event only to declare or emit it. */
const DECLARE_OR_EMIT_ONLY = new Set([
  'src/core/MasterBus.ts',
  'src/hooks/useProfileAccountSync.ts',
  'src/hooks/useGameManagementRealtime.ts',
  'src/services/PostgresSyncHooks.ts',
]);

/** Subscribers handed a named function, and why that function is quiet. */
const QUIET_BY_NAME: Record<string, string> = {
  'src/contexts/ClubWorkspaceContext.tsx::refresh':
    'request(false): one coalesced silent re-check of the verified pair; a failed one keeps the verified page (tests/a-failed-recheck-keeps-the-verified-club.law.test.tsx)',
};

const DANGEROUS: Array<[string, RegExp]> = [
  ['revokes', /\brevoke\w*\s*\(/],
  ['cancels', /\bcancel\w*\s*\(/],
  ['drops an export', /\bdropExport\s*\(/],
  [
    'bumps a key, generation or revision',
    /\bset\w*(?:Generation|Revision|ReloadTick|Key|Epoch|Tick)\s*\(/,
  ],
  ['forces an immediate refresh', /\b\w+Now\s*\(/],
  ['forces a read past its cache', /\bforce\s*:\s*true/],
  ['invalidates a scope', /\binvalidate\w*\s*\(/],
  ['clears what is on screen', /\bset\w+\(\s*(?:null|false|\[\]|''|""|0)\s*\)/],
  ['reloads', /\breload\s*\(\s*\)/],
];

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.tsx?$/.test(name) && !/\.(test|spec)\.tsx?$/.test(name) ? [path] : [];
  });
}

/** Source with comments blanked, strings kept, offsets unchanged. */
function codeOnly(source: string): string {
  let out = '';
  let i = 0;
  let quote: string | null = null;
  while (i < source.length) {
    const ch = source[i];
    const next = source[i + 1];
    if (quote) {
      out += ch;
      if (ch === '\\') {
        out += next ?? '';
        i += 2;
        continue;
      }
      if (ch === quote) quote = null;
      i += 1;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
      out += ch;
      i += 1;
      continue;
    }
    if (ch === '/' && next === '/') {
      while (i < source.length && source[i] !== '\n') {
        out += ' ';
        i += 1;
      }
      continue;
    }
    if (ch === '/' && next === '*') {
      const end = source.indexOf('*/', i + 2);
      const stop = end === -1 ? source.length : end + 2;
      out += source.slice(i, stop).replace(/[^\n]/g, ' ');
      i = stop;
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

/** The text between the parenthesis at `open` and its partner. */
function argumentsAt(code: string, open: number): string {
  let depth = 0;
  for (let i = open; i < code.length; i++) {
    if (code[i] === '(') depth += 1;
    else if (code[i] === ')') {
      depth -= 1;
      if (depth === 0) return code.slice(open + 1, i);
    }
  }
  return code.slice(open + 1);
}

function splitFirstArgument(args: string): [string, string] {
  let depth = 0;
  for (let i = 0; i < args.length; i++) {
    const ch = args[i];
    if ('([{'.includes(ch)) depth += 1;
    else if (')]}'.includes(ch)) depth -= 1;
    else if (ch === ',' && depth === 0) return [args.slice(0, i), args.slice(i + 1)];
  }
  return [args, ''];
}

interface Site {
  file: string;
  line: number;
  handler: string;
}

function accessSites(file: string, code: string): Site[] {
  const literal = new RegExp(`['"]${EVENT}['"]`);
  const arrays = [...code.matchAll(/const\s+(\w+)\s*=\s*\[([^\]]*)\]/g)]
    .filter((match) => literal.test(match[2]))
    .map((match) => match[1]);
  const sites: Site[] = [];
  for (const call of code.matchAll(
    /\b(?:masterBus\.subscribe(?:Debounced)?|useMasterBusSubscriptions?)\s*\(/g
  )) {
    const open = (call.index ?? 0) + call[0].length - 1;
    const [first, rest] = splitFirstArgument(argumentsAt(code, open));
    const before = code.slice(Math.max(0, (call.index ?? 0) - 160), call.index);
    const viaArray = arrays.some(
      (name) =>
        new RegExp(`\\b${name}\\b`).test(first) ||
        new RegExp(`\\b${name}\\.map\\(\\s*\\(?\\s*\\w+\\s*\\)?\\s*=>\\s*$`).test(before.trimEnd())
    );
    if (!literal.test(first) && !viaArray) continue;
    sites.push({
      file,
      line: code.slice(0, call.index).split('\n').length,
      handler: rest.trim(),
    });
  }
  return sites;
}

const files = sources(join(ROOT, 'src'))
  .map((path) => ({ file: relative(ROOT, path).replace(/\\/g, '/'), path }))
  .filter(({ path }) => readFileSync(path, 'utf8').includes(EVENT));
const sites = files.flatMap(({ file, path }) =>
  accessSites(file, codeOnly(readFileSync(path, 'utf8')))
);

describe('a recheck never tears down what it rechecks', () => {
  it('finds the subscribers it is meant to guard', () => {
    // A scanner that finds nothing passes everything (CLAUDE.md 10.86).
    const guarded = new Set(sites.map((site) => site.file));
    for (const file of [
      'src/components/auth/ClubPrivateDataBoundary.tsx',
      'src/pages/AgentDashboardPage.tsx',
      'src/hooks/useCashierStatement.ts',
      'src/hooks/useClubOperationsOverview.ts',
      'src/pages/GameManagementPage.tsx',
      'src/components/navigation/HamburgerMenu.tsx',
      'src/components/navigation/ArenaSectionRail.tsx',
      'src/contexts/ClubWorkspaceContext.tsx',
    ])
      expect(guarded.has(file), `${file} subscribes to ${EVENT}`).toBe(true);
  });

  it('every file that names the event is a known declarer/emitter or a readable subscriber', () => {
    const withSites = new Set(sites.map((site) => site.file));
    const unreadable = files
      .map(({ file }) => file)
      .filter((file) => !DECLARE_OR_EMIT_ONLY.has(file) && !withSites.has(file));
    expect(
      unreadable,
      `these files name ${EVENT} but no subscription could be read: write it as masterBus.subscribe(...), ` +
        'useMasterBusSubscription(s)(...) or a const array of event names, or list the file above if it only emits'
    ).toEqual([]);
  });

  it('every subscriber handles a recheck before it revokes, cancels, clears, bumps or forces', () => {
    const offenders: string[] = [];
    for (const site of sites) {
      const named = /^[A-Za-z_$][\w$]*$/.test(site.handler.split(',')[0].trim());
      if (named) {
        const key = `${site.file}::${site.handler.split(',')[0].trim()}`;
        if (!QUIET_BY_NAME[key])
          offenders.push(
            `${site.file}:${site.line} hands the event to a function by name; list it in QUIET_BY_NAME with why it is quiet`
          );
        continue;
      }
      const first = DANGEROUS.map(([what, pattern]) => {
        const match = pattern.exec(site.handler);
        return match ? { what, at: match.index } : null;
      })
        .filter((hit): hit is { what: string; at: number } => hit !== null)
        .sort((a, b) => a.at - b.at)[0];
      if (!first) continue;
      const recheck = site.handler.search(/\brecheck/);
      if (recheck === -1 || recheck > first.at)
        offenders.push(
          `${site.file}:${site.line} ${first.what} without first handling payload.recheck`
        );
    }
    expect(offenders).toEqual([]);
  });

  it('every quiet-by-name entry is still a subscriber', () => {
    const found = new Set(
      sites.map((site) => `${site.file}::${site.handler.split(',')[0].trim()}`)
    );
    for (const key of Object.keys(QUIET_BY_NAME))
      expect(found.has(key), `${key} no longer subscribes; remove it from the list`).toBe(true);
  });

  it('the scanner refuses the shape that shipped', () => {
    // The 2026-11-29 cashier handler, verbatim in shape: no recheck, revokes.
    const shipped = codeOnly(`
      const ACCESS_EVENTS = ['MEMBER_ROLE_CHANGED', '${EVENT}'] as const;
      const offs = [
        ...ACCESS_EVENTS.map((type) =>
          masterBus.subscribe(type, (event) => {
            const payload = payloadOf(event);
            if (!sameClub(payload)) return;
            revoke('access_changed');
            setReloadTick((t) => t + 1);
          })
        ),
      ];
      useMasterBusSubscription('${EVENT}', () => {
        if (unionRouteRef) setAuthorityRevision((current) => current + 1);
      });
    `);
    const found = accessSites('fixture.ts', shipped);
    expect(found).toHaveLength(2);
    for (const site of found) {
      const hit = DANGEROUS.some(([, pattern]) => pattern.test(site.handler));
      expect(hit).toBe(true);
      expect(site.handler.search(/\brecheck/)).toBe(-1);
    }
  });
});
