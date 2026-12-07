/**
 * THE SMARTER HUD: WHO MAY SEE IT (2026-12-03, lanes ENGINE-READ and ENGINE-FIX). The decision is made on the engine;
 * the client flag is presentation only.
 *
 *   'vip'     the viewer has an active VIP membership;
 *   'trial'   never a member, and some of the one free taste of PLAYER_HUD_TRIAL_HANDS hands remains;
 *   'locked'  neither, or the engine could not find out. A locked viewer is sent no seat.
 *
 * VIP SOURCE OF TRUTH. The same test the engine applies before it sells a previous-hand rabbit hunt
 * (ServerTableEngineSettlement.callerHasActiveVip, itself the billing rule of migration 20260909203940): the
 * viewer's profiles row has is_vip true AND (vip_tier is 'lifetime' OR vip_expires_at is null OR it is in the
 * future). The rollout's beta list is a separate read (PlayerHudBetaList.ts); nothing here reads profiles.role.
 *
 * ONE MEMBERSHIP READ AT A TIME PER VIEWER, AND IT CANNOT HANG (review M7). A verdict is kept for
 * PLAYER_HUD_VIP_CACHE_MS. When it is older, ONE read is started for the viewer however many requests arrive
 * (every other request waits on that same read), and the read is given up after
 * PLAYER_HUD_MEMBERSHIP_READ_TIMEOUT_MS (its abort signal fires and the wait ends whether or not the client
 * library honours the signal). After a failed read no new read is started for PLAYER_HUD_MEMBERSHIP_RETRY_MS.
 *
 * A FAILED READ NEVER TURNS A MEMBER INTO A TRIAL VIEWER. While the read fails:
 *   - the LAST GOOD verdict stands for PLAYER_HUD_MEMBERSHIP_GRACE_MS (five minutes) from the moment it was read:
 *     a member stays 'vip', a viewer on trial stays on trial;
 *   - with no good verdict that recent the answer is 'locked'. Nothing is served, so nothing is spent.
 *
 * THE TRIAL IS ONCE PER ACCOUNT, EVER (owner-lane decision 2026-12-03, review L9).
 *   - Its count is stored for ever (the sum across months of the feature `player_hud_trial_hands`): no restart, new
 *     month or cutover starts it again.
 *   - A LAPSED MEMBER DOES NOT GET ONE. A membership row that shows a membership now over (is_vip still true with an
 *     expiry in the past, or any vip_expires_at at all on a row that is not an active member) answers 'locked',
 *     whatever the trial count says: he has had the product. The evidence is the membership row itself; if the
 *     billing side ever clears both fields when a membership ends, that account reads as never a member.
 *   - A new account is a new account: each gets one trial. Nothing ties a trial to a device or a verified identity.
 *
 * WHAT A TRIAL HAND IS (review H1, M1, L2, L3). One trial hand is spent for each ACCEPTED HAND THE VIEWER WAS DEALT
 * INTO while he is on trial and the HUD is being served to him. "Being served" means a packet with at least one
 * seat (/hud/table) or with groups (/hud/player) went to him inside the last PLAYER_HUD_SERVED_TTL_MS. So:
 *   - it is not per request: asking once and keeping the answer, or asking only the popup route, spends the same as
 *     asking every hand;
 *   - a hand is spent once whatever number of tables he plays (the hand's own id, not a per-table memory);
 *   - a hand is spent when it ENDS, so nothing changes in the middle of a hand at that table. A viewer who plays
 *     several tables can run out when a hand at another table ends; a request for a (table, hand number) he was
 *     already served on trial is still answered as 'trial' with 0 hands left (`grants`, bounded per viewer; losing
 *     a grant costs him a plate for the rest of one hand, never a trial hand).
 * The same event meters the usage feature `player_hud` for a member or a trial viewer being served.
 *
 * REVOKED ACCOUNTS (wave 3, 2026-12-06). Platform staff can revoke one account's HUD (PlayerHudRevokedList.ts). A
 * revoked viewer is answered 'locked' before anything else is read: exactly the answer of a viewer with no access, no
 * trial, nothing served or metered from that moment. While the revoked list has never been read every viewer is
 * 'locked' (the list's own rule). Restoring the account restores whatever his membership and trial say.
 *
 * NO DATABASE WRITE PER HAND. The count lives in engine memory; its durable home is the injected `trialPersistence`
 * (production: PlayerHudUsageMeter.ts), written in batches. The stored total is read once per viewer per engine
 * process. WHILE IT CANNOT BE READ THE VIEWER IS 'locked', not on trial. With no persistence injected (tests, a
 * tool) the count is memory only.
 */

