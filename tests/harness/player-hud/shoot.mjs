/**
 * SMARTER HUD RENDER HARNESS (2026-12-03)
 *
 *   node tests/harness/player-hud/shoot.mjs [outDir]            default outDir: /home/claude/hud-screens
 *   HUD_FONT_DIR=/path/to/woff2 node tests/harness/player-hud/shoot.mjs
 *
 * Renders the real table components with the real stylesheets and made-up players (scene.tsx, fixtures.ts),
 * the engine stood in by fixtures, and writes PNG screenshots of: the seat plates, the player sheet on each
 * tab, the "?" panel, the locked key, the trial key, My Stats, and the table with the HUD unavailable.
 * It then measures every plate against the seat elements it must never cover and prints what it found.
 *
 * Follows scripts/dev/measure-seat-avatar-art.mjs: one esbuild bundle, the repo's own CSS inlined, a
 * Playwright page, every network request answered locally. Nothing reaches a live service.
 * Browser: Playwright's chromium, or the Chrome at CHROME_PATH / /usr/bin/google-chrome when that is absent.
 * Fonts: Roboto Condensed, Rajdhani and Inter must be installed, or supplied as woff2 through HUD_FONT_DIR
 * (files named like @fontsource's: roboto-condensed-latin-700-normal.woff2). Without them the numerals
 * render in a wider fallback face and the plate widths are not the real ones.
 */
