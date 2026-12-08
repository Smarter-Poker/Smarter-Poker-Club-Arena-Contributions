/**
 * THE SMARTER HUD: the contract between the engine and the table client (2026-12-03).
 *
 * Owner order December 3, 2026: a built-in heads-up display for VIP card holders in cash games, tournaments,
 * spins, sit and gos and satellites. This reverses the October 28, 2026 removal of the opponent HUD for one
 * kind of viewer only: an entitled viewer (active VIP, or a first-session trial) seated at the table.
 *
 * Rules every producer and consumer of this packet keeps:
 * 1. Public information only. Nothing here is derived from a hole card that was not shown at a showdown.
 * 2. One formula for every seat. No field in this contract says, or lets a reader work out from a flag, whether
 *    a seat is a person or a Horse. There is no such input to the builder.
 * 3. No advice. Rates of what a player has done; never a recommended action.
 * 4. Between hands only. A packet never includes the hand in progress.
 * 5. A viewer with no entitlement receives `access: 'locked'` and an EMPTY `seats` map.
 * 6. SAMPLE BANDS (wave 3, 2026-12-06). No OPPONENT count a client receives says how much a player has played beyond a
 *    band: on /hud/table and /hud/player every `hands` is at most PLAYER_HUD_HANDS_SHOWN_CAP and every stat `n` at
 *    most PLAYER_HUD_SAMPLE_SHOWN_CAP, for every seat, by one formula (PlayerHudSampleBands.ts, applied to each packet
 *    just before it is sent). Measured in production on 2026-12-06: the median lifetime hand count of the
 *    house-operated accounts was 7,902 and of people 66, so an exact count would tell a sharp player which seats are
 *    which. Rates, tones and the confidence meter are still made from the FULL sample; only the printed counts stop
 *    at the band (the client prints "500+" / "200+"). /hud/me, the caller's OWN profile, is sent with its true counts:
 *    a player's own numbers cannot tell him anything about another seat.
 *
 * The client mirror of this file is src/services/playerHud/playerHudTypes.ts; keep the two identical in shape.
 */
export const PLAYER_HUD_PACKET_VERSION = 1 as const;
/** engine option switch; default OFF until the owner has verified the build */
export const PLAYER_HUD_OPTION = 'playerVipHud' as const;
/** rule 6: the most recorded shared hands an opponent packet displays (the client prints a value at the cap as "500+") */
export const PLAYER_HUD_HANDS_SHOWN_CAP = 500;
/** rule 6: the most opportunities any statistic's `n` says (the client prints a value at the cap as "200+") */
export const PLAYER_HUD_SAMPLE_SHOWN_CAP = 200;

export type PlayerHudFormat = 'cash' | 'tournament' | 'sng' | 'spin' | 'satellite';
export type PlayerHudAccess = 'vip' | 'trial' | 'locked';
/** where the rate sits against the population of the same game family and format */
export type PlayerHudTone = 'low' | 'mid' | 'high';

export interface PlayerHudStat {
  /** stable id, e.g. 'vpip', 'pfr', 'threeBet', 'af', 'wtsd', 'cbetFlop', 'foldToCbetFlop', 'shove' */
  id: string;
  /** short label the plate prints, e.g. 'VPIP' */
  label: string;
  /** shrunk rate in percent, one decimal; null when there is neither evidence nor a population prior */
  pct: number | null;
  /** opportunities behind it (rounded) */
  n: number;
  tone: PlayerHudTone | null;
  /** last seven days against lifetime, only when they differ by a meaningful margin */
  trend: 'up' | 'down' | null;
  /**
   * the population middle in percent, one decimal: the prior the rate was shrunk toward and the tone was judged
   * against; null or absent when the population has no figure for this statistic
   */
  mid?: number | null;
}

export interface PlayerHudSeat {
  /** Recorded hands dealt to both the authenticated viewer and this opponent in the family/format group. */
  hands: number;
  /** 0 none, 1 thin, 2 fair, 3 solid: drives the sample meter */
  confidence: 0 | 1 | 2 | 3;
  /** the stats on the seat plate, in display order (four on a wide table, the first two on a phone) */
  plate: PlayerHudStat[];
}

export interface PlayerHudTablePacket {
  /** Authenticated viewer binding for allowed opponent responses. Own and locked responses omit this marker. */
  opponentSampleScope?: 'shared_dealt_hands';
  viewerId?: string;
  v: typeof PLAYER_HUD_PACKET_VERSION;
  tableId: string;
  family: string;
  format: PlayerHudFormat;
  access: PlayerHudAccess;
  /** trial hands left for a viewer on the free first-session taste; absent otherwise */
  trialHandsLeft?: number;
  /** keyed by user id; never contains the viewer; empty when access is 'locked' */
  seats: Record<string, PlayerHudSeat>;
}

export interface PlayerHudGroup {
  /** 'preflop' | 'postflop' | 'showdown' | 'position' | 'versusYou' | 'shortStack' */
  id: string;
  label: string;
  stats: PlayerHudStat[];
}

/**
 * A compact rate (wave 3: by position and today). `pct` is the raw rate in percent, one decimal, from the full
 * sample, and null below the builder's minimum sample; `n` is the opportunities behind it, capped at
 * PLAYER_HUD_SAMPLE_SHOWN_CAP (200, the shared sample band) on /hud/table and /hud/player, where every opponent count
 * is banded (PlayerHudSampleBands.ts), so the client prints "200+" there; /hud/me sends the viewer's true count.
 */
export interface PlayerHudRate {
  pct: number | null;
  n: number;
}

/**
 * By position (wave 3): one row per position group, in the order Early, Middle, Cutoff, Button, Small Blind, Big
 * Blind, counted from public actions only by the same formula for every seat. The client names the groups.
 */
export type PlayerHudPositionId = 'EP' | 'MP' | 'CO' | 'BTN' | 'SB' | 'BB';
export interface PlayerHudPositionRow {
  id: PlayerHudPositionId;
  vpip: PlayerHudRate;
  pfr: PlayerHudRate;
  threeBet: PlayerHudRate;
}

/**
 * Headline statistics since 00:00 America/Chicago. An opponent sheet uses only this viewer’s recorded shared deals.
 * `hands` is capped at PLAYER_HUD_HANDS_SHOWN_CAP (500, the shared sample band) on the opponent routes; /hud/me
 * sends the viewer's true count.
 */
export interface PlayerHudToday {
  /** the Chicago calendar day, 'YYYY-MM-DD' */
  day: string;
  hands: number;
  vpip: PlayerHudRate;
  pfr: PlayerHudRate;
  threeBet: PlayerHudRate;
  wtsd: PlayerHudRate;
}

/** the popup: one opponent in depth */
export interface PlayerHudPlayerPacket {
  /** Authenticated viewer binding for allowed opponent responses. Own and locked responses omit this marker. */
  opponentSampleScope?: 'shared_dealt_hands';
  viewerId?: string;
  v: typeof PLAYER_HUD_PACKET_VERSION;
  userId: string;
  family: string;
  format: PlayerHudFormat;
  access: PlayerHudAccess;
  hands: number;
  confidence: 0 | 1 | 2 | 3;
  groups: PlayerHudGroup[];
  /** by position (wave 3); absent while the position profile is not loaded or holds no hand with a position */
  byPosition?: PlayerHudPositionRow[];
  /** today (wave 3); absent while the today profile is not loaded */
  today?: PlayerHudToday;
}
