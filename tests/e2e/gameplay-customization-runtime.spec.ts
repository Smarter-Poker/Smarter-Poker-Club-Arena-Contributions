import { countdownPlacementError } from './support/countdownFeltGeometry';
import {
  verifyPublishedControllerSettings,
  expectPublishedControllerSettings,
} from './support/actionControllerSettingsProof';
import { verifyLightningStaleCashout } from './support/lightningStaleCashout';
import { verifyLightningPreviousHandReview } from './support/lightningPreviousHandReview';
import { tapLightningFold, verifyLightningFoldFrames } from './support/lightningFoldFrames';
import { verifyHeroCelebrations } from './support/heroCelebrationProof';
import {
  devices,
  webkit,
  expect,
  test,
  type BrowserContext,
  type Locator,
  type Page,
  type Route,
} from '@playwright/test';
import {
  observeAppearanceRealtime,
  projectThemeBucketEvidence,
} from './support/appearanceRealtimeObservation';
import { GAMEPLAY_CERTIFICATE_BOARD } from './support/gameplayCertificateBoard';
import { completeCustomizationSignIn } from './support/completeCustomizationSignIn';
import { enrollCustomizationBrowser } from './support/customizationBrowserEnrollment';
import { ensureAcceptedTerms } from './support/ensureAcceptedTerms';
import { ensurePlayableProfile } from './support/ensurePlayableProfile';
import { OneShotRequestGate, runWithOneShotRequestGate } from './support/oneShotRequestGate';
import {
  expectNoSeatNoteMarker,
  expectSeatNoteMarkerPainted,
  watchNotedPlayersRead,
} from './support/seatNoteMarkerProof';
import {
  CLEANUP_FREEZE_ALLOWANCE_MS,
  cleanupTemporaryCustomizationAccount,
  createTemporaryCustomizationAccount,
  readServiceRows,
  requireCustomizationCertificationEnvironment,
  withCauses,
  type CustomizationCertificationEnvironment,
  type TemporaryCustomizationAccount,
} from './support/temporaryCustomizationAccount';

/**
 * Production proof for the routed gameplay surface, not Table Studio's preview.
 *
 * The deployed TablePage, real Supabase authentication, durable account rows,
 * Postgres Changes and private authenticated appearance broadcasts all remain
 * live. Only the hand socket and seat projection are deterministic doubles, so
 * this certificate never buys in, moves chips, takes an active seat or waits
 * for a particular production board before it can inspect the graphics.
 */

const CERTIFICATION_ENABLED = process.env.GAMEPLAY_CUSTOMIZATION_CERTIFICATION === '1';
const CLUB_ID = process.env.E2E_CLUB_ID || 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4';
let VILLAIN_ID = '66666666-7777-4888-8999-aaaaaaaaaaaa';
const HERO_AVATAR = '/avatars/table/free_samurai@2x.webp';
const VILLAIN_AVATAR = '/avatars/table/free_rival@2x.webp';
const RESPONSE_TIMEOUT = 60_000;
// The table reads which opponents the player has notes on once per page load,
// after it has mounted and resolved the signed-in player. The wait ends the
// moment that read is answered; this is only how long its absence is tolerated.
const NOTED_PLAYERS_READ_TIMEOUT = 2 * RESPONSE_TIMEOUT;

const BASELINE = {
  game_type: 'ALL',
  theme_id: 'default-dark',
  table_id: 'classic_green',
  button_id: 'classic-white',
  background_id: 'midnight',
  cards_id: 'classic_red',
  face_deck_id: 'house-classic',
} as const;

type RuntimeProfile = {
  avatar: string;
  frame: string | null;
  aura: string | null;
};

type RealtimeEvidence = {
  ownerPrivateJoin: boolean;
  ownerPrivateSignal: boolean;
  tablePrivateJoin: boolean;
  tablePrivateSignal: boolean;
  accountThemeSignal: boolean;
};

type TableAuthorizationAnchor = {
  id: string;
  club_id: string;
  union_id: string | null;
  arena:
    | { id: string; asset: string; is_platform: boolean; union_id: string | null }
    | Array<{ id: string; asset: string; is_platform: boolean; union_id: string | null }>;
};

const jsonHeaders = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET,HEAD,POST,PATCH,PUT,DELETE,OPTIONS',
  'access-control-allow-headers': 'authorization,apikey,content-type,prefer,x-client-info',
  'access-control-expose-headers': 'content-range',
  'content-type': 'application/json',
  'content-range': '0-0/1',
};

async function fulfillJson(route: Route, body: unknown, status = 200) {
  await route.fulfill({ status, headers: jsonHeaders, body: JSON.stringify(body) });
}

function wantsObject(route: Route) {
  return (route.request().headers().accept || '').includes('application/vnd.pgrst.object');
}

function profileRow(userId: string, runtime: RuntimeProfile) {
  return {
    id: userId,
    username: 'RuntimeHero',
    display_name: 'Runtime Hero',
    full_name: null,
    table_alias: null,
    use_alias: false,
    use_real_name: false,
    avatar_url: runtime.avatar,
    arena_avatar_url: runtime.avatar,
    equipped_frame: runtime.frame,
    equipped_aura: runtime.aura,
    is_vip: false,
    vip_expires_at: null,
    tier: 'member',
    role: 'member',
  };
}

function villainProfile() {
  return {
    ...profileRow(VILLAIN_ID, { avatar: VILLAIN_AVATAR, frame: null, aura: null }),
    username: 'RuntimeRival',
    display_name: 'Runtime Rival',
  };
}

async function installEngineProjection(
  context: BrowserContext,
  tableId: string,
  userId: string,
  runtime: RuntimeProfile
) {
  await context.addInitScript(
    ({ selectedTableId, heroId, rivalId, heroAvatar, rivalAvatar, board }) => {
      const NativeWebSocket = window.WebSocket;
      const snapshot = () => ({
        type: 'SNAPSHOT',
        tableId: selectedTableId,
        seq: 1,
        state: {
          table_id: selectedTableId,
          hand_number: 7,
          pot: 3,
          // Preserve the serving engine Card-object contract repaired on main;
          // the shared board helper also pins that wire shape in the caller regression.
          community_cards: board,
          community_cards2: [],
          community_cards3: [],
          current_bet: 2,
          current_player: rivalId,
          dealer_seat: 2,
          stage: 'flop',
          min_raise: 4,
          last_raise: 2,
          betting_structure: 'no_limit',
          turn_start_time_ms: Date.now(),
          turn_duration_ms: 30_000,
          turn_deadline_ms: Date.now() + 30_000,
          server_time_ms: Date.now(),
          time_bank_active: false,
          max_seats: 6,
          pots: [],
          action_history: [],
          disconnect_states: {},
          players: [
            {
              seat: 1,
              user_id: heroId,
              hit_run_hands_remaining: 2,
              username: 'RuntimeHero',
              stack: 500,
              bet: 1,
              position: 'SB',
              avatar_url: heroAvatar,
            },
            {
              seat: 2,
              user_id: rivalId,
              username: 'RuntimeRival',
              stack: 500,
              bet: 2,
              position: 'BB',
              avatar_url: rivalAvatar,
            },
          ],
        },
      });

      class EngineWebSocket extends EventTarget {
        static readonly CONNECTING = 0;
        static readonly OPEN = 1;
        static readonly CLOSING = 2;
        static readonly CLOSED = 3;
        readonly CONNECTING = 0;
        readonly OPEN = 1;
        readonly CLOSING = 2;
        readonly CLOSED = 3;
        readonly url: string;
        readonly protocol: string;
        readonly extensions = '';
        bufferedAmount = 0;
        binaryType: BinaryType = 'blob';
        readyState = EngineWebSocket.CONNECTING;
        onopen: ((event: Event) => void) | null = null;
        onmessage: ((event: MessageEvent) => void) | null = null;
        onerror: ((event: Event) => void) | null = null;
        onclose: ((event: CloseEvent) => void) | null = null;
        private heartbeat: number | null = null;
        private celebrationProof = (event: Event) => {
          this.push({
            type: 'EVENT',
            tableId: selectedTableId,
            ts: Date.now(),
            payload: (event as CustomEvent).detail,
          });
        };

        constructor(url: string | URL, protocols?: string | string[]) {
          super();
          this.url = String(url);
          window.addEventListener('ca-test-celebration', this.celebrationProof);
          this.protocol = Array.isArray(protocols) ? protocols[0] || '' : protocols || '';
          window.setTimeout(() => {
            if (this.readyState !== EngineWebSocket.CONNECTING) return;
            this.readyState = EngineWebSocket.OPEN;
            this.emit(new Event('open'));
            if (this.url.includes('/ws/table/')) window.setTimeout(() => this.push(snapshot()), 0);
            this.heartbeat = window.setInterval(
              () => this.push({ type: 'PING', ts: Date.now() }),
              5_000
            );
          }, 0);
        }

        private emit(event: Event) {
          super.dispatchEvent(event);
          const handler = this[`on${event.type}` as 'onopen' | 'onmessage' | 'onerror' | 'onclose'];
          if (typeof handler === 'function') (handler as (event: Event) => void).call(this, event);
        }

        private push(value: unknown) {
          if (this.readyState !== EngineWebSocket.OPEN) return;
          this.emit(new MessageEvent('message', { data: JSON.stringify(value) }));
        }

        send(data: string | ArrayBufferLike | Blob | ArrayBufferView) {
          if (typeof data !== 'string') return;
          try {
            const message = JSON.parse(data) as { type?: string; tableId?: string };
            if (
              message.type === 'SUBSCRIBE' &&
              message.tableId === selectedTableId &&
              this.url.includes('/ws/multi')
            ) {
              window.setTimeout(() => {
                this.push({ type: 'SUBSCRIBED', tableId: selectedTableId });
                window.setTimeout(() => this.push(snapshot()), 0);
              }, 0);
            } else if (message.type === 'RESYNC') {
              window.setTimeout(() => this.push(snapshot()), 0);
            }
          } catch {
            // The real Supabase socket never reaches this engine-only double.
          }
        }

        close(code = 1000, reason = '') {
          if (this.readyState === EngineWebSocket.CLOSED) return;
          this.readyState = EngineWebSocket.CLOSED;
          window.removeEventListener('ca-test-celebration', this.celebrationProof);
          if (this.heartbeat != null) window.clearInterval(this.heartbeat);
          this.emit(new CloseEvent('close', { code, reason, wasClean: code === 1000 }));
        }
      }

      const RoutedWebSocket = new Proxy(NativeWebSocket, {
        construct(Target, args) {
          const url = String(args[0] || '');
          if (url.includes('/ws/table/') || url.includes('/ws/multi')) {
            return new EngineWebSocket(
              args[0] as string | URL,
              args[1] as string | string[] | undefined
            );
          }
          return Reflect.construct(Target, args);
        },
      });
      Object.defineProperty(window, 'WebSocket', {
        configurable: true,
        writable: true,
        value: RoutedWebSocket,
      });
    },
    {
      selectedTableId: tableId,
      heroId: userId,
      rivalId: VILLAIN_ID,
      heroAvatar: runtime.avatar,
      rivalAvatar: VILLAIN_AVATAR,
      board: GAMEPLAY_CERTIFICATE_BOARD,
    }
  );
}