import { chromium } from 'playwright';
import { buildSync } from 'esbuild';
import { readFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import { resolve, dirname, extname } from 'node:path';

const ROOT = process.cwd();
const OUT = resolve(process.argv[2] || '/home/claude/hud-screens');
mkdirSync(OUT, { recursive: true });
const art = (name) => resolve(ROOT, 'tests/e2e/fixtures/table-art', name);
const MIME = {
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.jpg': 'image/jpeg',
  '.woff2': 'font/woff2',
};

/* Inline @imports, and turn every relative url() into a data URI so painted chrome survives a <style> tag. */
const readStyle = (file) => {
  const abs = resolve(ROOT, file);
  return readFileSync(abs, 'utf8')
    .replace(/^\s*@import\s+(?:url\()?['"]([^'"]+)['"]\)?\s*;/gm, (_, imported) =>
      /^https?:/.test(imported) ? '' : readStyle(resolve(dirname(abs), imported))
    )
    .replace(/url\(\s*['"]?(\.{1,2}\/[^'")]+)['"]?\s*\)/g, (whole, rel) => {
      const target = resolve(dirname(abs), rel.split(/[?#]/)[0]);
      if (!existsSync(target) || !MIME[extname(target)]) return whole;
      return `url(data:${MIME[extname(target)]};base64,${readFileSync(target).toString('base64')})`;
    });
};

const bundled = buildSync({
  entryPoints: ['tests/harness/player-hud/entry.tsx'],
  jsx: 'automatic',
  outfile: 'player-hud-harness.js',
  bundle: true,
  write: false,
  metafile: true,
  format: 'iife',
  platform: 'browser',
  logLevel: 'error',
  loader: {
    '.css': 'empty',
    '.png': 'dataurl',
    '.webp': 'dataurl',
    '.svg': 'dataurl',
    '.jpg': 'dataurl',
  },
  define: {
    'import.meta.env': JSON.stringify({
      VITE_SUPABASE_URL: 'https://fixture.supabase.co',
      VITE_SUPABASE_ANON_KEY: 'local-fixture',
      VITE_MEDIA_BASE: 'https://smarter.poker/hub/club-arena/',
      BASE_URL: '/hub/club-arena/',
      DEV: true,
    }),
    'process.env.NODE_ENV': '"test"',
  },
});
const bundle = bundled.outputFiles.find((file) => file.path.endsWith('.js')).text;
const css = [
  'src/styles/club-engine.css',
  'src/styles/animations.css',
  'src/styles/metallic-popups.css',
  'src/styles/reducedMotion.css',
  'src/pages/MultiTablePage.css',
  'src/components/table/TableTabBar.css',
  'src/pages/TablePage.css',
  'src/components/table/ActionPanel.css',
  ...Object.keys(bundled.metafile.inputs).filter((file) => file.endsWith('.css')),
  'src/components/table/TableChat.css',
  'src/components/table/TableVisualHotfix.css',
]
  .filter((file, index, all) => all.indexOf(file) === index)
  .map(readStyle)
  .join('\n');

const fontDir = process.env.HUD_FONT_DIR;
const FAMILY = { 'roboto-condensed': 'Roboto Condensed', rajdhani: 'Rajdhani', inter: 'Inter' };
const fontCss =
  fontDir && existsSync(fontDir)
    ? readdirSync(fontDir)
        .map((name) => {
          const match = name.match(
            /^(roboto-condensed|rajdhani|inter)-latin-(\d{3})-normal\.woff2$/
          );
          if (!match) return '';
          const data = readFileSync(resolve(fontDir, name)).toString('base64');
          return `@font-face{font-family:'${FAMILY[match[1]]}';font-weight:${match[2]};font-style:normal;src:url(data:font/woff2;base64,${data}) format('woff2');}`;
        })
        .join('\n')
    : '';

let browser;
try {
  browser = await chromium.launch();
} catch {
  browser = await chromium.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
  });
}

const ORIGIN = 'https://smarter.poker/hub/club-arena/';
/* A headless page on a busy machine sometimes never runs the bundle; a fresh page does. Three tries. */
async function open(options) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await openOnce(options);
    } catch (error) {
      if (attempt >= 3) throw error;
      console.log(`note: page did not come up (attempt ${attempt}); trying a fresh one`);
    }
  }
}
async function openOnce({
  width,
  height,
  seats,
  hud = 'vip',
  spectator = false,
  jackpot = 'none',
  actions = 'some',
  dealer = 0,
  hint = 'seen',
  format = 'cash',
  hole = 2,
  trialLeft = 12,
  connected = 'true',
  box = false,
}) {
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 2 });
  const file = (path) => (route) => {
    const target = path(new URL(route.request().url()));
    return target && existsSync(target)
      ? route.fulfill({
          body: readFileSync(target),
          contentType: MIME[extname(target)] || 'application/octet-stream',
        })
      : route.fulfill({ status: 404, body: '' });
  };
  if (process.env.HUD_DEBUG) {
    page.on('pageerror', (error) => console.log('pageerror:', String(error).slice(0, 400)));
    page.on(
      'console',
      (message) =>
        message.type() === 'error' && console.log('console:', message.text().slice(0, 300))
    );
  }
  await page.route('**/*', (route) => route.fulfill({ status: 404, body: '' }));
  await page.route('**/avatars/table/**', (route) =>
    route.fulfill({
      body: readFileSync(
        art(
          route.request().url().includes('aztec') ? 'vip_aztec_warrior@2x.webp' : 'vip_wolf@2x.webp'
        )
      ),
      contentType: 'image/webp',
    })
  );
  await page.route(
    '**/cards/**',
    file((url) => {
      const rel = url.pathname.split('/cards/')[1];
      const webp = resolve(ROOT, 'public/cards', rel);
      return existsSync(webp)
        ? webp
        : resolve(ROOT, 'public/cards', rel.replace(/\.webp$/, '.png'));
    })
  );
  await page.route(
    '**/hub/club-arena/images/**',
    file((url) => resolve(ROOT, 'public/images', url.pathname.split('/images/')[1]))
  );
  await page.route(
    '**/assets/club-buttons/**',
    file((url) =>
      resolve(ROOT, 'public/assets/club-buttons', url.pathname.split('/assets/club-buttons/')[1])
    )
  );
  await page.route(
    '**/storage/v1/object/public/assets/buttons/black/**',
    file((url) => art(url.pathname.split('/').pop()))
  );
  await page.route('**/rest/v1/**', (route) => {
    const request = route.request();
    // The seat plates' tag marks (2026-12-05): the viewer's own tags on two seated opponents.
    if (
      request.url().includes('/player_notes') &&
      request.method() === 'GET' &&
      decodeURIComponent(request.url()).includes('target_user_id=in.')
    ) {
      return route.fulfill({
        json: [
          { target_user_id: 'p2', tags: ['Calls Too Much', 'Loose'] },
          { target_user_id: 'p6', tags: ['Tilts'] },
        ],
      });
    }
    // Hands Vs You (2026-12-05): two made-up hands the viewer played with the opponent.
    if (request.url().includes('/hand_history') && request.method() === 'GET') {
      // The viewer and every made-up opponent, so whichever plate is opened has hands to list.
      const players = ['viewer', 'p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7', 'p8'].map(
        (userId, i) => ({
          userId,
          seat: i + 1,
          username: userId,
          startingStack: 100,
          endingStack: i === 0 ? 112.5 : 100,
        })
      );
      const row = (id, handNumber, minutesAgo) => ({
        id,
        created_at: new Date(Date.now() - minutesAgo * 60000).toISOString(),
        started_at: new Date(Date.now() - minutesAgo * 60000).toISOString(),
        table_id: '00000000-0000-4000-8000-0000000000aa',
        tournament_id: null,
        hand_number: handNumber,
        pot_size: 25,
        community_cards: [],
        players,
        actions: [],
        winners: [{ userId: 'viewer', amount: 25 }],
        game_variant: 'nlh',
        small_blind: 0.5,
        big_blind: 1,
        rake_amount: 0,
        button_seat: 1,
      });
      return route.fulfill({ json: [row('h1', 1204871, 4), row('h2', 1204650, 19)] });
    }
    // My Notes (wave 3): the name index, the library page and the opponents' names.
    const decoded = decodeURIComponent(request.url());
    if (decoded.includes('/player_notes') && decoded.includes('select=target_user_id&')) {
      return route.fulfill({ json: ['p2', 'p4', 'p6'].map((id) => ({ target_user_id: id })) });
    }
    if (decoded.includes('/player_notes') && decoded.includes('last_seen_at')) {
      const row = (id, target, notes, tags, color_label) => ({
        id,
        target_user_id: target,
        notes,
        tags,
        color_label,
        updated_at: new Date().toISOString(),
        last_seen_at: null,
      });
      return route.fulfill({
        headers: { 'content-range': '0-2/3', 'access-control-expose-headers': 'content-range' },
        json: [
          row(
            'n2',
            'p2',
            'Calls Wide From The Blinds. Folded The River To A Big Bet Twice.',
            ['Calls Too Much', 'Loose'],
            'orange'
          ),
          row('n6', 'p6', 'Shoves Light After Losing A Big Pot.', ['Tilts'], 'red'),
          row('n4', 'p4', '', ['Tight', 'Passive'], 'blue'),
        ],
      });
    }
    if (decoded.includes('/profiles')) {
      const names = { p2: 'RiverFox', p4: 'NorthStar', p6: 'LuckyAce' };
      return route.fulfill({
        json: Object.entries(names).map(([id, name]) => ({
          id,
          username: name,
          display_name: name,
          arena_name: name,
          avatar_url: null,
        })),
      });
    }
    if (request.url().includes('/player_notes') && request.method() === 'GET') {
      const one = (request.headers().accept || '').includes('vnd.pgrst.object');
      const note = {
        id: 'note-1',
        notes: 'Calls Wide From The Blinds. Folded The River To A Big Bet Twice.',
        color_label: 'orange',
        tags: ['Loose', 'Station'],
      };
      return route.fulfill({ json: one ? note : [note] });
    }
    return route.fulfill({ json: [] });
  });
  await page.route(`${ORIGIN}__player_hud`, (route) =>
    route.fulfill({
      contentType: 'text/html',
      body:
        `<html data-seats="${seats}" data-hud="${hud}" data-spectator="${spectator}" data-jackpot="${jackpot}" data-actions="${actions}" data-dealer="${dealer}" data-hint="${hint}" data-format="${format}" data-hole="${hole}" data-trial-left="${trialLeft}" data-connected="${connected}" data-box="${box}">` +
        `<head><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">` +
        `<style>${fontCss}\n${css}</style></head><body><div id="root"></div></body></html>`,
    })
  );
  await page.goto(`${ORIGIN}__player_hud`, { waitUntil: 'domcontentloaded' });
  // A local session for the made-up viewer (an unsigned token, read only by this page), so the reads that
  // check who is signed in (Hands Vs You) answer for the fixture viewer.
  await page.evaluate(() => {
    const part = (value) => btoa(JSON.stringify(value)).replace(/=+$/, '');
    const token = `${part({ alg: 'none' })}.${part({ sub: 'viewer', exp: 4102444800 })}.x`;
    // A whole session shape, or the auth client discards it as invalid when it starts.
    localStorage.setItem(
      'smarter-poker-auth',
      JSON.stringify({
        access_token: token,
        refresh_token: 'fixture',
        token_type: 'bearer',
        expires_in: 3600,
        expires_at: 4102444800,
        user: { id: 'viewer', aud: 'authenticated', role: 'authenticated' },
      })
    );
  });
  await page.addScriptTag({ content: bundle });
  try {
    await page.waitForFunction(
      (n) => document.querySelectorAll('.seat__avatar-img').length === n,
      seats,
      { timeout: 15000 }
    );
  } catch (error) {
    await page.close();
    throw error;
  }
  await page
    .waitForFunction(
      () =>
        [...document.querySelectorAll('.seat__avatar-img')].every(
          (i) => i.complete && i.naturalWidth > 0
        ),
      null,
      { timeout: 15000 }
    )
    .catch(() => console.log('note: a portrait did not finish decoding; shooting anyway'));
  await page.evaluate(() => document.fonts.ready);
  if (hud === 'vip' || hud === 'trial')
    await page.waitForSelector(box ? '.hud-box' : '.hud-plate', { timeout: 15000 });
  if (hud === 'locked') await page.waitForSelector('.hud-key', { timeout: 15000 });
  // Portraits decode, the seats settle, then each plate takes its place; a plate that stepped aside
  // while the table was still settling returns to its lane two and a half seconds after it is free.
  await page.waitForTimeout(hud === 'vip' || hud === 'trial' ? 4200 : 1500);
  return page;
}

