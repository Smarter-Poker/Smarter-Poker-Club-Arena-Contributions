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
    async function read() {
      const id = ++seq;
      try {
        const state = await rewardsRpc(member!, 'arena');
        if (!active || id !== seq) return;
        const equipped = state.program === 'daily_v1' ? state.equipped || NONE : NONE,
          now = Date.now();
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
              void read();
            },
            Math.min(2147483647, Math.min(...ends) - now + 25)
          );
      } catch {
        if (active && id === seq) setSnapshot(null);
      }
    }
    const visible = () => {
      if (!document.hidden) void read();
    };
    void read();
    window.addEventListener('daily-reward-appearance', read);
    document.addEventListener('visibilitychange', visible);
    return () => {
      active = false;
      clearTimeout(timer);
      window.removeEventListener('daily-reward-appearance', read);
      document.removeEventListener('visibilitychange', visible);
    };
  }, [member]);
  return currentRewardAppearance(
    snapshot?.member === member && snapshot ? snapshot.equipped : NONE,
    Date.now()
  );
}