async function installRuntimeDataProjection(
  context: BrowserContext,
  tableRow: Record<string, unknown>,
  userId: string,
  runtime: RuntimeProfile,
  themeGate: OneShotRequestGate,
  profileGate: OneShotRequestGate
) {
  const tableId = String(tableRow.id);

  await context.route('**/rest/v1/tables*', async (route) => {
    const request = route.request();
    const decoded = decodeURIComponent(request.url());
    if ((request.method() === 'GET' || request.method() === 'HEAD') && decoded.includes(tableId)) {
      await fulfillJson(route, wantsObject(route) ? tableRow : [tableRow]);
      return;
    }
    await route.continue();
  });

  await context.route('**/rest/v1/table_seats*', async (route) => {
    const request = route.request();
    const decoded = decodeURIComponent(request.url());
    if ((request.method() === 'GET' || request.method() === 'HEAD') && decoded.includes(tableId)) {
      const rows = [
        {
          id: '10000000-0000-4000-8000-000000000001',
          table_id: tableId,
          seat_number: 1,
          user_id: userId,
          stack: 500,
          status: 'active',
          horse_id: null,
          is_sitting_out: false,
          leave_pending: false,
          time_bank_remaining: 30,
          time_bank_uses_remaining: 3,
          joined_at: '2026-10-05T00:00:00.000Z',
          left_at: null,
          profiles: profileRow(userId, runtime),
          tables: tableRow,
        },
        {
          id: '10000000-0000-4000-8000-000000000002',
          table_id: tableId,
          seat_number: 2,
          user_id: VILLAIN_ID,
          stack: 500,
          status: 'active',
          horse_id: null,
          is_sitting_out: false,
          leave_pending: false,
          time_bank_remaining: 30,
          time_bank_uses_remaining: 3,
          joined_at: '2026-10-05T00:00:00.000Z',
          left_at: null,
          profiles: villainProfile(),
          tables: tableRow,
        },
      ];
      const filtered = decoded.includes(userId)
        ? rows.filter((row) => row.user_id === userId)
        : rows;
      await fulfillJson(route, wantsObject(route) ? filtered[0] || null : filtered);
      return;
    }
    await route.continue();
  });

  await context.route('**/rest/v1/rpc/fn_patch_table_appearance*', async (route) => {
    if (route.request().method() === 'POST' && (await themeGate.holdIfArmed(route))) return;
    await route.continue();
  });

  await context.route('**/rest/v1/profiles*', async (route) => {
    const request = route.request();
    const method = request.method();
    const decoded = decodeURIComponent(request.url());
    if (method !== 'GET' && method !== 'HEAD') {
      if (decoded.includes(userId) && (await profileGate.holdIfArmed(route))) return;
      await route.continue();
      return;
    }
    if (!decoded.includes(VILLAIN_ID)) {
      await route.continue();
      return;
    }
    const response = await route.fetch();
    const body = (await response.json()) as unknown;
    const rows = Array.isArray(body) ? body : body ? [body] : [];
    if (!rows.some((row) => (row as { id?: string }).id === VILLAIN_ID))
      rows.push(villainProfile());
    await route.fulfill({ response, json: wantsObject(route) ? rows[0] || null : rows });
  });

  await context.route('**/rest/v1/rpc/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/fn_maintenance_break_state')) return fulfillJson(route, []);
    if (path.endsWith('/fn_cash_effective_buyin')) {
      return fulfillJson(route, { min: 40, floor_applied: false });
    }
    if (path.endsWith('/fn_time_bank_allowance')) {
      return fulfillJson(route, { uses_remaining: 3, duration_seconds: 30 });
    }
    // Let the earlier exact persistence route observe and hold its request.
    // continue() bypasses it and leaves waitForRequest waiting forever.
    await route.fallback();
  });
}

function observeRealtime(page: Page, userId: string, tableId: string): RealtimeEvidence {
  const evidence: RealtimeEvidence = {
    ownerPrivateJoin: false,
    ownerPrivateSignal: false,
    tablePrivateJoin: false,
    tablePrivateSignal: false,
    accountThemeSignal: false,
  };
  page.on('websocket', (socket) => {
    socket.on('framesent', ({ payload }) => {
      const body = String(payload);
      if (body.includes(`profile-appearance:${userId}`)) evidence.ownerPrivateJoin = true;
      if (body.includes(`table-appearance:${tableId}`)) evidence.tablePrivateJoin = true;
    });
    socket.on('framereceived', ({ payload }) => {
      const body = String(payload);
      if (
        body.includes(`profile-appearance:${userId}`) &&
        body.includes('appearance_changed') &&
        body.includes(userId)
      ) {
        evidence.ownerPrivateSignal = true;
      }
      if (
        body.includes(`table-appearance:${tableId}`) &&
        body.includes('appearance_changed') &&
        body.includes(userId)
      ) {
        evidence.tablePrivateSignal = true;
      }
      if (body.includes('user_theme_settings') && body.includes(userId)) {
        evidence.accountThemeSignal = true;
      }
    });
  });
  return evidence;
}

async function publishTableAppearanceSignal(
  environment: CustomizationCertificationEnvironment,
  account: TemporaryCustomizationAccount,
  tableId: string
): Promise<void> {
  // The fixture deliberately owns no real seat. Publish the same bounded
  // invalidation as the database trigger through Realtime's service endpoint;
  // the browser still has to join the private topic under its real user JWT,
  // receive the signal, and reconcile the permitted profile projection.
  const headers: Record<string, string> = {
    apikey: environment.serviceRoleKey,
    'content-type': 'application/json',
  };
  if (!environment.serviceRoleKey.startsWith('sb_secret_')) {
    headers.Authorization = `Bearer ${environment.serviceRoleKey}`;
  }
  const endpoint = new URL('/realtime/v1/api/broadcast', environment.supabaseUrl).toString();
  const response = await fetch(endpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      messages: [
        {
          topic: `table-appearance:${tableId}`,
          event: 'appearance_changed',
          payload: { user_id: account.id },
          private: true,
        },
      ],
    }),
  });
  if (response.status !== 202) {
    const detail = await response.text();
    throw new Error(
      `Private table appearance broadcast failed (${response.status}): ${detail.slice(0, 300)}`
    );
  }
}

async function blockProjectedTableWrites(page: Page) {
  await page.route('**/*', async (route) => {
    const path = new URL(route.request().url()).pathname;
    const projectedRead = [
      '/rest/v1/rpc/fn_cash_effective_buyin',
      '/rest/v1/rpc/fn_time_bank_allowance',
      '/rest/v1/rpc/fn_maintenance_break_state',
    ].includes(path);
    if (!projectedRead && !['GET', 'HEAD', 'OPTIONS'].includes(route.request().method())) {
      await route.abort('blockedbyclient');
      return;
    }
    await route.fallback();
  });
}

async function expectClassicCountdownOnFelt(root: Locator) {
  const classicCount = root.locator('.table-brand .table-brand__line--hand + [role="status"]');
  await expect(
    classicCount.getByRole('button', { name: /Hands Before You Can Leave: 2/ })
  ).toBeVisible();
  await expect(root.getByText('Hands Before You Can Leave', { exact: true })).toHaveCount(1);
}

async function signIn(
  page: Page,
  baseURL: string,
  account: TemporaryCustomizationAccount,
  enrollment?: { approvedBy?: Page }
) {
  const protectedURL = new URL('notifications', baseURL).toString();
  await page.goto(protectedURL, { waitUntil: 'domcontentloaded', timeout: RESPONSE_TIMEOUT });
  await page.waitForURL((url) => url.pathname.includes('/auth'), { timeout: 20_000 });
  const email = page.locator('input[type="email"]').first();
  const password = page.locator('input[type="password"]').first();
  await expect(email).toBeVisible({ timeout: 30_000 });
  await email.fill(account.email);
  await password.fill(account.password);
  const titled = page.locator('button[type="submit"][title="Sign In"]').first();
  const submit = (await titled.count())
    ? titled
    : page.locator('form button[type="submit"], button[type="submit"]').first();
  await submit.click();
  await completeCustomizationSignIn(page, protectedURL);
  await page.evaluate(() => localStorage.setItem('club_arena_welcome_accepted', 'true'));
  if (enrollment) await enrollCustomizationBrowser(page, account, enrollment.approvedBy);
  await ensureAcceptedTerms(page);
  await ensurePlayableProfile(page);
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          try {
            const session = JSON.parse(localStorage.getItem('smarter-poker-auth') || 'null');
            return session?.user?.id || session?.currentSession?.user?.id || '';
          } catch {
            return '';
          }
        }),
      { timeout: 30_000 }
    )
    .toBe(account.id);
}

async function tapReady(control: Locator) {
  await expect(control).toBeVisible({ timeout: 30_000 });
  await expect(control).toBeEnabled({ timeout: 30_000 });
  await control.evaluate((element: HTMLElement) => element.click());
}

async function openTableSettings(page: Page) {
  await page.getByRole('button', { name: 'Table Menu' }).click();
  await page.getByRole('menuitem', { name: 'Table Settings', exact: true }).click();
  const settings = page.locator('.settings-panel');
  await expect(settings).toBeVisible({ timeout: 30_000 });
  return settings;
}

async function openStudio(settings: Locator) {
  // Playwright resolves a button by its accessible name. SettingsPanel's
  // visible copy is "Open Studio", but its deliberate aria-label is the more
  // specific "Open Table Studio" used by every other production certificate.
  await tapReady(settings.getByRole('button', { name: 'Open Table Studio', exact: true }));
  const studio = settings.page().getByRole('dialog', { name: 'Make The Table Yours' });
  await expect(studio).toBeVisible({ timeout: 30_000 });
  await expect(studio.locator('.theme-modal__grid')).toHaveAttribute('aria-busy', 'false', {
    timeout: RESPONSE_TIMEOUT,
  });
  await expect(studio.getByText('Table Art Live')).toBeVisible({ timeout: RESPONSE_TIMEOUT });
  return studio;
}

async function chooseAppearance(options: {
  studio: Locator;
  gate: OneShotRequestGate;
  writerRoot: Locator;
  readerRoot: Locator;
  tab: string;
  asset: string;
  attribute: string;
  value: string;
  verifyImmediate?: () => Promise<void>;
}) {
  const { studio, gate, writerRoot, readerRoot, tab, asset, attribute, value, verifyImmediate } =
    options;
  await tapReady(studio.getByRole('tab', { name: tab, exact: true }));
  const tile = studio.getByRole('button', { name: asset, exact: true });
  await expect(tile).toBeEnabled({ timeout: 30_000 });
  const persisted = studio
    .page()
    .waitForResponse(
      (response) =>
        response.request().method() === 'POST' &&
        new URL(response.url()).pathname.endsWith('/rest/v1/rpc/fn_patch_table_appearance'),
      { timeout: RESPONSE_TIMEOUT }
    );
  const response = await runWithOneShotRequestGate({
    gate,
    persisted,
    timeoutMs: RESPONSE_TIMEOUT,
    action: () => tapReady(tile),
    verifyImmediate: async () => {
      // The writing table must repaint while its network request is still held.
      // A second browser cannot reconcile until that write is allowed to commit.
      await expect(writerRoot).toHaveAttribute(attribute, value);
      await verifyImmediate?.();
    },
  });
  if (!response.ok()) throw new Error(`${tab} persistence failed with HTTP ${response.status()}.`);
  await expect(readerRoot).toHaveAttribute(attribute, value, { timeout: RESPONSE_TIMEOUT });
}

async function readTheme(
  environment: CustomizationCertificationEnvironment,
  userId: string
): Promise<Record<string, unknown> | null> {
  const rows = await readServiceRows<Record<string, unknown>>(
    environment,
    'user_theme_settings',
    new URLSearchParams({
      select: 'user_id,game_type,theme_id,table_id,button_id,background_id,cards_id,face_deck_id',
      user_id: `eq.${userId}`,
      game_type: 'eq.ALL',
    })
  );
  return rows[0] ?? null;
}