const shot = async (page, name) => {
  await page.waitForTimeout(350);
  await page.screenshot({ path: resolve(OUT, `${name}.png`) });
  console.log(`wrote ${resolve(OUT, `${name}.png`)}`);
};

/*
 * Every plate against what it must never cover. One line per overlap; none is the pass, and ANY overlap
 * fails the run (exit code 1) so a collision cannot come back unnoticed.
 *
 * A plate is measured as it is painted: the few pixels tucked behind its own name plate are not on show.
 * A plate that is standing down (every place taken; it is hidden and not tappable) covers nothing; it is
 * counted, and a view that is not marked `tight` fails on one too.
 */
const failures = [];
const standDowns = [];
async function audit(page, label, { tight = false, quiet = false } = {}) {
  const found = await page.evaluate(() => {
    const box = (element) => element.getBoundingClientRect();
    const hit = (a, b) =>
      a.width > 0 &&
      a.height > 0 &&
      b.width > 0 &&
      a.left < b.right - 0.5 &&
      b.left < a.right - 0.5 &&
      a.top < b.bottom - 0.5 &&
      b.top < a.bottom - 0.5;
    const plates = [...document.querySelectorAll('.hud-plate')];
    const out = [];
    const down = [];
    const docks = {};
    const guards = [
      ['cards', '.seat__card'],
      ['stack', '.seat__stack'],
      ['name', '.seat__name'],
      ['name plate', '.seat__info'],
      ['action tag', '.seat__action'],
      ['bet chips', '.seat__bet-chips'],
      ['dealer button', '.dealer-button'],
      ['blind tag', '.seat__position-badge'],
      ['board', '.community-cards__card'],
      ['pot', '.pot-area > *'],
      ['another plate', '.hud-plate'],
      ['corner tile', '.prev-hand-card, .tbc-widget, .chat-collapsed'],
      ['the top bar', '.table-tab-bar, .mtp-lobby-btn'],
      ['the jackpot banner', '.bbj-widget'],
      ['HUD key', '.hud-key'],
      ['the hint', '.hud-hint'],
    ];
    const shown = (plate) => {
      const mine = box(plate);
      const info = plate.parentElement?.querySelector(':scope > .seat__info');
      const dock = plate.dataset.dock;
      if (!info) return mine;
      const own = box(info);
      if (dock === 'under') {
        const top = Math.max(mine.top, own.bottom);
        return new DOMRect(mine.left, top, mine.width, Math.max(0, mine.bottom - top));
      }
      if (dock === 'beside') {
        const left = Math.max(mine.left, own.right);
        return new DOMRect(left, mine.top, Math.max(0, mine.right - left), mine.height);
      }
      if (dock === 'beside-left') {
        const right = Math.min(mine.right, own.left);
        return new DOMRect(mine.left, mine.top, Math.max(0, right - mine.left), mine.height);
      }
      return mine;
    };
    for (const plate of plates) {
      const who = plate.getAttribute('aria-label')?.split(' Smarter HUD')[0];
      const dock = plate.dataset.dock;
      const kind = `${dock}${plate.dataset.column ? ' column' : ''}${plate.dataset.compact ? ' compact' : ''}`;
      docks[kind] = (docks[kind] ?? 0) + 1;
      if (dock === 'none' || getComputedStyle(plate).visibility === 'hidden') {
        down.push(who);
        continue;
      }
      const mine = shown(plate);
      // Every number on a showing plate carries its short name, and the name is drawn.
      for (const stat of plate.querySelectorAll('.hud-plate__stat')) {
        if (getComputedStyle(stat).display === 'none') continue;
        const name = stat.querySelector('.hud-plate__label');
        if (!name || name.getBoundingClientRect().width < 4 || !name.textContent.trim())
          out.push(`${who}: a number shows without its name`);
      }
      if (mine.left < -0.5 || mine.right > innerWidth + 0.5)
        out.push(`${who}: off the screen edge (${mine.left.toFixed(1)}..${mine.right.toFixed(1)})`);
      for (const [what, selector] of guards) {
        for (const other of document.querySelectorAll(selector)) {
          if (other === plate || plate.contains(other)) continue;
          if (other.classList.contains('hud-plate') && other.dataset.dock === 'none') continue;
          const theirs = other.classList.contains('hud-plate') ? shown(other) : box(other);
          if (hit(mine, theirs)) out.push(`${who}: plate overlaps ${what}`);
        }
      }
      // A portrait's box has clear margin round the painted bust: the bust is what must stay clear.
      for (const bust of document.querySelectorAll('.seat__avatar-img')) {
        const b = box(bust);
        const painted = new DOMRect(
          b.left + b.width * 0.2,
          b.top + b.height * 0.14,
          b.width * 0.6,
          b.height * 0.86
        );
        if (hit(mine, painted)) out.push(`${who}: plate overlaps a portrait`);
      }
    }
    for (const [name, selector] of [
      ['HUD key', '.hud-key'],
      ['the hint', '.hud-hint'],
      ['the trial line', '.hud-key__trial'],
    ]) {
      const element = document.querySelector(selector);
      if (!element) continue;
      const mine = box(element);
      if (mine.left < -0.5 || mine.right > innerWidth + 0.5) out.push(`${name}: off the screen`);
      for (const [what, selector2] of [
        ['cards', '.seat__card'],
        ['name plate', '.seat__info'],
        ['a portrait', '.seat__avatar-img'],
        ['corner tile', '.prev-hand-card, .tbc-widget, .chat-collapsed'],
        ['action tag', '.seat__action'],
        ['bet chips', '.seat__bet-chips'],
        ['dealer button', '.dealer-button'],
        ['the action bar', '.action-panel-wrapper button'],
      ]) {
        for (const other of document.querySelectorAll(selector2)) {
          if (hit(mine, box(other))) out.push(`${name} overlaps ${what}`);
        }
      }
    }
    const broken = [...document.images].filter(
      (image) => image.complete && image.naturalWidth === 0 && box(image).width > 0
    ).length;
    if (broken) out.push(`${broken} broken image(s) on the page`);
    const portraits = [...document.querySelectorAll('.seat__avatar-img')].map((image) =>
      Math.round(box(image).height)
    );
    const sizes = plates
      .filter((plate) => plate.dataset.dock !== 'none')
      .map((plate) => {
        const num = plate.querySelector('.hud-plate__num');
        const label = plate.querySelector('.hud-plate__label');
        return `${num ? parseFloat(getComputedStyle(num).fontSize) : 0}/${label ? parseFloat(getComputedStyle(label).fontSize) : 0}`;
      });
    return {
      plates: plates.length,
      out: [...new Set(out)],
      down,
      docks,
      portraits,
      type: [...new Set(sizes)],
    };
  });
  if (process.env.HUD_DUMP) {
    const dump = await page.evaluate(() => {
      const r = (e) => {
        const b = e.getBoundingClientRect();
        return [b.left, b.top, b.right, b.bottom].map((v) => Math.round(v * 10) / 10).join(',');
      };
      const extra = [
        ...document.querySelectorAll(
          '.hud-key, .hud-hint, .seat__card--face, .tbc-widget, .action-panel-wrapper, .pot-area *'
        ),
      ].map((e) => ({ name: e.className.toString().slice(0, 40), info: r(e) }));
      return [
        ...extra,
        ...[...document.querySelectorAll('.seat')].map((seat) => ({
          name: seat.querySelector('.seat__name')?.textContent ?? '',
          info: seat.querySelector('.seat__info') ? r(seat.querySelector('.seat__info')) : null,
          img: seat.querySelector('.seat__avatar-img')
            ? r(seat.querySelector('.seat__avatar-img'))
            : null,
          tag: seat.querySelector('.seat__action') ? r(seat.querySelector('.seat__action')) : null,
          chips: seat.querySelector('.seat__bet-chips')
            ? r(seat.querySelector('.seat__bet-chips'))
            : null,
          plate: seat.querySelector('.hud-plate')
            ? r(seat.querySelector('.hud-plate')) +
              ' ' +
              seat.querySelector('.hud-plate').dataset.dock
            : null,
        })),
      ];
    });
    for (const row of dump) console.log('  ', JSON.stringify(row));
    // Why a plate stood down: what is in each of its places.
    const why = await page.evaluate(() => {
      const hit = (a, b) =>
        a.width > 0 &&
        b.width > 0 &&
        a.left < b.right - 1 &&
        b.left < a.right - 1 &&
        a.top < b.bottom - 1 &&
        b.top < a.bottom - 1;
      const out = [];
      for (const plate of document.querySelectorAll('.hud-plate[data-dock="none"]')) {
        const who = plate.getAttribute('aria-label')?.split(' Smarter HUD')[0];
        for (const dock of ['under', 'beside', 'beside-left', 'high', 'high-left', 'over']) {
          plate.dataset.dock = dock;
          const mine = plate.getBoundingClientRect();
          const found = [];
          for (const other of document.querySelectorAll(
            '.pot-area *, .community-cards__card, .seat__bet-chips, .dealer-button, .seat__card, .seat__info, .seat__action, .seat__position-badge, .hud-plate, .hud-key, .hud-hint, .prev-hand-card, .tbc-widget, .seat__avatar-img, .chat-collapsed, .table-tab-bar, .mtp-lobby-btn, .bbj-widget, .rabbit-hunt, .seat__bounty, .seat__net-win'
          )) {
            if (
              other === plate ||
              plate.contains(other) ||
              other.parentElement === plate.parentElement
            )
              continue;
            if (hit(mine, other.getBoundingClientRect()))
              found.push(
                String(other.className).split(' ')[0] +
                  '@' +
                  (other.closest('.seat')?.querySelector('.seat__name')?.textContent ?? '')
              );
          }
          const pageTop = (plate.closest('.table-page') ?? document.body).getBoundingClientRect()
            .top;
          if (mine.top < Math.max(0, pageTop)) found.push(`above-page-top(${Math.round(pageTop)})`);
          out.push(
            `${who} ${dock} [${Math.round(mine.left)},${Math.round(mine.top)},${Math.round(mine.right)},${Math.round(mine.bottom)}]: ${[...new Set(found)].join(' ') || 'free?'}`
          );
        }
        plate.dataset.dock = 'none';
      }
      return out;
    });
    for (const line of why) console.log('   why:', line);
  }
  const docks = Object.entries(found.docks)
    .map(([dock, count]) => `${count} ${dock}`)
    .join(', ');
  if (!quiet || found.out.length || found.down.length)
    console.log(
      `audit ${label}: ${found.plates} plates${docks ? ` (${docks})` : ''}, number/label type ${found.type.join(' ') || '-'}px, portrait heights ${[...new Set(found.portraits)].join('/')}px, ${found.out.length ? `OVERLAPS: ${found.out.join('; ')}` : 'no overlap'}${found.down.length ? `, STANDING DOWN: ${found.down.join(', ')}` : ''}`
    );
  for (const line of found.out) failures.push(`${label}: ${line}`);
  for (const who of found.down) {
    standDowns.push(`${label}: ${who}`);
    if (!tight) failures.push(`${label}: ${who}'s plate found no free place and stood down`);
  }
  return found;
}

