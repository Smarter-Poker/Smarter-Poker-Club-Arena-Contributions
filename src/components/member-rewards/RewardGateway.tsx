import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useUserStore } from '../../stores/useUserStore';
import { useWalletStore } from '../../stores/useWalletStore';
import { masterBus } from '../../core/MasterBus';
import {
  readCatalog,
  rewardsRpc,
  titleCopy,
  type Action,
  type Catalog,
  type Lane,
  type RewardProgram,
} from './memberRewards';
import { MemberRewardCard } from './MemberRewardCard';
import './memberRewards.css';

export default function RewardGateway(props: {
  lane: Lane;
  children: ReactNode;
  wallet?: boolean;
  inline?: boolean;
  onClose?: () => void;
  initial?: RewardProgram;
}) {
  const member = useUserStore((state) => state.user?.id ?? null);
  return member ? (
    <SignedInRewardGateway key={member + props.lane} {...props} member={member} />
  ) : (
    props.children
  );
}

function SignedInRewardGateway({
  member,
  lane,
  children,
  wallet,
  inline,
  onClose,
  initial,
}: {
  member: string;
  lane: Lane;
  children: ReactNode;
  wallet?: boolean;
  inline?: boolean;
  onClose?: () => void;
  initial?: RewardProgram;
}) {
  const [program, setProgram] = useState<RewardProgram | null>(initial || null);
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(0);
  const version = useRef(0);
  const writeLock = useRef(false);
  const observedProgram = useRef<RewardProgram | null>(initial || null);

  const recordProgram = useCallback(
    (next: RewardProgram, maySettle: boolean) => {
      const previous = observedProgram.current;
      observedProgram.current = next;
      setProgram(next);
      if (
        !maySettle ||
        next.program !== 'daily_v1' ||
        !next.claimed ||
        next.receipt?.date !== next.date ||
        !next.receipt.diamonds
      )
        return;
      const previousDay = previous?.program === 'daily_v1' && previous.date === next.date;
      if (previousDay && previous.receipt?.diamonds === next.receipt.diamonds) return;
      // A sync may settle a pending mission on the first visit. Refresh the wallet
      // in that case too, but only announce a credit after observing a transition.
      if (previousDay)
        masterBus.emit('BALANCE_UPDATED', { source: 'daily_reward_claim', userId: member });
      void useWalletStore.getState().loadDiamonds(member, { force: true });
    },
    [member]
  );
  // This instance is keyed to one member; once it unmounts (sign-out or
  // account switch) a late claim response must not refresh anyone's wallet.
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    let active = true;
    const count = version.current + 1;
    version.current = count;
    setError('');
    setBusy(true);
    void (async () => {
      try {
        const initialProgram = reload === 0 ? initial : undefined;
        const syncMissions = lane === 'missions' && !wallet;
        const next =
          initialProgram ?? (await rewardsRpc(member, lane, syncMissions ? 'sync' : 'status'));
        const art = next.program === 'daily_v1' ? await readCatalog() : null;
        if (active && count === version.current) {
          setCatalog(art);
          recordProgram(next, !initialProgram && syncMissions);
        }
      } catch (e) {
        if (active && count === version.current)
          setError(e instanceof Error ? e.message : 'Unable To Read Rewards');
      } finally {
        if (active && count === version.current) setBusy(false);
      }
    })();
    return () => {
      active = false;
      version.current = count + 1;
    };
  }, [member, lane, reload, initial, wallet, recordProgram]);
  useEffect(() => {
    if (program?.program !== 'daily_v1') return;
    const expires = Date.parse(program.resetAt);
    const refresh = () => {
      if (!writeLock.current && (document.visibilityState === 'visible' || !document.hidden))
        setReload((x) => x + 1);
    };
    const timer =
      Number.isFinite(expires) && expires > Date.now()
        ? window.setTimeout(refresh, Math.min(2147483647, expires - Date.now() + 500))
        : undefined;
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener('online', refresh);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', refresh);
      window.removeEventListener('online', refresh);
    };
  }, [program]);
  async function act(
    action: Action,
    args: { p_item?: string; p_objective?: number; p_answer?: string }
  ) {
    if (!program || program.program !== 'daily_v1' || writeLock.current || busy) return;
    const count = version.current;
    writeLock.current = true;
    setBusy(true);
    setError('');
    try {
      const next = await rewardsRpc(member, lane, action, { ...args, p_day: program.date });
      if (mounted.current && count === version.current) {
        recordProgram(next, action === 'claim' || action === 'answer' || action === 'sync');
        if (action === 'equip') window.dispatchEvent(new Event('daily-reward-appearance'));
      }
    } catch (e) {
      if (count === version.current)
        setError(e instanceof Error ? e.message : 'Could Not Verify The Result');
    } finally {
      writeLock.current = false;
      if (count === version.current) setBusy(false);
    }
  }
  if (program?.program === 'legacy') return children;
  if (!program || !catalog)
    return (
      <section className="mr-panel" aria-live="polite">
        {error ? (
          <>
            <p>{titleCopy(error)}</p>
            <button onClick={() => setReload((x) => x + 1)}>Try Again</button>
          </>
        ) : (
          'Checking Your Rewards…'
        )}
        {onClose && <button onClick={onClose}>Close</button>}
      </section>
    );
  return (
    <MemberRewardCard
      key={program.date + program.lane}
      state={program}
      catalog={catalog}
      wallet={wallet}
      modal={!inline && Boolean(onClose)}
      onClose={onClose}
      error={titleCopy(error)}
      busy={busy}
      act={act}
      refresh={() => setReload((x) => x + 1)}
    />
  );
}
