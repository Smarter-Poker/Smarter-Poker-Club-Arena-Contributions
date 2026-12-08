/**
 * THE SMARTER HUD: the contract between the engine and the table client (2026-12-03).
 *
 * Owner order December 3, 2026: a built-in heads-up display for VIP card holders in cash games, tournaments,
 * spins, sit and gos and satellites. This reverses the October 28, 2026 removal of the opponent HUD for one
 * audience only: an entitled viewer (active VIP, or a first-session trial) seated at the table.
 *
 * Rules every producer and consumer of this packet keeps:
 * 1. Public information only. Nothing here is derived from a hole card that was not shown at a showdown.
 * 2. One formula for every seat. No field in this contract says, or lets a reader work out from a flag, whether
 *    a seat is a person or a Horse. There is no such input to the builder.
 * 3. No advice. Rates of what a player has done; never a recommended action.
 * 4. Between hands only. A packet never includes the hand in progress.
 * 5. A viewer with no entitlement receives `access: 'locked'` and an EMPTY `seats` map.
 *
 * The engine source of this file is server/src/services/playerHud/PlayerHudContract.ts; keep the two identical in shape.
 */
export const PLAYER_HUD_PACKET_VERSION = 1 as const;
/** engine option switch; default OFF until the owner has verified the build */
export const PLAYER_HUD_OPTION = 'playerVipHud' as const;
/**
 * Sample bands (server contract rule 6): the engine never sends a shared opponent hand count above this, for any seat;
 * a value at the cap prints as "500+".
 */
export const PLAYER_HUD_HANDS_SHOWN_CAP = 500;
/** Sample bands: the engine never sends a statistic's sample (n) above this; a value at the cap prints as "200+". */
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
  /** Completed hands in this game sample in which the viewer and opponent were both dealt in. */
  hands: number;
  /** 0 none, 1 thin, 2 fair, 3 solid: drives the sample meter */
  confidence: 0 | 1 | 2 | 3;
  /** the stats on the seat plate, in display order (four on a wide table, the first two on a phone) */
  plate: PlayerHudStat[];
}

export interface PlayerHudOpponentScope {
  /** The engine sets these together after binding the sample to its authenticated viewer. */
  opponentSampleScope?: 'shared_dealt_hands';
  viewerId?: string;
}

export interface PlayerHudTablePacket extends PlayerHudOpponentScope {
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

/** the popup: one opponent in depth */
/** A compact rate (wave 3: by position and today): the raw rate from the full sample, n capped at 200. */
export interface PlayerHudRate {
  pct: number | null;
  n: number;
}

/** By position (wave 3): Early, Middle, Cutoff, Button, Small Blind, Big Blind, in that order. */
export type PlayerHudPositionId = 'EP' | 'MP' | 'CO' | 'BTN' | 'SB' | 'BB';
export interface PlayerHudPositionRow {
  id: PlayerHudPositionId;
  vpip: PlayerHudRate;
  pfr: PlayerHudRate;
  threeBet: PlayerHudRate;
}

/** Today (wave 3): the headline numbers since 00:00 America/Chicago; hands capped at 500. */
export interface PlayerHudToday {
  day: string;
  hands: number;
  vpip: PlayerHudRate;
  pfr: PlayerHudRate;
  threeBet: PlayerHudRate;
  wtsd: PlayerHudRate;
}

export interface PlayerHudPlayerPacket extends PlayerHudOpponentScope {
  v: typeof PLAYER_HUD_PACKET_VERSION;
  userId: string;
  family: string;
  format: PlayerHudFormat;
  access: PlayerHudAccess;
  hands: number;
  confidence: 0 | 1 | 2 | 3;
  groups: PlayerHudGroup[];
  /** by position (wave 3); absent while the engine has not loaded it */
  byPosition?: PlayerHudPositionRow[];
  /** today (wave 3); absent while the engine has not loaded it */
  today?: PlayerHudToday;
}