/*
 * The same live page through every moment of a betting round: nobody has acted, every other chair has,
 * everybody has (a tag and a bet at every chair), with the dealer button at each chair in turn. Each
 * state is measured after the plates have re-placed themselves.
 */
// The dealer button slides for 0.6s and a tag springs in; a plate measures again once they have stopped,
// and a plate that moves lets its neighbours move in turn. A state is measured once every plate has kept
// its place for a full second (at most eight seconds), which is what a player is left looking at.
const SWEEP_SETTLE_MS = 1100;
async function quiet(page) {
  await page.waitForTimeout(SWEEP_SETTLE_MS);
  let last = '';
  let same = 0;
  for (let i = 0; i < 28 && same < 4; i++) {
    const now = await page.evaluate(() =>
      [...document.querySelectorAll('.hud-plate')]
        .map((plate) => {
          const box = plate.getBoundingClientRect();
          return `${plate.dataset.dock}${plate.dataset.column ?? ''}${plate.dataset.compact ?? ''}@${Math.round(box.left)},${Math.round(box.top)}`;
        })
        .join('|')
    );
    same = now === last ? same + 1 : 0;
    last = now;
    await page.waitForTimeout(250);
  }
}
async function sweep(page, label, seats, options) {
  let states = 0;
  let clean = 0;
  let down = 0;
  for (const actions of ['some', 'all', 'none']) {
    for (let dealer = 0; dealer < seats; dealer++) {
      await page.evaluate(
        ([a, d]) => {
          document.documentElement.dataset.actions = a;
          document.documentElement.dataset.dealer = String(d);
          window.dispatchEvent(new Event('hud-scene'));
        },
        [actions, dealer]
      );
      await quiet(page);
      const found = await audit(page, `${label} [tags ${actions}, button at chair ${dealer}]`, {
        ...options,
        quiet: true,
      });
      states += 1;
      if (!found.out.length) clean += 1;
      down += found.down.length;
    }
  }
  console.log(
    `sweep ${label}: ${clean} of ${states} table states with no overlap; of ${states * (await page.locator('.hud-plate').count())} plate placements, ${down} standing down`
  );
  await page.evaluate(() => {
    document.documentElement.dataset.actions = 'some';
    document.documentElement.dataset.dealer = '0';
    window.dispatchEvent(new Event('hud-scene'));
  });
  await quiet(page);
}

