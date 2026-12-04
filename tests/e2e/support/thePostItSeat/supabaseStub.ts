/* Offline stand-in for src/lib/supabase.ts in the seat post-it scene
   (tests/e2e/css/the-post-it-is-never-under-the-plate.spec.ts). The only table the scene
   reads is the viewer's own `player_notes`; a read answers from
   `window.__SEAT_SCENE.notes`, filtered by the `target_user_id` the caller
   asked for, or with an error when the scene says reads fail. Nothing leaves
   the page. Never shipped. */
export const FIXTURE_USER_ID = '00000000-0000-4000-8000-0000000000aa';

interface SceneNote {
  color?: string;
  text?: string;
  tags?: string[];
}
const scene = () =>
  ((window as unknown as { __SEAT_SCENE?: Record<string, unknown> }).__SEAT_SCENE ?? {}) as {
    notes?: Record<string, SceneNote>;
    failRead?: boolean;
  };

function noteRows(target: string | null) {
  const notes = scene().notes ?? {};
  return Object.entries(notes)
    .filter(([id]) => target === null || id === target)
    .map(([id, note]) => ({
      target_user_id: id,
      notes: note.text ?? '',
      color_label: note.color ?? 'none',
      tags: note.tags ?? [],
    }));
}

function builder(table: string): any {
  let single = false;
  let target: string | null = null;
  const result = () => {
    if (table === 'player_notes' && scene().failRead)
      return { data: null, error: { message: 'Fixture Read Failure', code: 'FIXTURE' } };
    const rows = table === 'player_notes' ? noteRows(target) : [];
    return single ? { data: rows[0] ?? null, error: null } : { data: rows, error: null };
  };
  const base: any = {
    then: (ok: (r: unknown) => unknown, bad?: (e: unknown) => unknown) =>
      Promise.resolve(result()).then(ok, bad),
  };
  const proxy: any = new Proxy(base, {
    get(t, key) {
      if (key in t) return t[key];
      if (key === 'maybeSingle' || key === 'single')
        return () => {
          single = true;
          return proxy;
        };
      if (key === 'eq')
        return (column: string, value: string) => {
          if (column === 'target_user_id') target = value;
          return proxy;
        };
      return () => proxy;
    },
  });
  return proxy;
}

const channel = () => {
  const c: any = {
    on: () => c,
    subscribe: (cb?: (s: string) => void) => (cb?.('SUBSCRIBED'), c),
    unsubscribe: () => Promise.resolve('ok'),
    send: () => Promise.resolve('ok'),
    track: () => Promise.resolve('ok'),
    untrack: () => Promise.resolve('ok'),
    presenceState: () => ({}),
  };
  return c;
};

const user = { id: FIXTURE_USER_ID, email: 'fixture@smarter.poker', user_metadata: {} };
const session = { access_token: 'fixture', refresh_token: 'fixture', expires_at: 4e9, user };

export const supabase: any = {
  from: (table: string) => builder(table),
  rpc: () => builder(''),
  channel,
  removeChannel: () => Promise.resolve('ok'),
  removeAllChannels: () => Promise.resolve([]),
  getChannels: () => [],
  realtime: { setAuth: () => undefined, connect: () => undefined },
  functions: { invoke: () => Promise.resolve({ data: null, error: null }) },
  storage: { from: () => ({ getPublicUrl: (p: string) => ({ data: { publicUrl: p } }) }) },
  auth: {
    getSession: () => Promise.resolve({ data: { session }, error: null }),
    getUser: () => Promise.resolve({ data: { user }, error: null }),
    refreshSession: () => Promise.resolve({ data: { session }, error: null }),
    onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => undefined } } }),
    signOut: () => Promise.resolve({ error: null }),
  },
};
export const REQUEST_TOKEN_MARGIN_MS = 90_000;
export async function requestAccessToken() {
  return 'fixture';
}
export async function getAuthUser() {
  return user;
}
export type SupabaseClient = typeof supabase;
export default supabase;
