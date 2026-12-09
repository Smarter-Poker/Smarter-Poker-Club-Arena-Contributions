/**
 * POKERATLAS ALERTS JOIN THE MAC OUTAGE (2026-12-09).
 *
 * The PokerAtlas scraper runs only on the Mac Studio: its site sits behind
 * Cloudflare and only the Mac's real browser session gets through, so the
 * 2026-12-08 move off the Mac was stopped. 20261209014007 maps both PokerAtlas
 * alert producers to the Mac (smarter_private.reliability_producer_hosts), so a
 * Mac outage stays one incident instead of the host alert plus a stale alert
 * plus one dead alert per two-hour check, as on 2026-12-07.
 *
 * The workers scraper watchdog runs on the VM; its mapping is right only while
 * every source it watches runs on the Mac. These pins hold the mapping and that
 * reason together: if the watchdog gains a source, or PokerAtlas gains a second
 * writer outside the Mac, this fails until the mapping is revisited.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '..');
const FILE = '20261209014007_pokeratlas_alerts_join_the_mac_outage.sql';
const sql = readFileSync(join(ROOT, 'supabase/migrations', FILE), 'utf8');

describe('PokerAtlas alerts join the Mac outage', () => {
  it('maps both PokerAtlas producers to the Mac as data, in one bounded transaction', () => {
    expect(sql.match(/^BEGIN;$/gm)).toHaveLength(1);
    expect(sql.match(/^COMMIT;$/gm)).toHaveLength(1);
    expect(sql).toMatch(/^-- @live-proof: /m);
    const insert = sql.slice(
      sql.indexOf('INSERT INTO smarter_private.reliability_producer_hosts'),
      sql.indexOf('ON CONFLICT (source)')
    );
    const rows = [...insert.matchAll(/\('([^']+)', 'ops-mac-studio'/g)].map((m) => m[1]).sort();
    expect(rows).toEqual(['local.pokeratlas-runtime', 'workers.scraper-watchdog']);
    // Data only: the join logic stays where 20261208225116 put it.
    expect(sql.replace(/--[^\n]*/g, '')).not.toMatch(
      /CREATE (OR REPLACE )?FUNCTION|cron\.schedule/i
    );
  });

  it('the workers watchdog watches only pokeratlas, the reason its alerts are the Mac', () => {
    // The workers repo is not in this checkout; its route's source list is
    // quoted in the migration header and pinned here so a change to it is a
    // deliberate edit to this mapping too.
    expect(sql).toContain("src/routes/scraper-watchdog.ts: for source of ['pokeratlas']");
  });

  it('PokerAtlas still has exactly one writer, the Mac LaunchAgent', () => {
    // No workflow, compose file or service in this repository runs the
    // PokerAtlas daemon: if one appears, the scraper is no longer Mac-only and
    // this mapping must be revisited in the same change.
    const wf = readdirSync(join(ROOT, '.github/workflows'))
      .map((f) => readFileSync(join(ROOT, '.github/workflows', f), 'utf8'))
      .join('\n');
    expect(wf).not.toMatch(/pokeratlas-live-daemon|pokeratlas-daemon/);
    expect(sql).toContain('com.smarter-poker.pokeratlas-daemon');
  });
});