const VIEWS = [
  { key: '375x812-6max', width: 375, height: 812, seats: 6 },
  { key: '375x812-9max', width: 375, height: 812, seats: 9 },
  { key: '768x1024', width: 768, height: 1024, seats: 9 },
  { key: '1440x900', width: 1440, height: 900, seats: 9 },
];
const only = process.env.HUD_VIEWS ? process.env.HUD_VIEWS.split(',') : null;
const noSweep = !!process.env.HUD_NO_SWEEP;

/*
 * THE SEAT BOX (2026-12-07, HUD_BOX=1). For the owner's account an opponent's portrait gives way to a box of
 * numbers (src/components/hud/HudSeatBox.tsx). Every box is measured: each name and number must sit inside its
 * own cell with half a pixel to spare and not be cut short, every cell inside the box, and the box must touch
 * nothing on the table: no name plate (its own included), tag, bet, card, button, board, pot, corner tile,
 * other box or a portrait still on show.
 */
async function boxAudit(page, label) {
  const found = await page.evaluate(() => {
    const box = (el) => el.getBoundingClientRect();
    const hit = (a, b) =>
      a.width > 0 &&
      a.height > 0 &&
      b.width > 0 &&
      b.height > 0 &&
      a.left < b.right - 0.5 &&
      b.left < a.right - 0.5 &&
      a.top < b.bottom - 0.5 &&
      b.top < a.bottom - 0.5;
    const inside = (a, b, spare) =>
      a.left >= b.left + spare &&
      a.right <= b.right - spare &&
      a.top >= b.top + spare &&
      a.bottom <= b.bottom - spare;
    const guards = [
      ['cards', '.seat__card'],
      ['name plate', '.seat__info'],
      ['action tag', '.seat__action'],
      ['bet chips', '.seat__bet-chips'],
      ['dealer button', '.dealer-button'],
      ['blind tag', '.seat__position-badge'],
      ['board', '.community-cards__card'],
      ['pot', '.pot-area > *'],
      ['another box', '.hud-box'],
      ['corner tile', '.prev-hand-card, .tbc-widget, .chat-collapsed'],
      ['the top bar', '.table-tab-bar, .mtp-lobby-btn'],
      ['the jackpot banner', '.bbj-widget'],
      ['HUD key', '.hud-key'],
      ['the hint', '.hud-hint'],
      ['sitting-out badge', '.seat__sitout-badge'],
    ];
    const out = [];
    const boxes = [...document.querySelectorAll('.hud-box')];
    const sizes = [];
    for (const el of boxes) {
      const who = el.getAttribute('aria-label')?.split(' Smarter HUD')[0];
      const frame = box(el);
      sizes.push(`${Math.round(frame.width)}x${Math.round(frame.height)}`);
      if (frame.left < -0.5 || frame.right > innerWidth + 0.5 || frame.top < -0.5)
        out.push(`${who}: box off the screen`);
      for (const text of el.querySelectorAll('.hud-box__type, .hud-box__hands')) {
        if (!inside(box(text), frame, 0.5))
          out.push(`${who}: "${text.textContent}" outside the box`);
        if (text.scrollWidth > text.clientWidth + 0.5)
          out.push(`${who}: "${text.textContent}" cut short`);
      }
      for (const cell of el.querySelectorAll('.hud-box__cell')) {
        const c = box(cell);
        if (!inside(c, frame, 0)) out.push(`${who}: a cell outside the box`);
        for (const text of cell.querySelectorAll('.hud-box__label, .hud-box__num')) {
          if (!inside(box(text), c, 0.5))
            out.push(
              `${who}: "${text.textContent}" outside its cell (${box(text).width.toFixed(1)} in ${c.width.toFixed(1)})`
            );
        }
      }
      // The seat's own tag reads in the box's top line by design: it must stay above the grid of numbers.
      const grid = el.querySelector('.hud-box__grid');
      const gridBox = grid ? box(grid) : frame;
      for (const [what, selector] of guards) {
        for (const other of document.querySelectorAll(selector)) {
          if (other === el || el.contains(other)) continue;
          if (getComputedStyle(other).visibility === 'hidden') continue;
          const own = other.closest('.seat') === el.closest('.seat');
          if (own && other.matches('.seat__action, .seat__sitout-badge, .seat__card')) {
            if (hit(gridBox, box(other))) out.push(`${who}: its own ${what} covers the numbers`);
            continue;
          }
          if (hit(frame, box(other))) out.push(`${who}: box overlaps ${what}`);
        }
      }
      for (const bust of document.querySelectorAll('.seat__avatar-img')) {
        if (bust.closest('.seat--hud-box')) continue;
        const b = box(bust);
        const painted = new DOMRect(
          b.left + b.width * 0.2,
          b.top + b.height * 0.14,
          b.width * 0.6,
          b.height * 0.86
        );
        if (hit(frame, painted)) out.push(`${who}: box overlaps a portrait`);
      }
    }
    const hiddenPortraits = [...document.querySelectorAll('.seat--hud-box .seat__avatar')].filter(
      (a) => getComputedStyle(a).visibility !== 'hidden'
    ).length;
    if (hiddenPortraits) out.push(`${hiddenPortraits} portrait(s) still showing behind a box`);
    return { count: boxes.length, sizes: [...new Set(sizes)], out };
  });
  console.log(
    `box ${label}: ${found.count} boxes (${found.sizes.join(', ')}), ${found.out.length ? `PROBLEMS: ${found.out.join('; ')}` : 'clean'}`
  );
  for (const line of found.out) failures.push(`${label}: ${line}`);
  return found;
}