async function readCosmetics(
  environment: CustomizationCertificationEnvironment,
  userId: string
): Promise<{ equipped_frame: string | null; equipped_aura: string | null } | null> {
  const rows = await readServiceRows<{
    equipped_frame: string | null;
    equipped_aura: string | null;
  }>(
    environment,
    'profiles',
    new URLSearchParams({
      select: 'equipped_frame,equipped_aura',
      id: `eq.${userId}`,
    })
  );
  return rows[0] ?? null;
}

async function projectedGameplayTable(environment: CustomizationCertificationEnvironment) {
  // Private `table-appearance:<id>` authorization requires an existing,
  // readable tables row. Use one retained row from the joined club only as
  // that authorization anchor, then project deterministic cash metadata,
  // seats and hand state in-browser. No production game is woken, seated,
  // mutated or required to be live for this certificate.
  const anchors = await readServiceRows<TableAuthorizationAnchor>(
    environment,
    'tables',
    new URLSearchParams({
      select: 'id,club_id,union_id,arena:clubs!fk_tables_club_id(id,asset,is_platform,union_id)',
      club_id: `eq.${CLUB_ID}`,
      is_deleted: 'eq.false',
      deleted_at: 'is.null',
      // Prefer the oldest retained row: short-lived Spin rows are recycled
      // aggressively, while this id must survive until the private channel
      // has joined and received its signal.
      order: 'created_at.asc,id.asc',
      limit: '1',
    })
  );
  const anchor = anchors[0];
  if (!anchor || !/^[0-9a-f-]{36}$/i.test(anchor.id)) {
    throw new Error('The certification club has no readable table authorization anchor.');
  }
  const tableId = anchor.id;
  const arena = Array.isArray(anchor.arena) ? anchor.arena[0] : anchor.arena;
  if (!arena || arena.id !== anchor.club_id) {
    throw new Error('The table authorization anchor has no valid arena identity.');
  }
  const tableRow: Record<string, unknown> = {
    id: tableId,
    club_id: anchor.club_id,
    union_id: anchor.union_id,
    arena,
    name: 'Customization Certification Table',
    game_variant: 'nlh',
    game_type: 'cash',
    tournament_id: null,
    stakes: '1/2',
    small_blind: 1,
    big_blind: 2,
    min_buy_in: 40,
    max_buy_in: 400,
    max_players: 6,
    current_players: 2,
    status: 'running',
    settings: {},
    is_deleted: false,
    is_private: true,
    straddle_enabled: false,
    bomb_pot_enabled: false,
    bomb_pot_frequency: null,
    bomb_pot_ante_multiplier: null,
    bomb_pot_double_board: false,
    bomb_pot_board_count: null,
    bomb_pot_trigger_mode: null,
    bomb_pot_interval_seconds: null,
    bomb_pot_variant: null,
    bomb_pot_announce_seconds: null,
    bomb_pot_ante_fixed: null,
    bomb_pot_min_players: null,
    bomb_pot_button_policy: null,
    cluster_id: null,
    nit_game: false,
    maintain_percent_min: null,
    maintain_hands: null,
    created_at: '2026-10-05T00:00:00.000Z',
  };
  return { tableId, tableRow };
}