export const PLAYER_HUD_TRIAL_HANDS = 100;
export const PLAYER_HUD_VIP_CACHE_MS = 60_000;
/** a membership read is given up after this long */
export const PLAYER_HUD_MEMBERSHIP_READ_TIMEOUT_MS = 2_000;
/** while the membership cannot be read, the last good verdict stands this long after it was read */
export const PLAYER_HUD_MEMBERSHIP_GRACE_MS = 5 * 60_000;
/** after a failed membership read, how long before another is started for the same viewer */
export const PLAYER_HUD_MEMBERSHIP_RETRY_MS = 5_000;
/** a viewer sent a packet is "being served" this long (the table client asks once a hand, so it is kept alive) */
export const PLAYER_HUD_SERVED_TTL_MS = 10 * 60_000;
/** after a failed read of the stored trial count, how long before it is asked again */
export const PLAYER_HUD_TRIAL_READ_RETRY_MS = 15_000;
/** viewers remembered at once; past it the least recently used goes (nothing durable is lost with it) */
export const PLAYER_HUD_ENTITLEMENT_MAX_VIEWERS = 50_000;
/** (table, hand number) trial grants remembered per viewer; see `grants` above */
export const PLAYER_HUD_TRIAL_GRANTS_REMEMBERED = 32;

export interface PlayerHudMembershipRow {
  is_vip?: boolean | null;
  vip_tier?: string | null;
  vip_expires_at?: string | null;
}

/** Pure: is this membership row an active VIP at `now` (the rabbit hunt's test, to the letter). */
export function playerHudMembershipActive(
  row: PlayerHudMembershipRow | null | undefined,
  now: number
): boolean {
  if (!row || row.is_vip !== true) return false;
  if (row.vip_tier === 'lifetime') return true;
  return row.vip_expires_at == null || new Date(row.vip_expires_at).getTime() > now;
}

/**
 * Pure: does this row show a membership that is now over (see THE TRIAL IS ONCE PER ACCOUNT). False for an active
 * member and for a row that never held one.
 */
export function playerHudMembershipLapsed(
  row: PlayerHudMembershipRow | null | undefined,
  now: number
): boolean {
  if (!row || playerHudMembershipActive(row, now)) return false;
  return row.is_vip === true || (row.vip_expires_at !== null && row.vip_expires_at !== undefined);
}

export type PlayerHudAccessDecision =
  | { access: 'vip' }
  | { access: 'trial'; trialHandsLeft: number }
  | { access: 'locked' };

/** Pure: the access of a viewer from his membership and the trial hands he has spent. */
export function decidePlayerHudAccess(input: {
  vipActive: boolean;
  trialHandsUsed: number;
  trialAllowance?: number;
  /** a membership now over: no trial */
  lapsed?: boolean;
}): PlayerHudAccessDecision {
  if (input.vipActive) return { access: 'vip' };
  if (input.lapsed === true) return { access: 'locked' };
  const allowance = input.trialAllowance ?? PLAYER_HUD_TRIAL_HANDS;
  const used = Number.isFinite(input.trialHandsUsed)
    ? Math.max(0, input.trialHandsUsed)
    : allowance;
  const left = Math.max(0, Math.floor(allowance - used));
  return left > 0 ? { access: 'trial', trialHandsLeft: left } : { access: 'locked' };
}