if (process.env.HUD_BOX === '1') {
  const views = [
    { key: '375x812-6max', width: 375, height: 812, seats: 6 },
    { key: '375x812-9max', width: 375, height: 812, seats: 9 },
    { key: '360x740-6max', width: 360, height: 740, seats: 6 },
    { key: '360x740-9max', width: 360, height: 740, seats: 9 },
    { key: '390x844-9max', width: 390, height: 844, seats: 9 },
    { key: '375x667-9max', width: 375, height: 667, seats: 9 },
    { key: '375x812-9max-omaha5', width: 375, height: 812, seats: 9, hole: 5 },
    { key: '768x1024', width: 768, height: 1024, seats: 9 },
    { key: '1440x900', width: 1440, height: 900, seats: 9 },
  ];
  for (const view of views) {
    if (only && !only.includes(view.key)) continue;
    const page = await open({ ...view, hud: 'vip', box: true });
    await page.waitForTimeout(800);
    // The fixture deals its bets before the boxes come up, and a landed bet keeps its place for the street.
    // Clear them and deal again, as the next street of a real hand would, before the measure and the picture.
    for (const actions of ['none', 'some']) {
      await page.evaluate((a) => {
        document.documentElement.dataset.actions = a;
        document.documentElement.dataset.dealer = '0';
        window.dispatchEvent(new Event('hud-scene'));
      }, actions);
      await page.waitForTimeout(900);
    }
    await boxAudit(page, `${view.key}`);
    await shot(page, `${view.key}-box`);
    if (!noSweep) {
      let states = 0;
      let clean = 0;
      let shotOne = false;
      // 'none' first: the fixture's bets were placed before the boxes came up, and a landed bet keeps its
      // place for the street. Cleared and dealt again, every bet is placed with the boxes on the table, as a
      // real hand's bets are.
      for (const actions of ['none', 'some', 'all']) {
        for (let dealer = 0; dealer < view.seats; dealer++) {
          await page.evaluate(
            ([a, d]) => {
              document.documentElement.dataset.actions = a;
              document.documentElement.dataset.dealer = String(d);
              window.dispatchEvent(new Event('hud-scene'));
            },
            [actions, dealer]
          );
          await page.waitForTimeout(900);
          const before = failures.length;
          const found = await page.evaluate(() => document.querySelectorAll('.hud-box').length);
          await boxAudit(page, `${view.key} [tags ${actions}, button at chair ${dealer}]`);
          states += 1;
          if (failures.length === before && found > 0) clean += 1;
          else if (!shotOne) {
            shotOne = true;
            await shot(page, `${view.key}-box-problem-${actions}-${dealer}`);
          }
        }
      }
      console.log(`sweep ${view.key}: ${clean} of ${states} table states clean`);
    }
    // HUD off: every portrait comes back, no box remains.
    await page.locator('.hud-key').click();
    await page.waitForTimeout(400);
    const left = await page.evaluate(
      () => document.querySelectorAll('.hud-box, .seat--hud-box').length
    );
    console.log(`box ${view.key} HUD off: ${left} boxes left`);
    if (left) failures.push(`${view.key}: a box stayed after the HUD was switched off`);
    await shot(page, `${view.key}-box-hud-off`);
    await page.close();
  }
  await browser.close();
  if (failures.length) {
    console.log(`\nFAILED: ${failures.length} problem(s)`);
    for (const line of [...new Set(failures)].slice(0, 80)) console.log(`  ${line}`);
    process.exit(1);
  }
  console.log(
    '\nPASSED: every box holds its numbers and touches nothing, in every view and state.'
  );
  process.exit(0);
}

