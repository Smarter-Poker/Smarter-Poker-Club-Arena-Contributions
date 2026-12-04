/**
 * PUBLIC-COUNT REVIEW: THE ENGINE'S READER (2026-12-03, lane INTEGRITY-WIRE).
 *
 * Binds PublicCountReview.ts to the three things that already exist in the engine process, read only:
 *   recording   PlayerHudRollout.playerHudRecording(): the Smarter HUD's rollout switch (`playerHud.rollout`).
 *               Not recording, no profile exists and the review does nothing. This is a read of the published
 *               setting: it arms nothing.
 *   lifetime    OpponentHudStore.profile(account, family): the lifetime public profile, when it is warm in memory.
 *   versus      PlayerHudFormatStore's exported versusStats(viewer, opponent, family): the head-to-head record, when
 *               it is loaded in memory.
 *
 * Nothing here reads the database, loads a profile, warms a cache, writes, or starts a timer. A profile or a record
 * that is not in memory reads as null, which the review reports as NOT JUDGED, never as clear. The stores are named
 * only inside the functions below, so importing this file runs none of them.
 */
import { opponentHudStore } from '../services/OpponentHudStore.js';
import { playerHudRecording } from '../services/playerHud/PlayerHudRollout.js';
import { versusStats } from '../services/playerHud/PlayerHudFormatStore.js';
import { PublicCountReview, type PublicCountReader } from './PublicCountReview.js';

export const enginePublicCountReader: PublicCountReader = {
  recording: () => playerHudRecording() === true,
  lifetime: (accountId, family) => {
    const profile = opponentHudStore().profile(accountId, family);
    return profile ? { life: profile.life, xc: profile.xc ?? null } : null;
  },
  versus: (viewerId, opponentId, family) => versusStats(viewerId, opponentId, family),
};

let shared: PublicCountReview | null = null;

/** The engine process's one review (lazy: built the first time the feed's background scan asks). */
export function enginePublicCountReview(): PublicCountReview {
  if (!shared) shared = new PublicCountReview(enginePublicCountReader);
  return shared;
}