/**
 * Optional durable home of the trial count. `read` is asked once per viewer per engine process (null: nothing
 * stored); `note` is told the new total after a trial hand is spent and must batch on its own side: it is called
 * synchronously, must not throw and must never write once per call.
 */
export interface PlayerHudTrialPersistence {
  read(userId: string): Promise<number | null>;
  note(userId: string, trialHandsUsed: number): void;
}

export interface PlayerHudEntitlementDeps {
  /**
   * the viewer's membership row (profiles: is_vip, vip_tier, vip_expires_at). May reject. `signal` aborts
   * after PLAYER_HUD_MEMBERSHIP_READ_TIMEOUT_MS; the wait ends then whether or not the reader honours it.
   */
  readMembership(userId: string, signal: AbortSignal): Promise<PlayerHudMembershipRow | null>;
  now(): number;
  trialPersistence?: PlayerHudTrialPersistence | null;
  /** one hand of HUD use by a member or a trial viewer (the usage feature `player_hud`); in memory, never throws */
  meterUsage?(userId: string): void;
  /** the staff revoked list (PlayerHudRevokedList.ts); absent, nobody is revoked. Must never throw. */
  revoked?: { isRevoked(userId: string): Promise<boolean> } | null;
  trialAllowance?: number;
  vipCacheMs?: number;
  maxViewers?: number;
  membershipReadTimeoutMs?: number;
}

/** What the engine knows about a viewer's membership row right now. */
export interface PlayerHudViewerVerdict {
  /** false: no good read inside the grace; nothing below may be relied on and the viewer is locked */
  known: boolean;
  vip: boolean;
  lapsed: boolean;
}

interface ViewerState {
  /** the last good membership read (goodAt -Infinity: none) */
  goodAt: number;
  vip: boolean;
  lapsed: boolean;
  /** the one membership read in flight */
  reading: Promise<void> | null;
  failedAt: number;
  used: number;
  usedLoaded: boolean;
  /** a load of the stored count in flight (one at a time per viewer) */
  usedLoading: Promise<void> | null;
  usedRetryAt: number;
  /** being served until this time, and as what */
  servedUntil: number;
  servedAs: 'vip' | 'trial' | null;
  /** the last accepted hand metered for him */
  lastHand: string | null;
  /** table -> the hand (its number, or a Lightning hand's id) he was last granted trial access for */
  grants: Map<string, number | string>;
}

const UNKNOWN: PlayerHudViewerVerdict = Object.freeze({
  known: false,
  vip: false,
  lapsed: false,
});

export class PlayerHudEntitlement {
  private readonly viewers = new Map<string, ViewerState>();
  private readonly allowance: number;
  private readonly vipCacheMs: number;
  private readonly maxViewers: number;
  private readonly readTimeoutMs: number;
  private counters = { membershipReads: 0, membershipFailed: 0, graceServed: 0, trialSpent: 0 };

  constructor(private readonly deps: PlayerHudEntitlementDeps) {
    this.allowance = deps.trialAllowance ?? PLAYER_HUD_TRIAL_HANDS;
    this.vipCacheMs = deps.vipCacheMs ?? PLAYER_HUD_VIP_CACHE_MS;
    this.maxViewers = deps.maxViewers ?? PLAYER_HUD_ENTITLEMENT_MAX_VIEWERS;
    this.readTimeoutMs = deps.membershipReadTimeoutMs ?? PLAYER_HUD_MEMBERSHIP_READ_TIMEOUT_MS;
  }