for (const view of VIEWS) {
  if (only && !only.includes(view.key)) continue;
  // Baseline: the engine answers 404 (the option is off). No HUD DOM may exist.
  let page = await open({ ...view, hud: 'none' });
  const none = await page.evaluate(
    () =>
      document.querySelectorAll('[class^="hud-"], [class*=" hud-plate"], .hud-key, .hud-sheet')
        .length - document.querySelectorAll('.hud-bl-row').length
  );
  console.log(`audit ${view.key} unavailable: ${none} HUD elements in the document`);
  if (none !== 0) failures.push(`${view.key}: HUD elements exist while the engine answers 404`);
  const basePortraits = (await audit(page, `${view.key} unavailable`)).portraits;
  await shot(page, `${view.key}-00-hud-unavailable`);
  await page.close();

  page = await open({ ...view, hud: 'vip' });
  const withHud = await audit(page, `${view.key} plates`);
  const same = JSON.stringify(basePortraits) === JSON.stringify(withHud.portraits);
  console.log(`portraits unchanged by the HUD at ${view.key}: ${same}`);
  if (!same) failures.push(`${view.key}: a portrait changed size with the HUD on`);
  await shot(page, `${view.key}-01-plates`);
  if (!noSweep) await sweep(page, view.key, view.seats);
  await page.locator('.hud-plate').first().click();
  await page.waitForSelector('.hud-tile');
  await shot(page, `${view.key}-02-sheet-preflop`);
  for (const [n, tab] of [
    ['03', 'Postflop'],
    ['04', 'Showdown'],
    ['05', 'Notes'],
  ]) {
    await page.getByRole('tab', { name: tab }).click();
    if (tab === 'Notes') await page.waitForSelector('.hud-notes__text');
    await shot(page, `${view.key}-${n}-sheet-${tab.toLowerCase()}`);
  }
  // My Notes (wave 3): every opponent the viewer has noted or tagged, from the Notes tab.
  await page.getByRole('button', { name: 'My Notes', exact: true }).click();
  await page.waitForSelector('.hud-mynotes__row', { timeout: 10000 });
  await shot(page, `${view.key}-05c-sheet-my-notes`);
  await page.locator('.hud-mynotes__back .hud-key-button').click();
  await page.waitForSelector('.hud-notes__text');
  // Tap a statistic's name for its meaning (wave 3).
  await page.getByRole('tab', { name: 'Preflop' }).click();
  await page.locator('.hud-tile__label-button').first().click();
  await page.waitForSelector('.hud-tile__explain');
  await shot(page, `${view.key}-02b-sheet-tap-explain`);
  await page.locator('.hud-tile__label-button').first().click();
  // Hands Vs You, then the replayer it opens, then back to the numbers.
  await page.getByRole('button', { name: 'Hands Vs You', exact: true }).click();
  await page.waitForSelector('.hud-hands, .hud-board__empty:not([role])', { timeout: 10000 });
  await shot(page, `${view.key}-05b-sheet-hands-vs-you`);
  // The replayer itself is not rendered here: its art loader (src/assets/tableAssets.ts) needs Vite's
  // import.meta.glob, which this esbuild bundle does not provide. Unit tests cover the hand-off.
  await page.getByRole('button', { name: 'Back To Numbers' }).click();
  await page.waitForSelector('.hud-tile');
  await page.getByRole('tab', { name: 'Preflop' }).click();
  await page.locator('.hud-help-key').click();
  await shot(page, `${view.key}-06-sheet-help`);
  await page.locator('.hud-help-key').click();
  await page.getByRole('button', { name: 'My Stats', exact: true }).click();
  await page.waitForSelector('.hud-tile');
  await shot(page, `${view.key}-07-my-stats`);
  await page.close();

  // The plates held through a reconnect (wave 3): the last numbers, dimmed and marked not live.
  page = await open({ ...view, hud: 'vip', connected: 'false' });
  await audit(page, `${view.key} not live`);
  await shot(page, `${view.key}-01c-plates-not-live`);
  await page.close();

  // The HUD tile (2026-12-07): one tap switches the seat numbers off, and the plate picker opens from My Stats
  // (three picked, in order).
  page = await open({ ...view, hud: 'vip' });
  await page.locator('.hud-key').click();
  await page.waitForTimeout(300);
  await shot(page, `${view.key}-11-hud-off`);
  await page.locator('.hud-key').click();
  await page.waitForSelector('.hud-plate');
  await page.locator('.hud-plate').nth(1).click();
  await page.waitForSelector('.hud-tile');
  await page.getByRole('button', { name: 'My Stats', exact: true }).click();
  await page.getByRole('button', { name: 'Choose Plate Stats' }).click();
  await page.waitForSelector('.hud-picker');
  for (const name of ['VPIP', 'Aggression', 'Won At SD']) {
    await page.locator('.hud-picker__stat', { hasText: new RegExp(`^\\d?${name}$`) }).click();
  }
  await page.waitForTimeout(300);
  await shot(page, `${view.key}-12-plate-picker`);
  await page.close();

  // A device that has never shown the one-time line under the key.
  page = await open({ ...view, hud: 'vip', hint: 'first' });
  await page.waitForSelector('.hud-hint');
  await audit(page, `${view.key} first-time hint`);
  await shot(page, `${view.key}-01b-plates-first-hint`);
  await page.close();

  page = await open({ ...view, hud: 'locked' });
  await audit(page, `${view.key} locked`);
  await shot(page, `${view.key}-08-locked-key`);
  await page.locator('.hud-key').click();
  await page.waitForSelector('.hud-locked');
  await shot(page, `${view.key}-09a-locked-panel`);
  await page.getByRole('button', { name: 'My Stats', exact: true }).click();
  await page.waitForSelector('.hud-tile');
  await shot(page, `${view.key}-09b-locked-my-stats`);
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await page.getByRole('button', { name: 'See VIP Membership' }).click();
  await page.waitForSelector('.vipc__table', { timeout: 15000 });
  await page.waitForTimeout(1200);
  await shot(page, `${view.key}-09c-locked-vip-membership`);
  await page.close();

  page = await open({ ...view, hud: 'trial' });
  await audit(page, `${view.key} trial`);
  await shot(page, `${view.key}-10-trial-key`);
  await page.close();
}

