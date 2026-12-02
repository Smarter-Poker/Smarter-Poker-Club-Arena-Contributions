import fs from 'fs';
import { pathToFileURL } from 'node:url';

const SUPABASE_URL = 'https://kuklfnapbkmacvwxktbh.supabase.co';
const ANON = process.env.SB_ANON || 'sb_publishable__41LpJpzrfrb3hSUpEaYCA_tF53bBJx';
const BASE = 'https://smarter.poker/hub/club-arena';
const CLUB = 'a0000000-0000-0000-0000-000000000001';
const TABLE = process.env.TABLE_ID || '6e0e34c2-f51a-4fe2-aa4d-31fbc0384901';
const OTHER = '4e5a0000-76ea-4bff-b44e-3c470e5f2434';

export const PUBLIC_ROUTES = Object.freeze(['/', '/auth']);

const defaultAuthenticatedRoutes = [
  '/', `/clubs/${CLUB}`, `/clubs/${CLUB}/members`, `/table/${TABLE}`, '/profile', '/friends', '/messages', `/clubs/${CLUB}/lobby`,
];

const isTruthyFlag = (value) => value === '1' || value === 'true';

/**
 * Resolve auth mode without ever guessing an account or discovering a workstation env file.
 * - Both email + pass -> authenticated mode
 * - Explicit PUBLIC_ONLY=1 / SIGNED_OUT=1 -> public signed-out mode
 * - Neither credential set + REQUIRE_AUTH!=1 -> public signed-out mode (daily Live Production E2E)
 * - REQUIRE_AUTH=1 without credentials, partial credentials, or conflicting flags -> fail closed
 */
export function resolveAuditAuth(env = process.env) {
  const email = (env.SP_EMAIL || env.TEST_USER_EMAIL || '').trim();
  const pass = (env.TEST_PASS || env.SP_PASS || '').trim();
  const requireAuth = isTruthyFlag(env.REQUIRE_AUTH);
  const publicOnly = isTruthyFlag(env.PUBLIC_ONLY) || isTruthyFlag(env.SIGNED_OUT);

  if (requireAuth && publicOnly) {
    throw new Error('REQUIRE_AUTH cannot be combined with PUBLIC_ONLY or SIGNED_OUT');
  }
  if (publicOnly) {
    return { mode: 'public', email: null, pass: null };
  }
  if (email && pass) {
    return { mode: 'authenticated', email, pass };
  }
  if (email && !pass) {
    throw new Error(
      'TEST_PASS (or SP_PASS) is not set for configured email - refusing to guess an account'
    );
  }
  if (!email && pass) {
    throw new Error('SP_EMAIL (or TEST_USER_EMAIL) is not set - refusing to guess an account');
  }
  if (requireAuth) {
    throw new Error('SP_EMAIL (or TEST_USER_EMAIL) is not set - refusing to guess an account');
  }
  return { mode: 'public', email: null, pass: null };
}

export function isPublicAuditRoute(route) {
  return (
    route === '/' ||
    route === '/auth' ||
    route === '/health' ||
    route === '/replay' ||
    route === '/sim' ||
    route.startsWith('/legal/') ||
    route.startsWith('/share/hand/') ||
    route.startsWith('/h/') ||
    route.startsWith('/bonus-replay/') ||
    route.startsWith('/i/')
  );
}

export function selectAuditRoutes(mode, env = process.env) {
  const configured = JSON.parse(env.ROUTES || 'null');
  if (mode === 'authenticated') {
    return configured || [...defaultAuthenticatedRoutes];
  }
  if (configured) {
    const publicSubset = configured.filter((route) => isPublicAuditRoute(route));
    return publicSubset.length > 0 ? publicSubset : [...PUBLIC_ROUTES];
  }
  return [...PUBLIC_ROUTES];
}

async function login(email, pass) {
  try {
    const cached = JSON.parse(fs.readFileSync('/tmp/sb-session.json', 'utf8'));
    if (cached.expires_at && cached.expires_at * 1000 > Date.now() + 120000) return cached;
  } catch (e) {}
  for (let i = 0; i < 4; i++) {
    const r = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: ANON },
      body: JSON.stringify({ email, password: pass }),
    });
    if (r.ok) { const s = await r.json(); fs.writeFileSync('/tmp/sb-session.json', JSON.stringify(s)); return s; }
    await new Promise(res => setTimeout(res, 3000));
  }
  throw new Error('login failed');
}