/** The actual published Lightning consumer, with only this browser's hand/read inputs projected. */
async function verifyPublishedLightning(
  context: BrowserContext,
  page: Page,
  account: TemporaryCustomizationAccount,
  anchorTableId: string,
  testInfo: import('@playwright/test').TestInfo
) {
  const room = '11a70000-0000-4000-8000-0000000000a1';
  const cluster = 'c1a50000-0000-4000-8000-0000000000c1';
  const cards = [
    { rank: 'A', suit: 's' },
    { rank: 'K', suit: 'd' },
    { rank: '10', suit: 'h' },
    { rank: '9', suit: 'c' },
    { rank: '8', suit: 's' },
  ];
  let seat = 1;
  let hand = 10;
  let decisionAt = 0;
  let seq = 0;
  let vpipReads = 0;
  const stopRequests: { hand: string | null; visibleCards: number }[] = [];
  let resumes = 0;
  let countReads = 0;
  let countFailures = 0;
  let uncertainFold = false;
  let foldPosts = 0;
  let receiptSentAt = 0;
  const receiptToReadMs: number[] = [];
  let handsOwed = 4;
  let handsPlayed = 6;
  const sockets = new Set<import('@playwright/test').WebSocketRoute>();
  const snapshot = () => ({
    type: 'SNAPSHOT',
    tableId: room,
    seq: ++seq,
    state: {
      table_id: room,
      hand_id: `4a4d0000-0000-4000-8000-${String(hand).padStart(12, '0')}`,
      hand_number: hand,
      lightning_original_top_up: true,
      lightning: {
        cluster_id: cluster,
        hand_id: `4a4d0000-0000-4000-8000-${String(hand).padStart(12, '0')}`,
        name: 'PLO5 1/2 Lightning Games',
        small_blind: 1,
        big_blind: 2,
        variant: 'plo5',
        fast_fold_available: !decisionAt,
        fold_on_turn: true,
      },
      pot: 3,
      community_cards: [],
      community_cards2: [],
      community_cards3: [],
      current_bet: 2,
      hand_variant: 'plo5',
      current_player: decisionAt ? account.id : VILLAIN_ID,
      action_context: decisionAt ? `hand-${hand}:preflop:hero` : null,
      dealer_seat: 6,
      stage: 'preflop',
      min_raise: 4,
      last_raise: 2,
      betting_structure: 'pot_limit',
      max_seats: 6,
      turn_start_time_ms: decisionAt || Date.now(),
      turn_duration_ms: 30_000,
      turn_deadline_ms: (decisionAt || Date.now()) + 30_000,
      server_time_ms: Date.now(),
      time_bank_active: false,
      pots: [],
      action_history: [],
      disconnect_states: {},
      players: Array.from({ length: 6 }, (_, index) => {
        const number = index + 1;
        const hero = number === seat;
        return {
          seat: number,
          user_id: hero
            ? account.id
            : number === (seat === 6 ? 1 : 6)
              ? VILLAIN_ID
              : `66666666-7777-4888-8999-aaaaaaaaaaa${number}`,
          username: hero ? 'RuntimeHero' : `Opponent${number}`,
          stack: hero ? 500 : 400,
          bet: 0,
          totalInvested: 0,
          cards: [],
          avatar_url: hero ? HERO_AVATAR : VILLAIN_AVATAR,
          is_folded: false,
          is_all_in: false,
          is_sitting_out: false,
          is_disconnected: false,
          is_waiting_for_bb: false,
          time_bank_remaining: 30,
          time_bank_uses_remaining: 3,
          hit_run_hands_remaining: hand === 10 ? 1 : 0,
          hit_run_hands_required: 10,
        };
      }),
    },
  });
  const holeCards = () => ({
    type: 'USER_EVENT',
    tableId: room,
    payload: {
      kind: 'hole_cards',
      row: { table_id: room, user_id: account.id, seat_number: seat, hand_number: hand, cards },
    },
  });
  const send = (frame: unknown) => {
    for (const socket of sockets) socket.send(JSON.stringify(frame));
  };
  await context.addInitScript(
    ({ room, cluster, club }) => {
      sessionStorage.setItem(
        'ca.lightning.pool-sessions.v1',
        JSON.stringify([
          {
            poolSessionId: room,
            clusterId: cluster,
            meta: {
              clusterId: cluster,
              clubId: club,
              name: 'PLO5 1/2 Lightning Games',
              variant: 'plo5',
              smallBlind: 1,
              bigBlind: 2,
              maxPlayers: 6,
              minBuyIn: 80,
              maxBuyIn: 200,
              handedness: 6,
              templateName: null,
              clusterMode: 'lightning',
              enabled: true,
            },
          },
        ])
      );
    },
    { room, cluster, club: CLUB_ID }
  );
  await page.routeWebSocket(
    (url) => url.hostname === 'engine.smarter.poker',
    (socket) => {
      socket.onMessage((raw) => {
        const message = JSON.parse(String(raw));
        if (message.type === 'SUBSCRIBE') {
          sockets.add(socket);
          socket.send(JSON.stringify({ type: 'SUBSCRIBED', tableId: room }));
          socket.send(JSON.stringify(snapshot()));
          socket.send(JSON.stringify(holeCards()));
        } else if (message.type === 'RESYNC' && !uncertainFold) {
          socket.send(JSON.stringify(snapshot()));
          socket.send(JSON.stringify(holeCards()));
        } else if (message.type === 'UNSUBSCRIBE') sockets.delete(socket);
      });
      socket.onClose(() => sockets.delete(socket));
    }
  );
  // All POSTs are blocked before the synthetic seat mounts. Only these local
  // read responses may pass; none is forwarded to production.
  await page.route('**/*', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (new URL(request.url()).hostname === 'engine.smarter.poker' && path === '/action') {
      foldPosts++;
      return fulfillJson(
        route,
        uncertainFold ? { success: false, code: 'ACTION_STATE_PENDING' } : { success: true }
      );
    }
    if (path.endsWith('/fn_lightning_my_session')) {
      expect(request.postDataJSON()).toEqual({ p_cluster_id: cluster });
      return fulfillJson(route, {
        pool_session_id: room,
        anchor_table_id: anchorTableId,
        cluster_mode: 'lightning',
        state: 'active',
        stack: 500,
        in_hand: true,
        seat_number: 1,
        occupancy_id: '55555555-5555-4555-8555-555555555555',
      });
    }
    if (path.endsWith('/fn_my_hit_run_status')) {
      countReads++;
      if (receiptSentAt > 0) {
        receiptToReadMs.push(Math.round(performance.now() - receiptSentAt));
        receiptSentAt = 0;
      }
      expect(request.postDataJSON()).toEqual({ p_table_id: anchorTableId });
      if (countFailures > 0) {
        countFailures--;
        return route.fulfill({ status: 400, json: { message: 'Status temporarily unavailable' } });
      }
      return fulfillJson(route, [
        {
          table_id: anchorTableId,
          hands_remaining: handsOwed,
          hands_required: 10,
          hands_played: handsPlayed,
          completed: handsPlayed === 10,
          hands_reason: handsOwed > 0 ? 'hit_run' : null,
        },
      ]);
    }
    if (path.endsWith('/fn_lightning_resume_room_playing')) {
      expect(request.postDataJSON()).toEqual({ p_cluster_id: cluster, p_pool_session_id: room });
      resumes++;
      if (resumes === 1)
        return route.fulfill({ status: 400, json: { code: 'PGRST202', message: 'No receipt' } });
      return fulfillJson(route, { ok: true, withdrawn: true });
    }
    if (path.endsWith('/fn_lightning_stop_room_playing')) {
      expect(request.postDataJSON()).toEqual({ p_cluster_id: cluster, p_pool_session_id: room });
      stopRequests.push(
        await page.evaluate(() => ({
          hand: document.querySelector('.table-brand__hand')?.textContent?.trim() ?? null,
          visibleCards: [
            ...document.querySelectorAll('.seat--hero .seat__cards--hero .seat__card--face'),
          ].filter(
            (card) =>
              getComputedStyle(card).opacity === '1' && card.getBoundingClientRect().width > 0
          ).length,
        }))
      );
      return fulfillJson(route, { ok: true, stopping: true, exited: false, in_hand: true });
    }
    if (path.endsWith('/fn_cash_vpip_status')) {
      expect(request.postDataJSON()).toEqual({ p_table_id: anchorTableId });
      vpipReads++;
      return fulfillJson(route, {
        ok: true,
        seated: true,
        required: 40,
        window: 10,
        hands: hand,
        vpip: 60,
        rolling: false,
        warned: false,
      });
    }
    if (path.endsWith('/fn_maintenance_break_state')) return fulfillJson(route, []);
    if (path.endsWith('/fn_cash_effective_buyin'))
      return fulfillJson(route, { min: 80, floor_applied: false });
    if (path.endsWith('/fn_time_bank_allowance'))
      return fulfillJson(route, { uses_remaining: 3, duration_seconds: 30 });
    if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method()))
      return route.abort('blockedbyclient');
    await route.fallback();
  });
  await page.goto(`table/${room}`, { waitUntil: 'domcontentloaded' });
  const hero = page.locator(`.seat--hero[data-player-id="${account.id}"]`);
  const faces = hero.locator('.seat__cards--hero .seat__card--face');
  await expect(hero.locator('.seat__avatar-img')).toBeVisible();
  await expect(faces).toHaveCount(5);
  const picks = hero.locator('.seat__card-pick');
  await expect(page.locator('.table-art-cover')).toBeHidden({ timeout: 15_000 });
  const geometry = await picks.evaluateAll((nodes) =>
    nodes.map((node, i) => {
      const rect = node.getBoundingClientRect();
      const next = nodes[i + 1]?.getBoundingClientRect();
      const exposed = next ? next.left - rect.left : rect.width;
      const hit = document.elementFromPoint(rect.left + exposed / 2, rect.top + rect.height / 2);
      return {
        width: rect.width,
        height: rect.height,
        exposed,
        right: rect.right,
        viewport: innerWidth,
        hit: hit?.closest('.seat__card-pick') === node,
      };
    })
  );
  for (const card of geometry) {
    expect(card.hit).toBe(true);
    expect(card.exposed).toBeGreaterThanOrEqual(card.width * 0.45 - 1);
    expect(card.right).toBeLessThanOrEqual(card.viewport);
  }
  await testInfo.attach('lightning-plo5-cards.png', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
  await expect(page.getByTestId('vpip-badge')).toContainText('60%');
  await expect(page.locator('.hero-vpip')).not.toContainText('Hands Before You Can Leave');
  const countdown = page.getByTestId('hit-run-count-pill');
  await expect(countdown).toBeVisible();
  await expect(page.locator('.table-brand').getByRole('status')).toContainText(
    'Hands Before You Can Leave'
  );
  expect(
    await countdown.evaluate((node) =>
      node.previousElementSibling?.classList.contains('table-brand__line--hand')
    )
  ).toBe(true);
  await countdown.getByRole('button').click();
  const rules = page.getByRole('dialog', { name: 'Hand Count Rules' });
  await expect(rules).toBeVisible();
  await expect(rules).toContainText('Losing Your Profit Pauses This Count');
  await rules.getByRole('button', { name: 'Close' }).click();
  await expect(rules).toBeHidden();
  const vpip = page.getByTestId('vpip-badge');
  const initialBox = await vpip.boundingBox();
  if (!initialBox) throw new Error('Lightning VPIP has no rendered bounds');
  const portrait = await hero.locator('.seat__avatar-img').elementHandle();
  const card = await faces.first().elementHandle();
  if (!portrait || !card) throw new Error('Lightning hero nodes were not rendered');
  const cardWords = await faces
    .locator('img')
    .evaluateAll((nodes) => nodes.map((node) => (node as HTMLImageElement).alt));
  for (const assignedSeat of [3, 2, 1]) {
    seat = assignedSeat;
    send(snapshot());
    send(holeCards());
    await expect(hero).toHaveAttribute('data-seat-num', String(seat));
    expect(
      await hero
        .locator('.seat__avatar-img')
        .evaluate((node, original) => node === original, portrait)
    ).toBe(true);
    expect(await faces.first().evaluate((node, original) => node === original, card)).toBe(true);
    expect(
      await faces
        .locator('img')
        .evaluateAll((nodes) => nodes.map((node) => (node as HTMLImageElement).alt))
    ).toEqual(cardWords);
  }
  await page.getByRole('button', { name: 'Leave Next Hand', exact: true }).click();
  const waitingLeave = page.getByRole('button', { name: 'Playing One More Hand', exact: true });
  await waitingLeave.click();
  expect(resumes).toBe(0);
  await page.getByRole('button', { name: 'Leave Next Hand', exact: true }).click();
  await expect(waitingLeave).toBeVisible();
  const queuedNotice = page
    .locator('.toast')
    .filter({ hasText: 'You Will Play One More Hand Before Leaving' });
  await expect(queuedNotice).toBeVisible();
  expect(
    await queuedNotice.evaluate((node) => {
      const bar = document.querySelector('.action-panel-wrapper');
      const bounds = node.getBoundingClientRect();
      return (
        !!bar &&
        bounds.top >= 0 &&
        bounds.bottom < innerHeight / 2 &&
        bounds.bottom <= bar.getBoundingClientRect().top
      );
    })
  ).toBe(true);
  expect(stopRequests).toHaveLength(0);
  // An early folder's previous hands may settle while the current hand stays
  // on screen. Only the committed status read determines what the felt shows.
  const sendSettlement = (settledHand: number) => {
    receiptSentAt = performance.now();
    const id = `4a4d0000-0000-4000-8000-${String(settledHand).padStart(12, '0')}`;
    send({
      type: 'EVENT',
      tableId: room,
      ts: Date.now(),
      payload: {
        type: 'hand_history_saved',
        table_id: room,
        pool_session_id: room,
        player_id: account.id,
        hand_number: settledHand,
        hand_id: id,
        lightning_hand_id: id,
      },
    });
  };
  const count = page.locator('.table-brand__meta').getByTestId('hit-run-count-pill');
  await expect(count.locator('.hit-run-pill__count')).toHaveText('4');
  handsOwed = 3;
  handsPlayed = 7;
  countFailures = 1;
  sendSettlement(8);
  await expect(count.locator('.hit-run-pill__count')).toHaveText('3');
  countFailures = 2;
  sendSettlement(8);
  const retry = page.getByRole('button', { name: 'Hand Count Unavailable · Retry' });
  await expect(retry).toBeVisible();
  await retry.click();
  await expect(count.locator('.hit-run-pill__count')).toHaveText('3');
  // Out of profit the countdown pauses and the felt hides it without
  // discarding the stored count (#10976, f5ab740e7). The resume at the same
  // number is pinned in tests/charles-rule-paused-display.test.tsx.
  handsOwed = 0;
  sendSettlement(9);
  const paused = page.locator('.table-brand__meta').getByTestId('hit-run-paused-pill');
  await expect(count).toHaveCount(0);
  await expect(paused).toHaveCount(0);
  handsPlayed = 10;
  sendSettlement(10);
  await expect(paused).toHaveCount(0);
  await expect(count).toHaveCount(0);
  await expect(page.locator('.table-brand__hand')).toContainText('Hand #10');
  const updatedBox = await vpip.boundingBox();
  if (!updatedBox) throw new Error('Lightning VPIP disappeared during settlement');
  expect(Math.abs(updatedBox.x - initialBox.x)).toBeLessThanOrEqual(1);
  expect(Math.abs(updatedBox.y - initialBox.y)).toBeLessThanOrEqual(1);
  expect(stopRequests).toHaveLength(0);
  uncertainFold = true;
  await page.locator('.pre-action-btn.fold').click();
  await expect(page.getByText(/Your Action Could Not Be Confirmed/i)).toBeVisible();
  const priorSockets = [...sockets];
  sockets.clear();
  await Promise.all(
    priorSockets.map((socket) => socket.close({ code: 1012, reason: 'Service Restart' }))
  );
  await expect.poll(() => sockets.size).toBeGreaterThan(0);
  expect(foldPosts).toBe(1);
  uncertainFold = false;
  await tapLightningFold(page, room, '4a4d0000-0000-4000-8000-000000000010');
  const folded = snapshot();
  send({
    ...folded,
    state: {
      ...folded.state,
      stage: 'waiting',
      hand_id: null,
      players: [],
      current_bet: 0,
      current_player: null,
      dealer_seat: 0,
      pot: 0,
      action_context: null,
      turn_start_time_ms: 0,
      turn_duration_ms: 0,
      turn_deadline_ms: 0,
      lightning: {
        ...folded.state.lightning,
        hand_id: null,
        fast_fold_available: false,
        player_balance: { user_id: account.id, stack: 500 },
      },
    },
  });
  await expect(page.locator('.pre-action-btn.fold')).toHaveCount(0);

  hand = 11;
  cards[0] = { rank: 'Q', suit: 'c' };
  send({
    type: 'EVENT',
    tableId: room,
    ts: Date.now(),
    payload: {
      type: 'hand_started',
      table_id: room,
      hand_number: hand,
      dealer_seat: 6,
      timestamp: Date.now(),
      lightning_arrival_ms: 420,
    },
  });
  send(snapshot());
  send(holeCards());
  await expect(hero.locator('.seat__cards--deal-pending')).toBeAttached();
  await expect(page.locator('.pre-action-bar, .action-panel--active')).toHaveCount(0);
  expect(stopRequests).toHaveLength(0);
  await page.waitForFunction(() =>
    window.lightningFoldProof?.frames.some((frame) => frame.flight === 30)
  );
  decisionAt = Date.now();
  send(snapshot());
  const action = page.locator('.action-panel--active button:enabled').first();
  await expect(action).toBeVisible();
  const decisionVisibleAt = await page.evaluate(() => Date.now());
  for (const boundary of [10, 11]) {
    send({
      type: 'EVENT',
      tableId: room,
      ts: Date.now(),
      payload: {
        type: 'hand_started',
        table_id: room,
        hand_number: boundary,
        dealer_seat: 6,
        timestamp: Date.now(),
      },
    });
    await page.evaluate(
      () =>
        new Promise<void>((done) =>
          requestAnimationFrame(() => requestAnimationFrame(() => done()))
        )
    );
  }
  await verifyLightningFoldFrames(
    page,
    hand,
    decisionAt,
    30_000,
    ['Queen Of Clubs', 'King Of Diamonds', 'Ten Of Hearts', 'Nine Of Clubs', 'Eight Of Spades'],
    testInfo
  );
  await testInfo.attach('lightning-plo5-decision.png', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
  await testInfo.attach('lightning-decision-timing.json', {
    body: JSON.stringify({
      decisionAt,
      observedAt: decisionVisibleAt,
      deadline: decisionAt + 30_000,
      observedRemainingMs: decisionAt + 30_000 - decisionVisibleAt,
      geometry,
    }),
    contentType: 'application/json',
  });
  await expect(page.locator('.table-brand__hand')).toContainText('Hand #11');
  await expect(page.getByTestId('vpip-badge')).toContainText('60%');
  await expect.poll(() => stopRequests).toEqual([{ hand: 'Hand #11', visibleCards: 5 }]);
  await expect(faces.first()).toHaveCSS('opacity', '1');
  expect(
    await faces
      .locator('img')
      .evaluateAll((nodes) => nodes.map((node) => (node as HTMLImageElement).alt))
  ).not.toEqual(cardWords);
  await expect(page.getByTestId('hero-hand-count')).toHaveCount(0);
  await expect.poll(() => vpipReads).toBeGreaterThanOrEqual(2);
  const stack = await hero.locator('.seat__stack').innerText();
  const finishingLeave = page.getByRole('button', { name: 'Leaving After This Hand', exact: true });
  await finishingLeave.click();
  await expect.poll(() => resumes).toBe(1);
  await expect
    .poll(() =>
      page.evaluate(
        ({ id, room }) =>
          localStorage.getItem('ca:lightning-leave-after-hand:v1:' + id + ':' + room),
        { id: account.id, room }
      )
    )
    .toBe('resuming');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect.poll(() => resumes).toBe(2);
  await expect(page.getByRole('button', { name: 'Leave Next Hand', exact: true })).toBeVisible();
  const readsBeforeReplay = countReads;
  // A delayed earlier settlement must refresh the authoritative count without
  // painting its finished hand over the cards, stack, or hand number on B.
  for (const event of ['pot_win', 'hand_complete']) {
    send({
      type: 'EVENT',
      tableId: room,
      ts: Date.now(),
      payload: { type: event, table_id: room, hand_number: 8, winner_ids: [account.id], pot: 40 },
    });
  }
  sendSettlement(8);
  await expect.poll(() => countReads).toBeGreaterThan(readsBeforeReplay);
  await expect(count).toHaveCount(0);
  await expect(paused).toHaveCount(0);
  await expect(hero.locator('.seat__stack')).toHaveText(stack);
  await expect(page.locator('.table-brand__hand')).toContainText('Hand #11');
  await expect(faces).toHaveCount(5);
  const award = {
    type: 'EVENT',
    tableId: room,
    ts: Date.now(),
    payload: {
      type: 'bbj_payout_complete',
      table_id: anchorTableId,
      hand_number: 10,
      emitted_at: Date.now(),
      totalPayout: 1000,
      loser: { userId: VILLAIN_ID, share: 500 },
      winner: { userId: '66666666-7777-4888-8999-aaaaaaaaaaa3', share: 250 },
      tableShare: 250,
      perPlayerShare: 125,
      tablePlayerIds: [account.id, '66666666-7777-4888-8999-aaaaaaaaaaa4'],
      updatedStacks: [{ userId: account.id, stack: 9999 }],
    },
  };
  send(award);
  const notice = page.getByText(/Bad Beat Jackpot: You Won 125(?:\.00)? From Hand #10\./).first();
  await expect(notice).toBeVisible();
  const celebration = page.getByRole('dialog', { name: /^Bad Beat Jackpot Hit\. Total Payout/ });
  await expect(celebration).toBeVisible();
  await expect(celebration.locator('.bbj-hero-share')).toContainText('125.00');
  await expect(celebration).toContainText('Payout Destination: Your Club Wallet');
  await expect(celebration).not.toContainText('Table Balance');
  expect(await hero.locator('.seat__stack').innerText()).toBe(stack);
  await expect(notice).toHaveCount(0, { timeout: 10_000 });
  send(award);
  // The following consumed hand is an acknowledgement after the replay,
  // so this assertion cannot pass just because the socket has not run yet.
  decisionAt = 0;
  hand = 12;
  send(snapshot());
  send(holeCards());
  await expect(page.locator('.table-brand__hand')).toContainText('Hand #12');
  await expect(notice).toHaveCount(0);
  expect(await hero.locator('.seat__stack').innerText()).toBe(stack);
  console.log(
    '[hero-celebration] published Lightning: stable hero/cards, locked VPIP, settlement countdown, top toast, next deal visible before stop, old-hand BBJ125, current stack unchanged'
  );
  if (await celebration.isVisible()) await page.keyboard.press('Escape');
  await verifyLightningPreviousHandReview(page, {
    room,
    viewer: account.id,
    number: 11,
    dealId: '4a4d0000-0000-4000-8000-000000000011',
    advance: () => {
      hand = 13;
      send(snapshot());
      send(holeCards());
    },
    disconnect: async () => {
      const active = [...sockets];
      sockets.clear();
      await Promise.all(
        active.map((socket) => socket.close({ code: 1012, reason: 'Service Restart' }))
      );
    },
  });
  await verifyLightningStaleCashout(page, {
    tableId: anchorTableId,
    seatNumber: 1,
    occupancyId: '55555555-5555-4555-8555-555555555555',
    poolSessionId: room,
  });
  expect(receiptToReadMs.length).toBeGreaterThanOrEqual(4);
  return receiptToReadMs;
}

test.describe('published hero showdown celebrations', () => {
  test.skip(
    !CERTIFICATION_ENABLED,
    'Set GAMEPLAY_CUSTOMIZATION_CERTIFICATION=1 in the trusted post-deploy job.'
  );

  test('only an awarded hero celebrates a published showdown, including chops', async ({
    browser,
    baseURL,
    request,
  }, testInfo) => {
    test.setTimeout(180_000 + CLEANUP_FREEZE_ALLOWANCE_MS);
    if (!baseURL) throw new Error('A deployed BASE_URL is required.');
    const expectedSha = process.env.LIVE_SHA || '';
    if (!/^[0-9a-f]{40}$/.test(expectedSha))
      throw new Error('The exact published LIVE_SHA is required for celebration proof.');
    const environment = requireCustomizationCertificationEnvironment();
    let account: TemporaryCustomizationAccount | undefined;
    let context: BrowserContext | undefined;
    let journeyFailure: unknown;
    const cleanupFailures: unknown[] = [];
    const verifyPublication = async (point: string) => {
      for (const origin of [
        'https://ca-static.smarter.poker/build-info.json',
        'https://smarter.poker/hub/club-arena/build-info.json',
      ]) {
        const response = await request.get(`${origin}?hero-celebration=${Date.now()}`, {
          timeout: 15_000,
          headers: { 'Cache-Control': 'no-cache' },
        });
        expect(response.ok(), `${point}: public build provenance is readable`).toBe(true);
        expect((await response.json()).ca_sha, `${point}: ${origin}`).toBe(expectedSha);
      }
    };

    try {
      await test.step(
        'verify the served hero celebration with local hand events',
        async () => {
          await verifyPublication('before');
          account = await createTemporaryCustomizationAccount(environment, 'hero-celebration', 0);
          const joined = await account.client.rpc('fn_join_club', { p_club_id: CLUB_ID });
          if (joined.error) throw joined.error;
          if (joined.data && typeof joined.data === 'object' && 'error' in joined.data)
            throw new Error(String(joined.data.error));
          const { tableId, tableRow } = await projectedGameplayTable(environment);
          const runtime: RuntimeProfile = { avatar: HERO_AVATAR, frame: null, aura: null };
          // This opponent exists only in the projected browser hand.
          VILLAIN_ID = '66666666-7777-4888-8999-aaaaaaaaaaaa';
          context = await browser.newContext({
            ...devices['iPhone 13'],
            baseURL,
            serviceWorkers: 'block',
            storageState: { cookies: [], origins: [] },
          });
          context.setDefaultTimeout(15_000);
          context.setDefaultNavigationTimeout(30_000);
          await installEngineProjection(context, tableId, account.id, runtime);
          await installRuntimeDataProjection(
            context,
            tableRow,
            account.id,
            runtime,
            new OneShotRequestGate(),
            new OneShotRequestGate()
          );
          const page = await context.newPage();
          await signIn(page, baseURL, account);
          // Block writes before the synthetic seat first renders: TablePage
          // starts an HTTP heartbeat independently of its projected socket.
          // These three reads are fulfilled locally by the projection above.
          await blockProjectedTableWrites(page);
          await page.goto(`table/${tableId}`, {
            waitUntil: 'domcontentloaded',
            timeout: 30_000,
          });
          const root = page.locator('.multi-table-page__table-slot--active .table-page');
          await expect(root).toBeVisible({ timeout: 30_000 });
          await expect(root.locator('.seat-wrapper--hero .seat__avatar')).toBeVisible();
          await expect(root.locator('.community-cards .card-image').first()).toBeVisible();
          await verifyHeroCelebrations(page, tableId, account.id, VILLAIN_ID);
          await context.close();
          context = await browser.newContext({
            ...devices['iPhone 13'],
            baseURL,
            serviceWorkers: 'block',
            storageState: { cookies: [], origins: [] },
          });
          context.setDefaultTimeout(15_000);
          context.setDefaultNavigationTimeout(30_000);
          const lightningPage = await context.newPage();
          await signIn(lightningPage, baseURL, account);
          const receiptToReadMs = await verifyPublishedLightning(
            context,
            lightningPage,
            account,
            tableId,
            testInfo
          );
          // The virtual browser hand cannot write a real settlement. Independently
          // time the actual read RPC with the same disposable authenticated account.
          // A new, unfunded account has no pool session. The deployed database
          // must refuse both commands before calling either underlying mutation.
          for (const rpc of [
            'fn_lightning_stop_room_playing',
            'fn_lightning_resume_room_playing',
          ]) {
            const result = await account.client.rpc(rpc, {
              p_cluster_id: crypto.randomUUID(),
              p_pool_session_id: crypto.randomUUID(),
            });
            expect(result.error, rpc).toBeNull();
            expect(result.data, rpc).toMatchObject({ ok: false, reason: 'SESSION_CHANGED' });
          }
          const stoppedAnchor = await account.client.rpc('fn_lightning_stopped_leave_anchor', {
            p_cluster_id: crypto.randomUUID(),
            p_pool_session_id: crypto.randomUUID(),
            p_occupancy_id: crypto.randomUUID(),
          });
          expect(stoppedAnchor.error).toBeNull();
          expect(stoppedAnchor.data).toBeNull();
          const auth = await account.client.auth.getSession();
          if (auth.error || !auth.data.session)
            throw new Error('The witness account lost its session');
          // No identifiers are sent: this exercises the deployed authenticated
          // ingress, which must refuse before looking up a seat or moving chips.
          const missingRoom = await fetch(
            'https://engine.smarter.poker/leave-lightning-occupancy',
            {
              method: 'POST',
              headers: {
                Authorization: 'Bearer ' + auth.data.session.access_token,
                'Content-Type': 'application/json',
              },
              body: '{}',
              signal: AbortSignal.timeout(10_000),
            }
          );
          expect(missingRoom.status).toBe(400);
          expect(await missingRoom.json()).toMatchObject({
            success: false,
            error: 'Original Lightning room required',
          });
          const rpcStarted = performance.now();
          const actualRead = await account.client.rpc('fn_my_hit_run_status', {
            p_table_id: tableId,
          });
          const readRoundTripMs = Math.round(performance.now() - rpcStarted);
          expect(actualRead.error).toBeNull();
          expect(Array.isArray(actualRead.data)).toBe(true);
          console.log(
            '[lightning-countdown-timing]',
            JSON.stringify({ receiptToReadMs, readRoundTripMs })
          );
          await testInfo.attach('lightning-countdown-timing', {
            body: JSON.stringify({
              projectedReceiptToReadRequestMs: receiptToReadMs,
              authenticatedRpcRoundTripMs: readRoundTripMs,
            }),
            contentType: 'application/json',
          });
          await testInfo.attach('published-lightning-hero-vpip-bbj', {
            body: await lightningPage.screenshot(),
            contentType: 'image/png',
          });
          await verifyPublication('after');
          console.log(`[hero-celebration] exact served client verified: ${expectedSha}`);
        },
        { timeout: 180_000 }
      );
    } catch (error) {
      journeyFailure = error;
    } finally {
      // Keep the helper's page-specific write blocker installed until close.
      // Its native WebSocket patch belongs only to this disposable browser.
      await context?.close().catch((error) => cleanupFailures.push(error));
      if (account) {
        await cleanupTemporaryCustomizationAccount(environment, account).catch((error) =>
          cleanupFailures.push(error)
        );
        if (cleanupFailures.length === 0)
          console.log('[hero-celebration] owned zero-balance fixture cleanup passed');
      }
    }
    if (journeyFailure || cleanupFailures.length)
      throw new AggregateError(
        [...(journeyFailure ? [journeyFailure] : []), ...cleanupFailures],
        withCauses('Hero celebration proof or cleanup failed:', [
          ...(journeyFailure ? [journeyFailure] : []),
          ...cleanupFailures,
        ])
      );
  });
});

test.describe('production routed gameplay customization', () => {
  const JOURNEY_TIMEOUT_MS = 600_000;
  const CASE_TIMEOUT_MS = JOURNEY_TIMEOUT_MS + CLEANUP_FREEZE_ALLOWANCE_MS;
  test.describe.configure({ mode: 'serial', timeout: CASE_TIMEOUT_MS });
  test.skip(
    !CERTIFICATION_ENABLED,
    'Set GAMEPLAY_CUSTOMIZATION_CERTIFICATION=1 in the trusted post-deploy job.'
  );

  test('mobile table art, cards and avatar styles repaint now, persist, and reconcile live', async ({
    browser,
    baseURL,
  }) => {
    test.setTimeout(CASE_TIMEOUT_MS);
    if (!baseURL) throw new Error('A deployed BASE_URL is required.');

    const environment = requireCustomizationCertificationEnvironment();
    let account: TemporaryCustomizationAccount | undefined;
    let notesOpponent: TemporaryCustomizationAccount | undefined;
    let writerContext: BrowserContext | undefined;
    let readerContext: BrowserContext | undefined;
    let journeyFailure: unknown;
    let captureReconciliationFailure: (() => Promise<void>) | undefined;
    const cleanupFailures: unknown[] = [];

    try {
      account = await createTemporaryCustomizationAccount(environment, 'gameplay-runtime', 0);
      notesOpponent = await createTemporaryCustomizationAccount(environment, 'gameplay-notes', 0);
      VILLAIN_ID = notesOpponent.id;
      const joined = await account.client.rpc('fn_join_club', { p_club_id: CLUB_ID });
      if (joined.error) throw joined.error;
      if (joined.data && typeof joined.data === 'object' && 'error' in joined.data) {
        throw new Error(String(joined.data.error));
      }

      // Do not create a settings row here. The first routed paint must prove
      // the maintained fresh-account defaults, especially White D.
      const freshTheme = await readTheme(environment, account.id);
      if (freshTheme?.button_id && freshTheme.button_id !== BASELINE.button_id) {
        throw new Error(`Fresh-account dealer default was ${String(freshTheme.button_id)}.`);
      }
      const baselineProfile = await account.client
        .from('profiles')
        .update({
          arena_avatar_url: HERO_AVATAR,
          use_avatar_as_profile_pic: true,
          equipped_frame: null,
          equipped_aura: null,
        })
        .eq('id', account.id);
      if (baselineProfile.error) throw baselineProfile.error;

      const { tableId, tableRow } = await projectedGameplayTable(environment);

      const runtime: RuntimeProfile = { avatar: HERO_AVATAR, frame: null, aura: null };
      const writerThemeGate = new OneShotRequestGate();
      const writerProfileGate = new OneShotRequestGate();
      const readerThemeGate = new OneShotRequestGate();
      const readerProfileGate = new OneShotRequestGate();

      writerContext = await browser.newContext({
        ...devices['iPhone 13'],
        baseURL,
        storageState: { cookies: [], origins: [] },
      });
      readerContext = await browser.newContext({
        ...devices['iPhone 13'],
        baseURL,
        storageState: { cookies: [], origins: [] },
      });
      for (const [context, themeGate, profileGate] of [
        [writerContext, writerThemeGate, writerProfileGate],
        [readerContext, readerThemeGate, readerProfileGate],
      ] as const) {
        context.setDefaultTimeout(30_000);
        await installEngineProjection(context, tableId, account.id, runtime);
        await installRuntimeDataProjection(
          context,
          tableRow,
          account.id,
          runtime,
          themeGate,
          profileGate
        );
      }

      const writer = await writerContext.newPage();
      const reader = await readerContext.newPage();
      const writerRealtime = observeRealtime(writer, account.id, tableId);
      const readerRealtime = observeRealtime(reader, account.id, tableId);
      // The legacy booleans include join replies, and player-appearance-sync is
      // the separate avatar carrier. Retain exact own-row table-art evidence so
      // a failed repaint names whether the expected field actually arrived.
      const expectedFirstTableArt = { gameType: 'ALL', fields: { table_id: 'carbon_red' } };
      const writerTableArtRealtime = observeAppearanceRealtime(
        writer,
        account.id,
        'table-art',
        expectedFirstTableArt
      );
      const readerTableArtRealtime = observeAppearanceRealtime(
        reader,
        account.id,
        'table-art',
        expectedFirstTableArt
      );
      await signIn(writer, baseURL, account, {});

      await test.step('open the cash table from the lobby on 393px WebKit', async () => {
        const phone = await webkit.launch();
        let context: BrowserContext | undefined;
        try {
          const size = { width: 393, height: 852 };
          context = await phone.newContext({
            ...devices['iPhone 13'],
            screen: size,
            viewport: size,
            serviceWorkers: 'block',
            baseURL,
            storageState: { cookies: [], origins: [] },
          });
          await installEngineProjection(context, tableId, account!.id, runtime);
          await installRuntimeDataProjection(
            context,
            tableRow,
            account!.id,
            runtime,
            new OneShotRequestGate(),
            new OneShotRequestGate()
          );
          const page = await context.newPage();
          await signIn(page, baseURL, account!, { approvedBy: writer });
          await page.goto(`clubs/${CLUB_ID}`, { waitUntil: 'domcontentloaded' });
          await expect(page.locator('.club-home')).toBeVisible();
          await blockProjectedTableWrites(page);
          await page.goto(`table/${tableId}`, { waitUntil: 'domcontentloaded' });
          expect(await page.evaluate(() => screen.width)).toBe(393);
          const root = page.locator('.multi-table-page__table-slot--active .table-page');
          await expectClassicCountdownOnFelt(root);
          await expect(root.locator('.table-art-cover')).toBeHidden({ timeout: 30_000 });
          await expect(root.locator('.seat-wrapper--hero .seat__info')).toBeVisible();
          const geometry = await root.evaluate((el) => {
            const rect = (selector: string) => {
              const target = el.querySelector(selector);
              if (!target) throw new Error('Missing layout element: ' + selector);
              return target.getBoundingClientRect().toJSON();
            };
            return {
              pill: rect('[data-testid="hit-run-count-pill"] button'),
              felt: rect('.table-surface'),
              hand: rect('.table-brand__line--hand'),
              heroPanels: [
                rect('.seat-wrapper--hero .seat__info'),
                ...Array.from(
                  el.querySelectorAll('.hero-vpip [data-testid="vpip-badge"]'),
                  (badge) => badge.getBoundingClientRect().toJSON()
                ).filter((box) => box.width && box.height),
              ],
            };
          });
          console.log('[393px-countdown-geometry]', JSON.stringify(geometry));
          await test.info().attach('393px-countdown-geometry', {
            contentType: 'application/json',
            body: JSON.stringify(geometry),
          });
          expect(
            countdownPlacementError(
              geometry.pill,
              geometry.felt,
              geometry.hand,
              geometry.heroPanels
            ),
            JSON.stringify(geometry)
          ).toBeNull();
        } finally {
          // Match the two main projection contexts below. A pending profile
          // route.fetch must not replace this journey's assertion with a
          // browser-disposal exception. Page-level write refusal stays armed.
          await context?.unrouteAll({ behavior: 'ignoreErrors' });
          await phone.close();
        }
      });

      // Only the enrolled writer receives the next approval after WebKit closes.
      await signIn(reader, baseURL, account, { approvedBy: writer });
      // Witness the writer table's own read of the player's noted opponents, so
      // "no post-it" below is a statement about a table that has finished asking.
      const writerFirstNotedRead = watchNotedPlayersRead(
        writer,
        account.id,
        NOTED_PLAYERS_READ_TIMEOUT
      );
      await Promise.all([
        writer.goto(`table/${tableId}`, {
          waitUntil: 'domcontentloaded',
          timeout: RESPONSE_TIMEOUT,
        }),
        reader.goto(`table/${tableId}`, {
          waitUntil: 'domcontentloaded',
          timeout: RESPONSE_TIMEOUT,
        }),
      ]);

      const writerRoot = writer.locator('.multi-table-page__table-slot--active .table-page');
      const readerRoot = reader.locator('.multi-table-page__table-slot--active .table-page');
      captureReconciliationFailure = async () => {
        const reads = await Promise.allSettled([
          readServiceRows<Record<string, unknown>>(
            environment,
            'user_theme_settings',
            new URLSearchParams({
              select: 'game_type,table_id,updated_at',
              user_id: `eq.${account!.id}`,
            })
          ),
          writerRoot.getAttribute('data-felt-theme', { timeout: 5_000 }),
          readerRoot.getAttribute('data-felt-theme', { timeout: 5_000 }),
          readerRoot.getAttribute('data-player-appearance-sync', { timeout: 5_000 }),
          ...[writer, reader].map((page) =>
            page.evaluate((userId) => {
              const observedAt = new Date().toISOString();
              try {
                const parsed = JSON.parse(
                  localStorage.getItem(`ca_user_theme_rows:${userId}`) || '[]'
                );
                const rows = Array.isArray(parsed)
                  ? parsed.slice(0, 8).map((row) => ({
                      gameType: typeof row?.game_type === 'string' ? row.game_type : null,
                      feltMatchesExpected: row?.table_id === 'carbon_red',
                      serverFeltMatchesExpected: row?.server_values?.table_id === 'carbon_red',
                      updatedAt: typeof row?.updated_at === 'string' ? row.updated_at : null,
                      serverUpdatedAt:
                        typeof row?.server_updated_at === 'string' ? row.server_updated_at : null,
                    }))
                  : null;
                return { observedAt, rows };
              } catch {
                return { observedAt, outcome: 'unavailable' };
              }
            }, account!.id)
          ),
        ]);
        const value = (index: number) => {
          const result = reads[index];
          return result.status === 'fulfilled' ? result.value : { outcome: 'unavailable' };
        };
        const nativeRows = value(0);
        const savedAll = Array.isArray(nativeRows)
          ? nativeRows.find((row) => row?.game_type === 'ALL')
          : null;
        await test.info().attach('gameplay-appearance-reconciliation.json', {
          contentType: 'application/json',
          body: Buffer.from(
            JSON.stringify({
              observedAt: new Date().toISOString(),
              // Fixed safe projection only: never sessions, headers or profiles.
              persistedTheme:
                savedAll && typeof savedAll === 'object'
                  ? Object.fromEntries(
                      ['game_type', 'table_id', 'updated_at'].map((key) => [key, savedAll[key]])
                    )
                  : value(0),
              writerFelt: value(1),
              readerFelt: value(2),
              readerSync: value(3),
              writerThemeCache: value(4),
              readerThemeCache: value(5),
              writerRealtime,
              readerRealtime,
              writerTableArtRealtime,
              readerTableArtRealtime,
              nativeThemeBuckets: projectThemeBucketEvidence(nativeRows, 'carbon_red'),
            })
          ),
        });
      };
      const writerTableArt = writerRoot.locator('.table-art');
      const writerDealer = writerRoot.locator('.dealer-button');
      const writerCardBack = writerRoot.locator('.seat__cards--opponent .card-back').first();
      const writerFaceCard = writerRoot.locator('.community-cards .card-image').first();
      const writerHero = writerRoot.locator('.seat-wrapper--hero .seat__avatar');
      const readerHero = readerRoot.locator('.seat-wrapper--hero .seat__avatar');

      await expect(writerRoot).toBeVisible({ timeout: 30_000 });
      await expect(readerRoot).toBeVisible({ timeout: 30_000 });
      await expectClassicCountdownOnFelt(writerRoot);
      await expect(writerTableArt).toBeVisible({ timeout: 30_000 });
      await expect
        .poll(
          () =>
            writerTableArt.evaluate(
              (image) =>
                image instanceof HTMLImageElement && image.complete && image.naturalWidth > 0
            ),
          { timeout: RESPONSE_TIMEOUT }
        )
        .toBe(true);
      await expect(writerRoot).toHaveAttribute('data-felt-theme', BASELINE.table_id);
      await expect(writerRoot).toHaveAttribute('data-background-theme', BASELINE.background_id);
      await expect(writerRoot).toHaveAttribute('data-button-theme', 'classic-white');
      await expect(writerRoot).toHaveAttribute('data-cards-theme', BASELINE.cards_id);
      await expect(writerRoot).toHaveAttribute('data-face-deck', BASELINE.face_deck_id);
      await expect(writerRoot).toHaveAttribute('data-player-appearance-sync', 'live', {
        timeout: RESPONSE_TIMEOUT,
      });
      await expect(readerRoot).toHaveAttribute('data-player-appearance-sync', 'live', {
        timeout: RESPONSE_TIMEOUT,
      });
      await expect(writerCardBack).toBeVisible();
      await expect(writerFaceCard).toBeVisible();

      // Real private note persistence over the deployed opponent-click menu.
      // Only the two isolated certification accounts own these rows. No throw
      // is consumed and the projected table never buys in or changes live play.
      const rivalAvatar = writerRoot.locator('[data-seat-wrapper="2"] .seat__avatar');
      // THE SEAT IS LOOKED AT (2026-12-03). A stored row says nothing about what
      // is painted: the post-it was once under the name plate and once dimmed
      // with a folded seat, and this journey passed both times because it never
      // looked. tests/e2e/support/seatNoteMarkerProof.ts measures what reaches
      // the screen; the opponent's state (acting, folded, away) is never an
      // excuse, so none is read here.
      const rivalSeat = writerRoot.locator('[data-seat-wrapper="2"]');
      const notedBeforeAnyNote = await writerFirstNotedRead.answered('Before any note exists');
      expect(
        notedBeforeAnyNote,
        'Before any note exists: a fresh certification account should have no noted opponents'
      ).toEqual([]);
      await expectNoSeatNoteMarker({ table: writerRoot, when: 'Before any note exists' });
      await tapReady(rivalAvatar);
      const picker = writer.locator('.throwable-selector');
      await expect(picker.locator('.throwable-selector__tabs button')).toHaveText([
        'Favorites',
        'Food',
        'Sports',
        'Reactions',
        'VIP',
      ]);
      const ranking = await account.client.rpc('fn_player_throwable_favorites');
      if (ranking.error) throw ranking.error;
      await expect(picker.locator('[data-throwable-id]')).toHaveCount(10);
      expect(
        await picker
          .locator('[data-throwable-id]')
          .evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-throwable-id')))
      ).toEqual(ranking.data.map((row: { throwable_id: string }) => row.throwable_id));
      await test.info().attach('opponent-favorites', {
        body: await writer.screenshot(),
        contentType: 'image/png',
      });
      await tapReady(
        picker.getByRole('button', { name: /^(Add A Note|Edit Your Note) On This Player$/ })
      );
      const notes = writer.getByRole('dialog', { name: 'Player Notes', exact: true });
      const noteInput = notes.getByRole('textbox', { name: 'Notes About This Player' });
      await expect(noteInput).toBeEnabled();
      await noteInput.fill('Certification Read: Raises Small With Strong Hands.');
      await tapReady(notes.getByRole('button', { name: 'Save Note', exact: true }));
      await expect(notes).toHaveCount(0);
      const ownNote = await account.client
        .from('player_notes')
        .select('notes')
        .eq('user_id', account.id)
        .eq('target_user_id', notesOpponent.id)
        .maybeSingle();
      if (ownNote.error) throw ownNote.error;
      expect(ownNote.data?.notes).toBe('Certification Read: Raises Small With Strong Hands.');
      const privateRead = await notesOpponent.client
        .from('player_notes')
        .select('notes')
        .eq('user_id', account.id);
      if (privateRead.error) throw privateRead.error;
      expect(privateRead.data).toEqual([]);

      // The post-it follows the save onto the opponent's seat, and only there.
      const savedColour = await account.client
        .from('player_notes')
        .select('color_label')
        .eq('user_id', account.id)
        .eq('target_user_id', notesOpponent.id)
        .maybeSingle();
      if (savedColour.error) throw savedColour.error;
      const noteColour = (savedColour.data?.color_label as string | null | undefined) ?? 'none';
      const postItAfterSave = await expectSeatNoteMarkerPainted({
        table: writerRoot,
        seat: rivalSeat,
        colour: noteColour,
        when: 'After Save',
      });
      await test.info().attach('opponent-note-post-it', {
        body: await writer.screenshot(),
        contentType: 'image/png',
      });

      // "I never see it again": a fresh page load of the same table must paint
      // the post-it from the database, with nothing of this session's memory.
      const notedReadAfterReload = watchNotedPlayersRead(
        writer,
        account.id,
        NOTED_PLAYERS_READ_TIMEOUT
      );
      await writer.reload({ waitUntil: 'domcontentloaded', timeout: RESPONSE_TIMEOUT });
      await expect(
        writerRoot,
        'After reloading the noted table: the same table should reopen'
      ).toBeVisible({ timeout: RESPONSE_TIMEOUT });
      expect(
        await notedReadAfterReload.answered('After reloading the noted table'),
        'After reloading the noted table: the database should name the noted opponent'
      ).toContain(notesOpponent.id);
      const postItAfterReload = await expectSeatNoteMarkerPainted({
        table: writerRoot,
        seat: rivalSeat,
        colour: noteColour,
        when: 'After reloading the noted table',
        // A cold load paints the seats under its loading cover first; the
        // post-it has the same budget the table itself has to become ready.
        timeoutMs: RESPONSE_TIMEOUT,
      });
      await test.info().attach('opponent-note-post-it-after-reload', {
        body: await writer.screenshot(),
        contentType: 'image/png',
      });
      await test.info().attach('opponent-note-post-it.json', {
        contentType: 'application/json',
        body: JSON.stringify({ noteColour, postItAfterSave, postItAfterReload }),
      });
      // The reloaded table is brought back to the readiness this journey held
      // before the reload, so every step after it starts where it always did.
      await expect
        .poll(
          () =>
            writerTableArt.evaluate(
              (image) =>
                image instanceof HTMLImageElement && image.complete && image.naturalWidth > 0
            ),
          {
            message: 'After reloading the noted table: the table art should finish loading',
            timeout: RESPONSE_TIMEOUT,
          }
        )
        .toBe(true);
      await expect(
        writerRoot,
        'After reloading the noted table: the appearance channel should be live again'
      ).toHaveAttribute('data-player-appearance-sync', 'live', { timeout: RESPONSE_TIMEOUT });
      await expect(writerCardBack).toBeVisible({ timeout: RESPONSE_TIMEOUT });
      await expect(writerFaceCard).toBeVisible({ timeout: RESPONSE_TIMEOUT });

      await tapReady(rivalAvatar);
      await tapReady(
        picker.getByRole('button', { name: /^(Add A Note|Edit Your Note) On This Player$/ })
      );
      await expect(noteInput).toHaveValue('Certification Read: Raises Small With Strong Hands.');
      await test.info().attach('opponent-notes-persisted', {
        body: await writer.screenshot(),
        contentType: 'image/png',
      });
      await noteInput.fill('');
      await tapReady(notes.getByRole('button', { name: 'Save Note', exact: true }));
      await expect(notes).toHaveCount(0);
      const cleared = await account.client
        .from('player_notes')
        .select('notes')
        .eq('user_id', account.id)
        .eq('target_user_id', notesOpponent.id)
        .maybeSingle();
      if (cleared.error) throw cleared.error;
      // A BLANK SAVE IS A CLEAR (2026-11-04): no text, tags or colour removes
      // the row rather than leaving an empty note that still counts as one.
      expect(cleared.data).toBeNull();
      // The post-it leaves the seat with the note.
      await expectNoSeatNoteMarker({ table: writerRoot, when: 'After the note was cleared' });
      console.log(
        '[player-notes-favorites] opponent menu, ten popular defaults, persisted edit/clear, reopen and private RLS passed'
      );
      console.log(
        '[player-notes-seat] no post-it before a note; after Save the post-it was on the opponent seat only, on screen, topmost across its box and at full strength in the saved colour; it was painted again from the database after a reload; it left the seat when the note was cleared'
      );

      const firstTableArt = await writerTableArt.getAttribute('src');
      const firstRoomPaint = await writerRoot.evaluate(
        (element) => getComputedStyle(element).backgroundImage
      );
      const firstDealerPaint = await writerDealer.evaluate(
        (element) => getComputedStyle(element).backgroundImage
      );
      const firstCardPaint = await writerCardBack.evaluate((element) => {
        const css = getComputedStyle(element);
        return [css.backgroundImage, css.backgroundColor, css.borderColor].join('|');
      });
      const firstFacePaint = await writerFaceCard.evaluate((element) => {
        const css = getComputedStyle(element);
        return [
          css.getPropertyValue('--face-deck-edge'),
          css.getPropertyValue('--face-deck-inner'),
          css.getPropertyValue('--face-deck-glint'),
        ].join('|');
      });

      const settings = await openTableSettings(writer);
      const studio = await openStudio(settings);
      await verifyPublishedControllerSettings(studio, async () => {
        const result = await account!.client
          .from('user_page_preferences')
          .select('value')
          .eq('user_id', account!.id)
          .eq('preference_key', 'action-controller:global')
          .maybeSingle();
        if (result.error) throw result.error;
        return result.data?.value ?? null;
      });
      await expect(
        studio
          .getByRole('region', { name: 'Action Controller', exact: true })
          .getByRole('button', { name: 'Casino Emerald', exact: true })
      ).toHaveAttribute('aria-pressed', 'true');
      await tapReady(studio.getByRole('tab', { name: 'Buttons', exact: true }));
      await expect(studio.getByRole('button', { name: 'White D', exact: true })).toHaveAttribute(
        'aria-pressed',
        'true'
      );
      await chooseAppearance({
        studio,
        gate: writerThemeGate,
        writerRoot,
        readerRoot,
        tab: 'Tables',
        asset: 'Carbon Red',
        attribute: 'data-felt-theme',
        value: 'carbon_red',
        verifyImmediate: async () => {
          await expect.poll(() => writerTableArt.getAttribute('src')).not.toBe(firstTableArt);
        },
      });

      await chooseAppearance({
        studio,
        gate: writerThemeGate,
        writerRoot,
        readerRoot,
        tab: 'Scenes',
        asset: 'Emerald Room',
        attribute: 'data-background-theme',
        value: 'emerald_room',
        verifyImmediate: async () => {
          await expect
            .poll(() => writerRoot.evaluate((element) => getComputedStyle(element).backgroundImage))
            .not.toBe(firstRoomPaint);
          // The maintained portrait contract shows the complete room frame;
          // wide viewports retain cover. Prove the exact five-layer sizing.
          const roomSizing = await writerRoot.evaluate((element) => ({
            size: getComputedStyle(element).backgroundSize,
            portrait: element.ownerDocument.defaultView!.matchMedia('(max-aspect-ratio: 3 / 4)')
              .matches,
          }));
          expect(roomSizing.size).toBe(
            roomSizing.portrait
              ? 'cover, cover, 100% 100%, auto, cover'
              : 'cover, cover, cover, auto, cover'
          );
        },
      });

      await chooseAppearance({
        studio,
        gate: writerThemeGate,
        writerRoot,
        readerRoot,
        tab: 'Buttons',
        asset: 'Red D',
        attribute: 'data-button-theme',
        value: 'red-d-gear',
        verifyImmediate: async () => {
          await expect
            .poll(() =>
              writerDealer.evaluate((element) => getComputedStyle(element).backgroundImage)
            )
            .not.toBe(firstDealerPaint);
        },
      });

      await chooseAppearance({
        studio,
        gate: writerThemeGate,
        writerRoot,
        readerRoot,
        tab: 'Cards',
        asset: 'Forest Weave',
        attribute: 'data-cards-theme',
        value: 'royal',
        verifyImmediate: async () => {
          await expect(writerCardBack).toHaveClass(/card-back--royal/);
          await expect
            .poll(() =>
              writerCardBack.evaluate((element) => {
                const css = getComputedStyle(element);
                return [css.backgroundImage, css.backgroundColor, css.borderColor].join('|');
              })
            )
            .not.toBe(firstCardPaint);
        },
      });

      await chooseAppearance({
        studio,
        gate: writerThemeGate,
        writerRoot,
        readerRoot,
        tab: 'Decks',
        asset: 'Broadcast Pro',
        attribute: 'data-face-deck',
        value: 'broadcast-pro',
        verifyImmediate: async () => {
          await expect(writerFaceCard).toHaveAttribute('data-face-deck', 'broadcast-pro');
          await expect
            .poll(() =>
              writerFaceCard.evaluate((element) => {
                const css = getComputedStyle(element);
                return [
                  css.getPropertyValue('--face-deck-edge'),
                  css.getPropertyValue('--face-deck-inner'),
                  css.getPropertyValue('--face-deck-glint'),
                ].join('|');
              })
            )
            .not.toBe(firstFacePaint);
        },
      });

      await expect
        .poll(() => readTheme(environment, account!.id), { timeout: RESPONSE_TIMEOUT })
        .toMatchObject({
          user_id: account.id,
          game_type: 'ALL',
          table_id: 'carbon_red',
          background_id: 'emerald_room',
          button_id: 'red-d-gear',
          cards_id: 'royal',
          face_deck_id: 'broadcast-pro',
        });
      await expect
        .poll(() => readerRealtime.accountThemeSignal, { timeout: RESPONSE_TIMEOUT })
        .toBe(true);

      await tapReady(studio.getByRole('button', { name: 'Close Table Studio' }));
      await tapReady(settings.getByRole('button', { name: 'Change Avatar' }));
      const gallery = writer.getByRole('dialog', { name: 'Avatar Gallery' });
      await expect(gallery).toBeVisible({ timeout: 30_000 });
      await tapReady(gallery.getByRole('tab', { name: /^Style \(/ }));

      const frameResponse = writer.waitForResponse(
        (response) =>
          response.request().method() === 'PATCH' &&
          new URL(response.url()).pathname.endsWith('/rest/v1/profiles'),
        { timeout: RESPONSE_TIMEOUT }
      );
      const persistedFrame = await runWithOneShotRequestGate({
        gate: writerProfileGate,
        persisted: frameResponse,
        timeoutMs: RESPONSE_TIMEOUT,
        action: () =>
          tapReady(gallery.getByRole('button', { name: 'Slate Frame, Owned', exact: true })),
        verifyImmediate: async () => {
          await expect(writerHero.locator('.sp-cosmetic--frame.frame-slate')).toBeVisible();
          await expect(gallery.locator('.ag-preview .sp-cosmetic--frame.frame-slate')).toHaveCount(
            2
          );
        },
      });
      if (!persistedFrame.ok()) throw new Error('Frame persistence was refused.');
      await expect
        .poll(() => readCosmetics(environment, account!.id), { timeout: RESPONSE_TIMEOUT })
        .toMatchObject({ equipped_frame: 'frame-slate', equipped_aura: null });

      const auraResponse = writer.waitForResponse(
        (response) =>
          response.request().method() === 'PATCH' &&
          new URL(response.url()).pathname.endsWith('/rest/v1/profiles'),
        { timeout: RESPONSE_TIMEOUT }
      );
      const persistedAura = await runWithOneShotRequestGate({
        gate: writerProfileGate,
        persisted: auraResponse,
        timeoutMs: RESPONSE_TIMEOUT,
        action: () =>
          tapReady(gallery.getByRole('button', { name: 'Mist Aura, Owned', exact: true })),
        verifyImmediate: async () => {
          await expect(writerHero.locator('.sp-cosmetic--aura.aura-mist')).toBeVisible();
          await expect(gallery.locator('.ag-preview .sp-cosmetic--aura.aura-mist')).toHaveCount(2);
        },
      });
      if (!persistedAura.ok()) throw new Error('Aura persistence was refused.');
      await expect
        .poll(() => readCosmetics(environment, account!.id), { timeout: RESPONSE_TIMEOUT })
        .toMatchObject({ equipped_frame: 'frame-slate', equipped_aura: 'aura-mist' });

      await expect
        .poll(
          () =>
            readerRealtime.ownerPrivateJoin &&
            readerRealtime.tablePrivateJoin &&
            readerRealtime.ownerPrivateSignal &&
            writerRealtime.ownerPrivateSignal,
          { timeout: RESPONSE_TIMEOUT }
        )
        .toBe(true);
      await publishTableAppearanceSignal(environment, account, tableId);
      await expect
        .poll(() => readerRealtime.tablePrivateSignal && writerRealtime.tablePrivateSignal, {
          timeout: RESPONSE_TIMEOUT,
        })
        .toBe(true);
      await expect(readerHero.locator('.sp-cosmetic--frame.frame-slate')).toBeVisible({
        timeout: RESPONSE_TIMEOUT,
      });
      await expect(readerHero.locator('.sp-cosmetic--aura.aura-mist')).toBeVisible({
        timeout: RESPONSE_TIMEOUT,
      });

      await tapReady(gallery.getByRole('button', { name: 'Done', exact: true }));
      // Minutes after the clear, on the page that made it: nothing late (a
      // realtime echo, a last-seen stamp) may have painted the post-it back.
      await expectNoSeatNoteMarker({
        table: writerRoot,
        when: 'Long after the note was cleared, before the cold reload',
      });
      const notedReadAfterClearedReload = watchNotedPlayersRead(
        writer,
        account.id,
        NOTED_PLAYERS_READ_TIMEOUT
      );
      await writer.reload({ waitUntil: 'domcontentloaded', timeout: RESPONSE_TIMEOUT });
      const reloadedRoot = writer.locator('.multi-table-page__table-slot--active .table-page');
      await expect(reloadedRoot).toHaveAttribute('data-felt-theme', 'carbon_red', {
        timeout: RESPONSE_TIMEOUT,
      });
      await expect(reloadedRoot).toHaveAttribute('data-background-theme', 'emerald_room');
      await expect(reloadedRoot).toHaveAttribute('data-button-theme', 'red-d-gear');
      await expect(reloadedRoot).toHaveAttribute('data-cards-theme', 'royal');
      await expect(reloadedRoot).toHaveAttribute('data-face-deck', 'broadcast-pro');
      await expect(
        reloadedRoot.locator('.seat-wrapper--hero .sp-cosmetic--frame.frame-slate')
      ).toBeVisible({ timeout: RESPONSE_TIMEOUT });
      await expect(
        reloadedRoot.locator('.seat-wrapper--hero .sp-cosmetic--aura.aura-mist')
      ).toBeVisible({ timeout: RESPONSE_TIMEOUT });
      await expect(writer.locator('.studio-game-preview')).toHaveCount(0);
      // The cleared note stays cleared across a cold reload: the reloaded table
      // has asked the database, the answer names nobody, and no seat is marked.
      expect(
        await notedReadAfterClearedReload.answered('After a cold reload once the note was cleared'),
        'After a cold reload once the note was cleared: the database should name no noted opponent'
      ).toEqual([]);
      await expectNoSeatNoteMarker({
        table: reloadedRoot,
        when: 'After a cold reload once the note was cleared',
      });
      console.log(
        '[player-notes-seat] the cleared note stayed off the seat on the same page and after a cold reload'
      );

      console.log('[gameplay-customization] White D was the fresh-account default');
      console.log('[gameplay-customization] routed mobile gameplay repainted before persistence');
      console.log(
        '[gameplay-customization] account settings crossed an authenticated realtime channel'
      );
      console.log(
        '[gameplay-customization] private authenticated table signal reconciled the second table'
      );
      console.log('[gameplay-customization] every selected graphic survived a cold route reload');
      await test.step('verify the writer browser’s controller after cold reload', async () => {
        await expectPublishedControllerSettings(await openTableSettings(writer));
      });
      await test.step('verify the paired reader browser’s controller after cold reload', async () => {
        await reader.reload({ waitUntil: 'domcontentloaded', timeout: RESPONSE_TIMEOUT });
        await expect(
          reader.locator('.multi-table-page__table-slot--active .table-page')
        ).toHaveAttribute('data-felt-theme', 'carbon_red', { timeout: RESPONSE_TIMEOUT });
        await expectPublishedControllerSettings(await openTableSettings(reader));
      });
      console.log(
        '[action-controller] all six palettes rendered; custom preflop/postflop amounts persisted in the account and cold-rehydrated in both paired browsers'
      );
    } catch (error) {
      journeyFailure = error;
      // Evidence must not replace the original journey failure, retry its
      // write, or relax the assertion that the second browser reconciles.
      await captureReconciliationFailure?.().catch(() => undefined);
    } finally {
      // Detach the projection routes before closing. A route callback still
      // awaiting route.fetch() when its context closes throws "Target page,
      // context or browser has been closed", and Playwright reports THAT in
      // place of the journey's own failure: run 37556137203 showed only the
      // profiles route error at line 370 while the board was still drawing
      // "Card Could Not Be Read". The journey verdict above is unchanged.
      await writerContext
        ?.unrouteAll({ behavior: 'ignoreErrors' })
        .catch((error) => cleanupFailures.push(error));
      await readerContext
        ?.unrouteAll({ behavior: 'ignoreErrors' })
        .catch((error) => cleanupFailures.push(error));
      await writerContext?.close().catch((error) => cleanupFailures.push(error));
      await readerContext?.close().catch((error) => cleanupFailures.push(error));
      if (notesOpponent) {
        await cleanupTemporaryCustomizationAccount(environment, notesOpponent).catch((error) =>
          cleanupFailures.push(error)
        );
      }
      if (account) {
        await cleanupTemporaryCustomizationAccount(environment, account).catch((error) =>
          cleanupFailures.push(error)
        );
      }
    }

    if (journeyFailure && cleanupFailures.length) {
      throw new AggregateError(
        [journeyFailure, ...cleanupFailures],
        withCauses('Gameplay customization journey and cleanup both failed:', [
          journeyFailure,
          ...cleanupFailures,
        ])
      );
    }
    if (journeyFailure) throw journeyFailure;
    if (cleanupFailures.length) {
      throw new AggregateError(
        cleanupFailures,
        withCauses('Gameplay customization cleanup failed:', cleanupFailures)
      );
    }
  });
});