// The other phones, the tightest phone and the busiest tables: measured through a whole betting round,
// and one picture each. `tight` marks a full ring on a phone with less than a 375x812 table's room (a
// smaller phone, a jackpot banner, a watched table): in some moments of a hand a plate there has no free
// place that fits its two NAMED numbers, and it stands down rather than cover the game or print numbers
// without names. A plate standing down there is reported, not failed; an overlap fails everywhere.
for (const extra of [
  { key: '360x740-6max', width: 360, height: 740, seats: 6 },
  { key: '360x740-9max', width: 360, height: 740, seats: 9, tight: true },
  { key: '390x844-6max', width: 390, height: 844, seats: 6 },
  { key: '390x844-9max', width: 390, height: 844, seats: 9, tight: true },
  { key: '375x667-6max', width: 375, height: 667, seats: 6 },
  { key: '375x667-9max', width: 375, height: 667, seats: 9, tight: true },
  { key: '375x812-9max-jackpot', width: 375, height: 812, seats: 9, jackpot: 'mini', tight: true },
  { key: '375x812-6max-jackpot', width: 375, height: 812, seats: 6, jackpot: 'mini' },
  { key: '375x812-9max-watching', width: 375, height: 812, seats: 9, spectator: true, tight: true },
  { key: '375x812-6max-watching', width: 375, height: 812, seats: 6, spectator: true },
  { key: '375x812-6max-omaha5', width: 375, height: 812, seats: 6, hole: 5 },
  { key: '360x740-9max-omaha5', width: 360, height: 740, seats: 9, hole: 5, tight: true },
]) {
  if (only && !only.includes(extra.key)) continue;
  const { tight = false, ...scene } = extra;
  const page = await open({ ...scene, hud: 'vip' });
  await audit(page, extra.key, { tight });
  await shot(page, `${extra.key}-plates`);
  if (!noSweep) await sweep(page, extra.key, extra.seats, { tight });
  await page.close();
}

// A tournament table: the plate's fourth number is the open-shove rate, and the sheet files Short Stack
// under Preflop and Versus You at the top of Showdown.
if (!only || only.includes('375x812-6max-tournament')) {
  const page = await open({ width: 375, height: 812, seats: 6, hud: 'vip', format: 'tournament' });
  await audit(page, '375x812-6max-tournament');
  await page.locator('.hud-plate').nth(2).click();
  await page.waitForSelector('.hud-tile');
  await page.locator('.hud-group__title').first().scrollIntoViewIfNeeded();
  await shot(page, '375x812-6max-tournament-sheet-short-stack');
  await page.close();
}

await browser.close();

if (standDowns.length) {
  console.log(`\n${standDowns.length} plate(s) stood down in a measured state:`);
  for (const line of [...new Set(standDowns)]) console.log(`  ${line}`);
}
if (failures.length) {
  console.log(`\nFAILED: ${failures.length} problem(s)`);
  for (const line of failures) console.log(`  ${line}`);
  process.exit(1);
}
console.log(
  '\nPASSED: no plate, key or hint overlaps anything it must keep clear of, in any view.'
);