async function main() {
  const auth = resolveAuditAuth(process.env);
  let session = null;
  if (auth.mode === 'authenticated') {
    session = await login(auth.email, auth.pass);
  } else {
    console.log(
      '[e2e-avatar-audit] No SP_EMAIL/TEST_USER_EMAIL credentials set — auditing public pages signed out.'
    );
  }
  const routes = selectAuditRoutes(auth.mode, process.env);
  const { chromium } = await import('playwright-core');
  const b = await chromium.launch({ headless: true });
  const ctx = await b.newContext({
    viewport: { width: 390, height: 844 },
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
    hasTouch: true, isMobile: true, deviceScaleFactor: 3,
  });
  if (session) {
    await ctx.addInitScript(([key, val]) => { try { localStorage.setItem(key, val); } catch (e) {} }, ['smarter-poker-auth', JSON.stringify(session)]);
  }
  await ctx.addInitScript(() => { try { localStorage.setItem('club_arena_welcome_accepted', 'true'); } catch (e) {} });
  const page = await ctx.newPage();
  const report = [];
  for (const route of routes) {
    try {
      await page.goto(BASE + route, { timeout: 45000, waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(7000);
      const data = await page.evaluate(() => {
        const out = [];
        for (const img of document.querySelectorAll('img')) {
          const r = img.getBoundingClientRect();
          const cs = getComputedStyle(img);
          const isAvatarish = /avatar|profile|orb|seat|member|logo/i.test((img.className||'') + ' ' + (img.closest('[class*="avatar" i],[class*="seat" i],[class*="orb" i],[class*="member" i]')?.className || ''));
          if (!isAvatarish) continue;
          out.push({
            src: (img.currentSrc || img.src || '').slice(0, 140),
            cls: String(img.className).slice(0, 60),
            complete: img.complete,
            naturalWidth: img.naturalWidth,
            w: Math.round(r.width), h: Math.round(r.height),
            display: cs.display, visibility: cs.visibility, opacity: cs.opacity,
            onscreen: r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight,
          });
        }
        // background-image avatars
        for (const el of document.querySelectorAll('[class*="avatar" i],[class*="seat" i]')) {
          const cs = getComputedStyle(el);
          if (cs.backgroundImage && cs.backgroundImage !== 'none' && !cs.backgroundImage.includes('gradient')) {
            const r = el.getBoundingClientRect();
            out.push({ bg: cs.backgroundImage.slice(0, 140), cls: String(el.className).slice(0, 60), w: Math.round(r.width), h: Math.round(r.height) });
          }
        }
        return out;
      });
      const shot = '/tmp/shots' + route.replace(/[^a-z0-9]/gi, '_') + '.png';
      await page.screenshot({ path: shot, fullPage: false });
      report.push({ route, avatars: data, shot });
      const broken = data.filter(a => a.src !== undefined && (!a.complete || a.naturalWidth === 0) && a.display !== 'none');
      console.log(route, '-> avatar imgs:', data.filter(a=>a.src!==undefined).length, '| BROKEN:', broken.length, broken.slice(0,3).map(b=>b.src.slice(0,90)));
    } catch (e) {
      console.log(route, 'ERROR', String(e).split('\n')[0]);
    }
    fs.writeFileSync('/tmp/avatar-report.json', JSON.stringify(report, null, 1));
  }
  await b.close();
  console.log('DONE');
  if (process.env.FAIL_ON_FINDINGS === '1') {
    const bad = [];
    for (const r of report) {
      for (const av of r.avatars || []) {
        if (av.src !== undefined && av.complete && av.naturalWidth === 0 && av.display !== 'none' && av.onscreen) {
          bad.push(`${r.route}: broken avatar ${av.src.slice(-80)}`);
        }
      }
    }
    if (bad.length) {
      console.error('AVATAR AUDIT FAILURES:');
      for (const m of bad) console.error(' -', m);
      process.exit(1);
    }
    console.log('FAIL_ON_FINDINGS: clean.');
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().catch(e => { console.error('FATAL', e); process.exit(1); });
}
