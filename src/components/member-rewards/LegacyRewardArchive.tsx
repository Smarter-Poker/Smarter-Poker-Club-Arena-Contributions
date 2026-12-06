import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useUserStore } from '../../stores/useUserStore';
import { assetRoot, rewardsRpc, titleCopy } from './memberRewards';

export interface LegacyReceipt {
  date: string;
  slot: number;
  streak: number;
  claimedAt: string;
  tile: {
    kind?: string;
    label?: string;
    vip_only?: boolean;
    diamonds?: number;
    quantity?: number;
  } | null;
  granted: {
    kind?: string;
    diamonds?: number;
    quantity?: number;
    lucky?: number;
    entry_diamonds?: number;
    expires_at?: string;
  } | null;
  revealed: { kind?: string; diamonds?: number; quantity?: number; lucky?: number } | null;
}
export interface LegacyTicket {
  id: string;
  date: string;
  streak: number;
  entryDiamonds: number;
  redeemedAt: string | null;
}
const names = [
  'Four-Week-Jackpot',
  'Three-Week-Chest',
  'Two-Week-Chest',
  'Thirty-Day-Chest',
  'Weekly-Jackpot',
  'Prestige-Jackpot',
  'Prestige-Diamonds',
  'VIP-Bonus',
  'Bonus-Spin',
  'Time-Bank',
  'Mission-Boost',
  'Mystery-Vault',
  'Rabbit-Hunts',
  'Streak-Shield',
  'Throwables',
  'Diamonds',
];
const kinds: Record<string, string> = {
  diamonds: 'Diamonds',
  throwables: 'Throwables',
  rabbit_hunts: 'Rabbit-Hunts',
  time_bank: 'Time-Bank',
  mystery: 'Mystery-Vault',
  shield: 'Streak-Shield',
  boost: 'Mission-Boost',
  free_spin: 'Bonus-Spin',
};
const letters = (value: string) => value.toLowerCase().replace(/[^a-z]/g, '');
function artwork(row: LegacyReceipt) {
  const key = letters(row.tile?.label || '');
  return (
    names.find((name) => key.includes(letters(name))) ||
    (row.tile?.vip_only ? 'VIP-Bonus' : kinds[row.tile?.kind || row.granted?.kind || '']) ||
    'Diamonds'
  );
}
export function LegacyRewardArchive() {
  const member = useUserStore((s) => s.user?.id ?? null);
  const [open, setOpen] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const [rows, setRows] = useState<LegacyReceipt[]>([]),
    [tickets, setTickets] = useState<LegacyTicket[]>([]);
  const [cursor, setCursor] = useState<string | null>(null),
    [loaded, setLoaded] = useState(false);
  const [clubs, setClubs] = useState<{ id: string; name: string }[] | null>(null);
  const [ticketBusy, setTicketBusy] = useState(false),
    [ticketError, setTicketError] = useState(false);
  const live = useRef(0),
    pending = useRef(false);
  useEffect(() => {
    const id = live.current + 1;
    live.current = id;
    return () => {
      live.current = id + 1;
    };
  }, [member]);
  async function load(older = false) {
    if (!member || pending.current) return;
    const id = live.current;
    pending.current = true;
    setBusy(true);
    setError('');
    try {
      const response = await rewardsRpc(
        member,
        'arena',
        'legacy',
        older && cursor ? { p_day: cursor } : {}
      );
      if (id !== live.current) return;
      if (
        response.program !== 'daily_v1' ||
        !Array.isArray(response.legacyHistory) ||
        !Array.isArray(response.legacyTickets)
      )
        throw new Error('Historical Receipts Are Unavailable');
      const page = response.legacyHistory;
      setRows((prev) => (older ? [...prev, ...page] : page));
      setTickets(response.legacyTickets);
      const dates = [...new Set(page.map((r) => r.date))].sort();
      setCursor(dates.length >= 28 ? dates[0] : null);
      setLoaded(true);
    } catch {
      if (id === live.current) setError('Historical Receipts Could Not Be Read.');
    } finally {
      if (id === live.current) {
        pending.current = false;
        setBusy(false);
      }
    }
  }
  async function chooseClub() {
    if (!member || ticketBusy) return;
    const id = live.current;
    setTicketBusy(true);
    setTicketError(false);
    try {
      const { ClubsService } = await import('../../services/ClubsService');
      const memberships = await ClubsService.getUserMemberships();
      if (id === live.current)
        setClubs(
          memberships
            .filter((m) => m.club && m.club.id !== m.club.union_id)
            .map((m) => ({ id: m.club.id, name: m.club.name }))
        );
    } catch {
      if (id === live.current) setTicketError(true);
    } finally {
      if (id === live.current) setTicketBusy(false);
    }
  }
  return (
    <section className="mr-ledger">
      <button
        type="button"
        className="mr-link"
        aria-expanded={open}
        onClick={() => {
          setOpen(!open);
          if (!open && !loaded) void load();
        }}
      >
        {open ? 'Close Historical Receipts' : 'Open Historical Arena Rewards'}
      </button>
      {open && (
        <>
          <h3>Historical Arena Rewards</h3>
          {busy && <p role="status">Reading Receipts…</p>}
          {error && (
            <p role="alert">
              {error} <button onClick={() => void load(Boolean(cursor))}>Try Again</button>
            </p>
          )}
          {loaded && !rows.length && <p>No Historical Arena Receipts Recorded.</p>}
          {rows.map((r) => {
            const art = artwork(r),
              grant = r.granted,
              lucky = grant?.lucky || r.revealed?.lucky;
            return (
              <article key={r.date + '-' + r.slot}>
                <img className="mr-icon" src={assetRoot + 'legacy/' + art + '.webp'} alt="" />
                <strong>{titleCopy(r.tile?.label || art.replaceAll('-', ' '))}</strong>
                <p>
                  {r.date} · Day {r.streak} · Slot {r.slot}
                </p>
                {r.revealed && (
                  <p>
                    Mystery Reveal · {titleCopy((r.revealed.kind || 'Reward').replaceAll('_', ' '))}
                    {lucky ? ' · ' + lucky + '×' : ''}
                  </p>
                )}
                {grant && (
                  <p>
                    Originally Granted · {grant.diamonds ?? 0} Diamonds
                    {grant.quantity ? ' · ' + grant.quantity + ' Units' : ''}
                    {grant.entry_diamonds ? ' · ' + grant.entry_diamonds + ' Diamond Entry' : ''}
                  </p>
                )}
              </article>
            );
          })}
          {cursor && (
            <button onClick={() => void load(true)} disabled={busy}>
              Older Receipts
            </button>
          )}
          {tickets.length > 0 && (
            <>
              <h3>Historical Spin Tickets</h3>
              {tickets.map((t) => (
                <p key={t.id}>
                  {t.date} · {t.entryDiamonds} Diamond Entry · {t.redeemedAt ? 'Used' : 'Available'}
                </p>
              ))}
              {tickets.some((t) => !t.redeemedAt) && (
                <button disabled={ticketBusy} onClick={() => void chooseClub()}>
                  Choose Club For Bonus Spin
                </button>
              )}
              {ticketError && <p role="alert">Clubs Could Not Be Read. Try Again.</p>}
              {clubs?.length === 0 && <p>No Eligible Club Found.</p>}
              {clubs?.map((c) => (
                <Link
                  className="mr-link"
                  key={c.id}
                  to={'/clubs/' + c.id + '/wheel?spin=daily-bonus'}
                >
                  {c.name}
                </Link>
              ))}
            </>
          )}
        </>
      )}
    </section>
  );
}
