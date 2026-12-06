import { useEffect, useState } from 'react';
import { assetRoot, rewardsRpc, type Pilot } from './memberRewards';

type Equipment = NonNullable<Pilot['equipped']>;
const NONE: Equipment = [];
const renderIds: Record<string, string> = {
  'arena-cobalt': 'classic_blue',
  'arena-midnight': 'carbon',
  'cosmetic-midnightdeck': 'carbon',
  'arena-ice': 'diamond-foil',
  'arena-blue': 'holographic',
  'cosmetic-bluesteeldeck': 'holographic',
  'arena-steel': 'arctic_white',
  'arena-carbon': 'carbon_ion',
  'arena-sapphire': 'blue-crystal',
  'arena-royal': 'ocean-pearl',
};
const cardArt: Record<string, string> = {
  'arena-cobalt': 'cobaltdeck',
  'arena-midnight': 'midnightdeck',
  'cosmetic-midnightdeck': 'midnightdeck',
  'arena-ice': 'icedeck',
  'arena-blue': 'bluesteeldeck',
  'cosmetic-bluesteeldeck': 'bluesteeldeck',
};
const buttonArt: Record<string, string> = {
  'arena-royal': 'royalbutton',
  'arena-sapphire': 'sapphirebutton',
};
export function currentRewardAppearance(equipped: Equipment, time: number) {
  const out: Record<string, string> = {};
  const permanentSlots = new Set<string>();
  for (const row of equipped) {
    if (row.expiresAt && !(Date.parse(row.expiresAt) > time)) continue;
    const permanent = row.item.startsWith('cosmetic-');
    if (permanentSlots.has(row.catalogSlot) && !permanent) continue;
    if (permanent && renderIds[row.item]) permanentSlots.add(row.catalogSlot);
    if (renderIds[row.item]) out[row.catalogSlot] = renderIds[row.item];
    if (row.catalogSlot === 'deck' && cardArt[row.item])
      out.deckImage = 'url("' + assetRoot + cardArt[row.item] + '.webp")';
    if (row.catalogSlot === 'dealer' && buttonArt[row.item])
      out.dealerImage = 'url("' + assetRoot + buttonArt[row.item] + '.webp")';
    if (row.catalogSlot === 'layout') out.layout = row.item;
  }
  return out;
}
const APPEARANCE_FRESH_MS = 60_000;
const appearanceCache = new Map<string, { equipped: Equipment; fetchedAt: number }>();
const appearanceInFlight = new Map<string, Promise<Equipment>>();

async function fetchMemberEquipped(member: string, force = false): Promise<Equipment> {
  const now = Date.now();
  if (!force) {
    const cached = appearanceCache.get(member);
    if (cached && now - cached.fetchedAt < APPEARANCE_FRESH_MS) {
      return cached.equipped;
    }
    const existing = appearanceInFlight.get(member);
    if (existing) return existing;
  }
  const pending = rewardsRpc(member, 'arena')
    .then((state) => {
      const equipped = state.program === 'daily_v1' ? state.equipped || NONE : NONE;
      appearanceCache.set(member, { equipped, fetchedAt: Date.now() });
      return equipped;
    })
    .finally(() => {
      if (appearanceInFlight.get(member) === pending) {
        appearanceInFlight.delete(member);
      }
    });
  appearanceInFlight.set(member, pending);
  return pending;
}

export function __resetRewardAppearanceCacheForTests(): void {
  appearanceCache.clear();
  appearanceInFlight.clear();
}

export function useRewardAppearance(member: string | null) {
  const [snapshot, setSnapshot] = useState<{
    member: string;
    equipped: Equipment;
    at: number;
  } | null>(null);
  useEffect(() => {
    if (!member) return;
    let active = true,
      seq = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function read(force = false) {
      const id = ++seq;
      try {
        const equipped = await fetchMemberEquipped(member!, force);
        if (!active || id !== seq) return;
        const now = Date.now();
        setSnapshot({ member: member!, equipped, at: now });
        clearTimeout(timer);
        const ends = equipped
          .flatMap((item) => (item.expiresAt ? [Date.parse(item.expiresAt)] : []))
          .filter((t) => t > now);
        if (ends.length)
          timer = setTimeout(
            () => {
              if (active)
                setSnapshot((prev) =>
                  prev?.member === member ? { ...prev, at: Date.now() } : prev
                );
              void read(true);
            },
            Math.min(2147483647, Math.min(...ends) - now + 25)
          );
      } catch {
        if (active && id === seq) setSnapshot(null);
      }
    }
    const onAppearanceChanged = () => {
      appearanceCache.delete(member);
      void read(true);
    };
    const visible = () => {
      if (!document.hidden) void read(false);
    };
    void read(false);
    window.addEventListener('daily-reward-appearance', onAppearanceChanged);
    document.addEventListener('visibilitychange', visible);
    return () => {
      active = false;
      clearTimeout(timer);
      window.removeEventListener('daily-reward-appearance', onAppearanceChanged);
      document.removeEventListener('visibilitychange', visible);
    };
  }, [member]);
  return currentRewardAppearance(
    snapshot?.member === member && snapshot ? snapshot.equipped : NONE,
    Date.now()
  );
}