  /** The viewer's state, least recently used first in the map. Creating one past the bound drops the oldest: O(1). */
  private state(userId: string): ViewerState {
    let s = this.viewers.get(userId);
    if (s) {
      this.viewers.delete(userId);
      this.viewers.set(userId, s);
      return s;
    }
    s = {
      goodAt: Number.NEGATIVE_INFINITY,
      vip: false,
      lapsed: false,
      reading: null,
      failedAt: Number.NEGATIVE_INFINITY,
      used: 0,
      usedLoaded: false,
      usedLoading: null,
      usedRetryAt: 0,
      servedUntil: 0,
      servedAs: null,
      lastHand: null,
      grants: new Map(),
    };
    this.viewers.set(userId, s);
    // the trial count is durable (the store adds what this process has not saved), so the oldest can simply go
    while (this.viewers.size > this.maxViewers)
      this.viewers.delete(this.viewers.keys().next().value as string);
    return s;
  }

  /** One membership read for this viewer, bounded by the timeout. Never rejects. */
  private readMembership(userId: string, s: ViewerState): Promise<void> {
    if (s.reading) return s.reading;
    const ac = new AbortController();
    let timer: ReturnType<typeof setTimeout> | null = null;
    const startedAt = this.deps.now();
    this.counters.membershipReads += 1;
    const run = (async () => {
      try {
        const row = await Promise.race([
          this.deps.readMembership(userId, ac.signal),
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => {
              ac.abort();
              reject(new Error('player hud membership read timed out'));
            }, this.readTimeoutMs);
            (timer as { unref?: () => void }).unref?.();
          }),
        ]);
        const now = this.deps.now();
        s.vip = playerHudMembershipActive(row, now);
        s.lapsed = playerHudMembershipLapsed(row, now);
        s.goodAt = now;
      } catch {
        s.failedAt = Math.max(startedAt, this.deps.now());
        this.counters.membershipFailed += 1;
      } finally {
        if (timer) clearTimeout(timer);
      }
    })().finally(() => {
      if (s.reading === run) s.reading = null;
    });
    s.reading = run;
    return run;
  }

  /** The membership verdict of a viewer (see the header). Never throws. */
  async viewer(userId: string): Promise<PlayerHudViewerVerdict> {
    const s = this.state(userId);
    let now = this.deps.now();
    if (now - s.goodAt >= this.vipCacheMs) {
      if (s.reading || now - s.failedAt >= PLAYER_HUD_MEMBERSHIP_RETRY_MS)
        await this.readMembership(userId, s);
      now = this.deps.now();
    }
    if (now - s.goodAt < this.vipCacheMs) return { known: true, vip: s.vip, lapsed: s.lapsed };
    if (now - s.goodAt < PLAYER_HUD_MEMBERSHIP_GRACE_MS) {
      this.counters.graceServed += 1;
      return { known: true, vip: s.vip, lapsed: s.lapsed };
    }
    return UNKNOWN;
  }

  /** Read the stored trial count once. Leaves usedLoaded false when it could not be read. Never throws. */
  private loadUsed(userId: string, s: ViewerState): Promise<void> {
    if (s.usedLoaded) return Promise.resolve();
    const store = this.deps.trialPersistence;
    if (!store) {
      s.usedLoaded = true;
      return Promise.resolve();
    }
    if (s.usedLoading) return s.usedLoading;
    if (this.deps.now() < s.usedRetryAt) return Promise.resolve();
    const run = (async () => {
      try {
        const stored = await store.read(userId);
        // the stored total already holds what this process saved, and the store adds what it has not saved yet
        if (typeof stored === 'number' && Number.isFinite(stored) && stored > s.used)
          s.used = stored;
        s.usedLoaded = true;
      } catch {
        s.usedRetryAt = this.deps.now() + PLAYER_HUD_TRIAL_READ_RETRY_MS;
      }
    })().finally(() => {
      if (s.usedLoading === run) s.usedLoading = null;
    });
    s.usedLoading = run;
    return run;
  }

  /**
   * The viewer's access right now. Spends nothing. Never throws. `at` names the table and its hand number when the
   * request is for a table: a viewer granted trial access for that hand keeps it to the end of that hand.
   */
  async access(
    userId: string,
    at?: { tableId: string; handNumber: number | string }
  ): Promise<PlayerHudAccessDecision> {
    // a revoked account is a viewer without access: the same answer, nothing read, served or spent
    if (await this.revoked(userId)) return { access: 'locked' };
    const verdict = await this.viewer(userId);
    // the membership could not be read and no good verdict is recent enough: locked, and nothing is spent
    if (!verdict.known) return { access: 'locked' };
    if (verdict.vip) return { access: 'vip' };
    if (verdict.lapsed) return { access: 'locked' };
    const s = this.state(userId);
    await this.loadUsed(userId, s);
    // the stored count could not be read: no trial is served on an unread count
    if (!s.usedLoaded) return { access: 'locked' };
    const decision = decidePlayerHudAccess({
      vipActive: false,
      trialHandsUsed: s.used,
      trialAllowance: this.allowance,
    });
    if (!at) return decision;
    if (decision.access === 'trial') {
      s.grants.delete(at.tableId);
      s.grants.set(at.tableId, at.handNumber);
      while (s.grants.size > PLAYER_HUD_TRIAL_GRANTS_REMEMBERED)
        s.grants.delete(s.grants.keys().next().value as string);
      return decision;
    }
    // the trial ran out when a hand ended elsewhere: this hand of this table was already granted, so it stands
    if (s.grants.get(at.tableId) === at.handNumber) return { access: 'trial', trialHandsLeft: 0 };
    return decision;
  }

  /** Is this viewer revoked by staff. Never throws; a list that throws counts as revoked. */
  private async revoked(userId: string): Promise<boolean> {
    const list = this.deps.revoked;
    if (!list) return false;
    let revoked = true;
    try {
      revoked = (await list.isRevoked(userId)) !== false;
    } catch {
      revoked = true;
    }
    if (revoked) {
      // from now on nothing he is dealt is metered as HUD use or spends a trial hand
      const s = this.viewers.get(userId);
      if (s) {
        s.servedAs = null;
        s.servedUntil = 0;
        s.grants.clear();
      }
    }
    return revoked;
  }

  /**
   * A packet with at least one seat (or, for the popup route, with groups) went to this viewer with this access:
   * from now and for PLAYER_HUD_SERVED_TTL_MS the HUD is being served to him. Synchronous; never throws.
   */
  noteServed(userId: string, access: 'vip' | 'trial'): void {
    try {
      const s = this.state(userId);
      s.servedAs = access;
      s.servedUntil = this.deps.now() + PLAYER_HUD_SERVED_TTL_MS;
    } catch {
      /* metering never reaches the read path */
    }
  }

  /**
   * AN ACCEPTED HAND (the recorder calls this once for every accepted hand, with the players dealt in). For each of
   * them the HUD is being served to: one hand of `player_hud` usage, and for a viewer on trial one trial hand.
   * Synchronous, in memory, never throws. Returns the trial hands spent.
   */
  onAcceptedHand(handId: string, dealtUserIds: readonly string[]): number {
    let spent = 0;
    try {
      if (typeof handId !== 'string' || !handId) return 0;
      const now = this.deps.now();
      for (const userId of new Set(dealtUserIds)) {
        const s = this.viewers.get(userId);
        if (!s || s.servedAs === null || now >= s.servedUntil || s.lastHand === handId) continue;
        s.lastHand = handId;
        try {
          this.deps.meterUsage?.(userId);
        } catch {
          /* a meter never reaches the recorder */
        }
        if (s.servedAs !== 'trial' || !s.usedLoaded || s.used >= this.allowance) continue;
        s.used += 1;
        spent += 1;
        this.counters.trialSpent += 1;
        try {
          this.deps.trialPersistence?.note(userId, s.used);
        } catch {
          /* a durable store never reaches the recorder */
        }
      }
    } catch {
      /* never into the recorder */
    }
    return spent;
  }

  /** Test and metric use. */
  trialHandsUsed(userId: string): number {
    return this.viewers.get(userId)?.used ?? 0;
  }
  stats(): Record<string, number> {
    return { ...this.counters, viewers: this.viewers.size };
  }
}
