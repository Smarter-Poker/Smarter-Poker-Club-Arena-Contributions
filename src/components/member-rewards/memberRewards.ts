import type { LegacyReceipt, LegacyTicket } from './LegacyRewardArchive';
import { APP_BASE_URL } from '../../lib/appBase';
import { supabase } from '../../lib/supabase';

export type Lane = 'arena' | 'missions';
export type Action =
  | 'status'
  | 'shown'
  | 'claim'
  | 'answer'
  | 'equip'
  | 'save_note'
  | 'sync'
  | 'legacy';
export type Receipt = {
  date: string;
  day: number;
  items: string[];
  diamonds: number;
  fundingReason?: string | null;
};
export type Task = {
  index: number;
  title: string;
  prompt: string;
  options: string[];
  kind: 'choice' | 'note';
  completed: boolean;
  source?: string | null;
};
export type Pilot = {
  program: 'daily_v1';
  lane: Lane;
  date: string;
  resetAt: string;
  day: number;
  chapter: number;
  slot: number;
  eligible?: boolean;
  shownToday?: boolean;
  canShow?: boolean;
  claimed: boolean;
  receipt: Receipt | null;
  choices: string[];
  owned: string[];
  history: Receipt[];
  legacyHistory?: LegacyReceipt[];
  legacyTickets?: LegacyTicket[];
  recognition: string[];
  equipped?: { item: string; catalogSlot: string; equippedAt: string; expiresAt: string | null }[];
  entitlements?: {
    item: string;
    earnedOn: string;
    activateBy: string | null;
    expiresAt: string | null;
    equippedAt: string | null;
  }[];
  notes?: Record<string, string>;
  tasks?: Task[];
  funded?: boolean;
  diamonds?: number;
  remaining7?: number;
  remaining30?: number;
};
export type RewardProgram = Pilot | { program: 'legacy' };
export type Award = {
  id: string;
  label: string;
  art: string;
  desc: string;
  kind: string;
  group: string;
  firstDay: number;
};
export type Catalog = { index: Award[]; arena: { name: string; ids: string[]; access: string }[] };
export const assetRoot = APP_BASE_URL + 'rewards/daily-v2/';
let catalogPromise: Promise<Catalog> | undefined;
export function readCatalog(): Promise<Catalog> {
  if (!catalogPromise) {
    catalogPromise = fetch(assetRoot + 'catalog.json')
      .then(async (response) => {
        if (!response.ok) throw new Error('Reward Art Is Temporarily Unavailable');
        const catalog = (await response.json()) as Catalog;
        if (
          !Array.isArray(catalog.index) ||
          !Array.isArray(catalog.arena) ||
          catalog.arena.length !== 28
        ) {
          throw new Error('Reward Collection Could Not Be Loaded');
        }
        return catalog;
      })
      .catch((error) => {
        catalogPromise = undefined;
        throw error;
      });
  }
  return catalogPromise;
}
export async function rewardsRpc(
  member: string,
  lane: Lane,
  action: Action = 'status',
  args: {
    p_day?: string;
    p_item?: string;
    p_objective?: number;
    p_answer?: string;
  } = {}
): Promise<RewardProgram> {
  const {
    data: { session },
  } = await supabase.auth.getSession();
  if (!session || session.user.id !== member) throw new Error('Sign In Again To See Your Rewards');
  const query = supabase.rpc('sp_daily_rewards_v1', { p_lane: lane, p_action: action, ...args });
  const { data, error } = await query.setHeader('Authorization', 'Bearer ' + session.access_token);
  if (error || !data || data.ok === false) {
    const messages: Record<string, string> = {
      incorrect_answer: 'That Answer Did Not Complete The Objective. Try Again.',
      observation_too_short: 'Write An Observation Of At Least Two Words And 12 Characters.',
      choice_changed: 'Your Available Reward Changed. Refresh To See The Current Offer.',
      item_unavailable: 'This Item Is No Longer Available To Equip.',
      study_item_required: 'An Owned Study Item Is Required To Save This Note.',
      stale_day: 'The Reward Date Changed. Refresh Before Trying Again.',
    };
    throw new Error(
      messages[String(data?.error)] ||
        (data?.error
          ? String(data.error).replace(/_/g, ' ')
          : 'Daily Rewards Are Temporarily Unavailable')
    );
  }
  if (
    data.program !== 'legacy' &&
    (data.program !== 'daily_v1' ||
      data.lane !== lane ||
      !Number.isInteger(data.day) ||
      data.day < 1 ||
      !Array.isArray(data.choices))
  ) {
    throw new Error('Reward Status Could Not Be Verified');
  }
  return data;
}
export function titleCopy(text: string) {
  return text
    .replace(/_/g, ' ')
    .replace(/[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)*/gu, (word) =>
      word.replace(/^\p{Ll}/u, (c) => c.toUpperCase())
    );
}
