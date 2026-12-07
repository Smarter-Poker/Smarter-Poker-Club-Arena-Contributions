/**
 * =========================================================================
 *  A SLOW CONNECTION GETS ITS LAG BACK AS TIME (2026-12-06)
 * =========================================================================
 *
 * Coachtim68, Satellite Into Sunday Funday Mini Main Event, 2026-12-06: his
 * phone drew the table 3 to 7 seconds behind the engine all afternoon. The
 * turn clock started on the server the instant the action reached him, so
 * he saw the action seconds late and his tap reached us seconds late. With
 * pocket kings on the flop his button press arrived 7.5 seconds after the
 * server had already checked for him. A player on a slow phone was getting
 * eight seconds to decide where everybody else got fifteen.
 *
 * This ledger is the measurement. It only ever holds timings the SERVER
 * observed: the engine socket sends PING { ts } with its own clock, and the
 * round trip is the server's own arrival time minus the server's own send
 * time, counted only for the exact ts it is still waiting on. A client
 * cannot claim to be slow; it can only answer late, and answering late is
 * the thing being measured.
 *
 * What the engine does with it: the seat's ordinary action clock is extended
 * by the measured ONE-WAY delay (so the player sees the full clock), and the
 * enforcement grace by TWICE that delay (a phone that learns its clock from
 * one-way samples draws its ring up to one lag late, and the tap then travels
 * back one lag), so the tap they made in time is still accepted on arrival.
 * The delay is capped at MAX_LAG_COMPENSATION_MS.
 *
 * HORSES ARE PLAYERS (CLAUDE.md 10.5): nothing here reads seat identity. A
 * horse has no engine socket, so it has no samples and its lag is 0 - the
 * same answer a human on a perfect connection gets.
 *
 * Pure apart from the clock it is handed, so every rule is pinned by unit
 * tests without timers.
 */

/** The most a single seat's clock (and, separately, its grace) is extended. */
export const MAX_LAG_COMPENSATION_MS = 5_000;
/** A sample older than this no longer describes the connection. */
export const LAG_SAMPLE_TTL_MS = 120_000;
/** How many recent samples the estimate reads (median). */
export const LAG_SAMPLES_KEPT = 3;
/** A round trip shorter than this is ordinary network, not lag worth time. */
export const LAG_NOISE_FLOOR_MS = 300;
/** A round trip longer than this is a dead socket, not a measurement. */
export const LAG_SAMPLE_CEILING_MS = 60_000;

interface Sample {
  rttMs: number;
  atMs: number;
}

export class SeatLatencyLedger {
  private readonly samples = new Map<string, Sample[]>();

  /** Record one server-observed round trip for a player. Ignores nonsense. */
  record(userId: string, rttMs: number, nowMs: number = Date.now()): void {
    if (!userId || !Number.isFinite(rttMs) || rttMs < 0 || rttMs > LAG_SAMPLE_CEILING_MS) return;
    const list = this.samples.get(userId) ?? [];
    list.push({ rttMs, atMs: nowMs });
    while (list.length > LAG_SAMPLES_KEPT) list.shift();
    this.samples.set(userId, list);
  }

  /**
   * The measured one-way delay for this player right now, in whole ms, in
   * [0, MAX_LAG_COMPENSATION_MS]. 0 when nothing recent was measured.
   */
  oneWayLagMs(userId: string, nowMs: number = Date.now()): number {
    const list = (this.samples.get(userId) ?? []).filter(
      (s) => nowMs - s.atMs <= LAG_SAMPLE_TTL_MS
    );
    if (list.length === 0) return 0;
    const sorted = list.map((s) => s.rttMs).sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    const median = sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
    if (median < LAG_NOISE_FLOOR_MS) return 0;
    return Math.round(Math.min(MAX_LAG_COMPENSATION_MS, median / 2));
  }

  forget(userId: string): void {
    this.samples.delete(userId);
  }
}
