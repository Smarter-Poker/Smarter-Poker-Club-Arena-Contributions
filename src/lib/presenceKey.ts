/**
 * A Realtime presence key that names nobody (2026-12-08).
 *
 * A presence key is visible to everyone joined to the channel. On a public
 * channel that is anyone holding its topic, so an account id as the key named
 * every viewer. Use this for any presence whose readers do not need to know
 * who the entry belongs to. Security review F4.3 / F5.8.
 */
export function randomPresenceKey(prefix: string): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (c && typeof c.randomUUID === 'function') return `${prefix}-${c.randomUUID()}`;
  return `${prefix}-${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
}
