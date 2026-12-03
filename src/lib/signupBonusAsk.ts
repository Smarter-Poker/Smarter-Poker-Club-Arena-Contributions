/**
 * Ask the signup bonus door once when a recent player opens Club Arena.
 *
 * Dan, 2026-12-02: every phone-verified signup gets 25 free chips. A phone
 * verified during a platform freeze, or a payment that was refused, is never
 * asked again by the database on its own; fn_bankroll_challenge_my_status asks
 * the door for the signed-in player when it has not paid them yet. One RPC per
 * app load, and only for accounts created on or after the KingFish law
 * (2026-12-03 00:55 UTC). Nothing is scheduled.
 */
import { supabase } from './supabase';

const LAW_FROM = Date.parse('2026-12-03T00:55:00Z');
let asked = false;

export async function askSignupBonusOnce(): Promise<void> {
  if (asked) return;
  const { data, error } = await supabase.auth.getSession();
  if (error) {
    console.warn('[signupBonusAsk] session read failed', error.message);
    return;
  }
  const created = Date.parse(data.session?.user?.created_at ?? '');
  if (!Number.isFinite(created) || created < LAW_FROM) return;
  asked = true;
  const { error: askError } = await supabase.rpc('fn_bankroll_challenge_my_status');
  if (askError) {
    asked = false;
    console.warn('[signupBonusAsk] signup bonus ask failed', askError.message);
  }
}
