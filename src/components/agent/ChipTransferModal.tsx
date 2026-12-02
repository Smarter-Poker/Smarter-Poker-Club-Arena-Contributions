import { formatWalletChips } from '../../utils/format';
/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  CHIP TRANSFER MODAL - Cashier-Based Chip Distribution
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Dan, 2026-08-25, binding: "Any chips sent or claimed back transact from the
 * Agent Wallet." And 2026-08-31: "CHIPS MUST FLOW FROM THE MAIN BANK TO THE
 * AGENT WALLET TO SEND OUT TO AGENTS AND PLAYERS."
 *
 * THIS MODAL WAS A FOURTH MONEY PATH, AND IT MOVED THE WRONG ACCOUNTS.
 * Until phase 3 it called ChipFlowService.clubToAgent / clubToPlayer /
 * agentToPlayer, all three of which are peer-to-peer moves between two users'
 * PLAYER wallets on atomic_chip_transfer:
 *
 *   - clubToAgent debited the OWNER'S PERSONAL wallet, never clubs.chip_treasury,
 *     despite its name. The club bank was untouched by the "club bank" send;
 *   - agentToPlayer debited the agent's own PLAYER wallet rather than
 *     agents.agent_wallet_balance, which its own doc comment admitted;
 *   - the balance it validated against, and displayed, was the viewer's GLOBAL
 *     player wallet, which is not the account any of these sends debited;
 *   - no idempotency key, so a response lost on the way back was
 *     indistinguishable from a send that never happened and the obvious retry
 *     sent a second time;
 *   - no downline check, so the only scoping was a recipient list that offered
 *     an agent the entire club;
 *   - no result check, so a refusal from the RPC still printed "Transferred".
 *
 * CashierPage.tsx:1430-1455 documented this exact bug when the Cashier was
 * fixed on 2026-08-27. The Cashier was fixed and this modal was left behind.
 *
 * It is now the same two calls every other surface makes. The four bank roles
 * spend the CLUB BANK (fn_club_bank_send, self-send permitted - that is how an
 * owner funds their own float); the three agent roles spend their AGENT WALLET
 * (fn_agent_wallet_send, downline enforced server-side). Both carry a uuid
 * op_id, write one chip_transactions row, and open a ten minute clawback window.
 *
 * Owner direction 2026-10-15: every sender chooses the recipient wallet.
 * Both bank and agent sends honor that choice, restricted to wallets the
 * recipient actually holds. Retry identity includes the selected wallet.
 */

import { useState, useEffect, useMemo, useRef } from 'react';
import { useIsMounted } from '../../hooks/useIsMounted';
import { supabase } from '../../lib/supabase';
import { useAuthUser } from '../../hooks/useAuthUser';
import { holdUnsavedWork } from '../../lib/navigationGuard';
import { useToast } from '../common/Toast';
import { CLUB_BANK_ROLES } from '../wallet/walletRows';
import {
  clubBankDestinationFor,
  clubBankRecipientWallets,
  type ClubBankRecipientWallet,
} from '../wallet/cashierModes';
import { normaliseRole } from '../../types/clubRoles';
import {
  assertChipAmount,
  runAgentWalletOperation,
  confirmedAgentWalletReceipt,
} from '../../services/AgentWalletIntent';
import { resolveClubUUID } from '../../utils/clubIdResolver';
import { resolveClubLookupFilter } from '../../utils/strictClubIdResolver';
import { SEND_DESTINATION_LABELS } from '../../utils/cashierSendWallets';
import {
  useRecipientWalletBalances,
  walletOptionLabel,
} from '../../hooks/useRecipientWalletBalances';
import './ChipTransferModal.css';
import { reportError } from '../../utils/errorReporter';
import { chipCents } from '../../utils/cashierAmount';

interface Recipient {
  id: string;
  username: string;
  avatar_url: string;
  role: string;
  balance: number;
}

interface ChipTransferModalProps {
  isOpen: boolean;
  onClose: () => void;
  clubId: string;
  recipientId?: string;
  onTransferComplete?: () => void;
}

export default function ChipTransferModal({
  isOpen,
  onClose,
  clubId,
  recipientId,
  onTransferComplete,
}: ChipTransferModalProps) {
  const isMounted = useIsMounted();
  const { user } = useAuthUser();
  const toast = useToast();

  const [recipients, setRecipients] = useState<Recipient[]>([]);
  const [selectedRecipient, setSelectedRecipient] = useState<string>(recipientId || '');
  const [amount, setAmount] = useState<string>('');
  const [note, setNote] = useState<string>('');
  const [isLoading, setIsLoading] = useState(false);
  // Ref, not isLoading: a same-frame double tap must not run two transfers.
  const transferInFlightRef = useRef(false);
  const [isLoadingRecipients, setIsLoadingRecipients] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  /* null means UNKNOWN, not zero. senderBalance gates the send below, and a
     failed read that collapses to 0 blocks a send the server would allow. */
  const [senderBalance, setSenderBalance] = useState<number | null>(null);
  /* null means UNKNOWN. The sender's role decides which RPC runs and which
     account is debited (club bank or agent wallet), so it is never guessed:
     a failed read used to default to 'member', which routed an owner through
     fn_agent_wallet_send. Confirm stays disabled until the role is read. */
  const [senderRole, setSenderRole] = useState<string | null>(null);
  const [senderRoleFailed, setSenderRoleFailed] = useState(false);
  const [clubName, setClubName] = useState<string>('');
  const [mounted, setMounted] = useState(false);
  /* The recipient handed in by the caller is read directly, so the send never
     waits on (or guesses past) the full recipient list. 'missing' means the
     row was read and there is no such member of this club. */
  const [pinnedRecipient, setPinnedRecipient] = useState<Recipient | 'missing' | null>(null);
  /* The balance of the wallet the chips will actually LAND in, for the
     preview: chip_balance for a player, agents.agent_wallet_balance for an
     agent-capable recipient. null while unknown. */
  const [destinationBalance, setDestinationBalance] = useState<number | null>(null);
  /* The wallet the sender picked, for a Club Bank send to someone who holds
     two. null means "the recipient's first wallet" (the agent float). */
  const [chosenWallet, setChosenWallet] = useState<ClubBankRecipientWallet | null>(null);
  /* Latest sender read. A slower read for an earlier club or account must
     not paint its role or balance over the current one. */
  const senderReadRef = useRef(0);
  const modalRef = useRef<HTMLDivElement | null>(null);
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);
  const successCloseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  /* The four bank roles spend the club treasury; everyone else spends their own
     agent wallet. walletRows is the one place this rule lives, and
     fn_can_use_club_bank enforces the same four roles server-side. */
  const senderKnown = senderRole !== null;
  const viaClubBank = senderKnown && CLUB_BANK_ROLES.includes(normaliseRole(senderRole));
  const sourceLabel = !senderKnown ? 'Wallet' : viaClubBank ? 'Club Bank' : 'Agent Wallet';

  useEffect(() => (isOpen ? holdUnsavedWork() : undefined), [isOpen]);

  useEffect(() => {
    if (isOpen) {
      // BUG FIX (mount-timer): track timer so it cancels on unmount and prevents stale setState.
      const _mountTimer = setTimeout(() => setMounted(true), 50);
      return () => clearTimeout(_mountTimer);
    } else {
      setMounted(false);
    }
  }, [isOpen]);

  /* A cashier is a real modal, not only a panel drawn over the page. Keep the
     keyboard inside it, stop the roster from scrolling behind it, and return
     focus to the exact control that opened it when the cashier closes. */
  useEffect(() => {
    if (!isOpen) return;
    const previousFocus =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const focusTimer = window.setTimeout(() => closeButtonRef.current?.focus(), 0);

    return () => {
      window.clearTimeout(focusTimer);
      document.body.style.overflow = previousOverflow;
      previousFocus?.focus();
      if (successCloseTimerRef.current) {
        clearTimeout(successCloseTimerRef.current);
        successCloseTimerRef.current = null;
      }
    };
  }, [isOpen]);

  // Load sender's wallet balance and role
  useEffect(() => {
    if (!isOpen || !user?.id) return;
    loadSenderInfo();
  }, [isOpen, user?.id, clubId]);

  // Load recipients when modal opens. The Agent Team console reuses ONE
  // modal instance for every agent it funds, so everything learned about the
  // previous recipient is forgotten here: a stale 'missing' verdict or a
  // stale pinned role would otherwise decide the next send.
  useEffect(() => {
    if (!isOpen || !user?.id) return;
    setPinnedRecipient(null);
    setDestinationBalance(null);
    setError(null);
    setSelectedRecipient(recipientId || '');
    loadRecipients();
  }, [isOpen, user?.id, clubId, recipientId]);

  const loadSenderInfo = async () => {
    if (!user?.id) return;
    const read = ++senderReadRef.current;
    const isLatest = () => isMounted.current && read === senderReadRef.current;
    // Unknown until this read answers: never the previous club's figure.
    setSenderBalance(null);
    try {
      /* THE BALANCE SHOWN MUST BE THE ACCOUNT THAT GETS DEBITED.
         This used to read WalletService.readPlayerBalance - the viewer's GLOBAL
         player wallet - and then validate the send against it, while the send
         itself moved a different account entirely. An agent with an empty
         personal wallet and a funded agent wallet was refused by their own
         browser; the reverse let a send through that the server then refused.
         The role decides the account, and the account decides the number.

         A failed read stays null (UNKNOWN) rather than collapsing to zero: the
         guard below refuses only on a number it actually has, so a network blip
         can never block a send the server would have allowed. */
      const resolvedId = await resolveClubUUID(clubId);
      const { data: member, error: memberErr } = await supabase
        .from('club_members')
        .select('role')
        .eq('club_id', resolvedId)
        .eq('user_id', user.id)
        .maybeSingle();
      if (!isLatest()) return;
      if (memberErr) {
        // Unknown, not 'member': the role picks the account that is debited.
        setSenderRole(null);
        setSenderRoleFailed(true);
        reportError(memberErr, 'ChipTransferModal.sender_role_read');
        return;
      }
      let role = member?.role || null;
      if (!role) {
        // The club's owner need not hold a club_members row; fn_club_bank_role
        // and fn_can_use_club_bank both treat clubs.owner_id as 'owner'.
        const { data: ownedClub, error: ownedErr } = await supabase
          .from('clubs')
          .select('owner_id')
          .eq('id', resolvedId)
          .maybeSingle();
        if (!isLatest()) return;
        if (ownedErr) {
          setSenderRole(null);
          setSenderRoleFailed(true);
          reportError(ownedErr, 'ChipTransferModal.sender_owner_read');
          return;
        }
        role = ownedClub?.owner_id === user.id ? 'owner' : 'player';
      }
      setSenderRole(role);
      setSenderRoleFailed(false);

      if (CLUB_BANK_ROLES.includes(normaliseRole(role))) {
        // The treasury is read through the role-checked money panel (launch
        // audit 2026-10-09, S-05), the same read cashierBalanceRead uses. A
        // direct clubs.chip_treasury select is an RLS-dependent table read that
        // can answer null for a role the panel would serve. A refusal
        // ({authorized:false}), an error or a non-numeric figure leaves the
        // balance UNKNOWN, never 0, and Confirm stays closed.
        const { data: panelData, error: panelErr } = await supabase.rpc('fn_club_money_panel', {
          p_club_id: resolvedId,
        });
        if (!isLatest()) return;
        const panel = Array.isArray(panelData) ? panelData[0] : panelData;
        const figure =
          !panelErr &&
          panel &&
          typeof panel === 'object' &&
          (panel as { authorized?: unknown }).authorized === true
            ? (panel as { club_treasury?: unknown }).club_treasury
            : null;
        // Number(null) is 0: an absent figure must stay unknown.
        const treasury =
          figure === null || figure === undefined || figure === '' ? NaN : Number(figure);
        // A refusal or a malformed figure is reported as well as an error: all
        // three leave the Club Bank Unknown on screen, and none is silent.
        if (panelErr || !Number.isFinite(treasury)) {
          reportError(
            panelErr ?? new Error('The Club Bank Panel Was Refused Or Malformed'),
            'ChipTransferModal.club_bank_read'
          );
        }
        setSenderBalance(Number.isFinite(treasury) ? treasury : null);
      } else {
        const { data: float_, error: floatErr } = await supabase
          .from('agents')
          .select('agent_wallet_balance')
          .eq('club_id', resolvedId)
          .eq('user_id', user.id)
          .maybeSingle();
        if (!isLatest()) return;
        // No row is a float of zero. A row we could not READ is unknown.
        if (floatErr) reportError(floatErr, 'ChipTransferModal.agent_float_read');
        if (!floatErr) setSenderBalance(Number(float_?.agent_wallet_balance ?? 0) || 0);
      }

      // Get the club name for the audit description.
      const { column: clubCol, value: clubVal } = await resolveClubLookupFilter(clubId);
      const { data: club } = await supabase
        .from('clubs')
        .select('name')
        .eq(clubCol, clubVal)
        .maybeSingle();
      if (!isLatest()) return;
      setClubName(club?.name || '');
    } catch (err) {
      reportError(err, 'ChipTransferModal.Failed_to_load_sender_info');
    }
  };

  const loadRecipients = async () => {
    if (!user?.id) return;
    setIsLoadingRecipients(true);
    try {
      // Get the sender's role to determine who they can send to
      const resolvedClub = await resolveClubUUID(clubId);
      /* THE RECIPIENT THE CALLER NAMED IS READ ON ITS OWN. Member Management
         opens this modal with recipientId set and Confirm was enabled the
         moment an amount was typed, while the recipient's role was still
         being looked up in the list below (three to four sequential reads).
         With the role unknown, p_destination fell to 'player_wallet' - and
         fn_club_bank_send honours p_destination - so funding a freshly
         promoted agent could land the chips in their player wallet. One
         indexed read, and Confirm waits for it. */
      if (recipientId) {
        const { data: pinned, error: pinnedErr } = await supabase
          .from('club_members')
          .select('user_id, role, chip_balance, status, users:user_id(id, username)')
          .eq('club_id', resolvedClub)
          .eq('user_id', recipientId)
          .maybeSingle();
        if (pinnedErr) throw pinnedErr;
        if (!pinned) {
          setPinnedRecipient('missing');
        } else {
          const u = pinned.users as { id?: string; username?: string } | null;
          setPinnedRecipient({
            id: String(pinned.user_id),
            username: String(u?.username || 'Unknown'),
            avatar_url: '',
            role: String(pinned.role || 'player'),
            balance: Number(pinned.chip_balance ?? 0) || 0,
          });
        }
      }

      const { data: senderMember, error: senderErr } = await supabase
        .from('club_members')
        .select('role')
        .eq('club_id', resolvedClub)
        .eq('user_id', user.id)
        .maybeSingle();
      // A failed read used to fall to 'player' and hand an owner the
      // downline-scoped list; the toast below is the honest outcome.
      if (senderErr) throw senderErr;
      let role = senderMember?.role || null;
      if (!role) {
        const { data: ownedClub, error: ownedErr } = await supabase
          .from('clubs')
          .select('owner_id')
          .eq('id', resolvedClub)
          .maybeSingle();
        if (ownedErr) throw ownedErr;
        role = ownedClub?.owner_id === user.id ? 'owner' : 'player';
      }

      /* WHO THIS MODAL MAY SEND TO (Dan 2026-08-25, binding):
         "Super Agents, Agents, and Sub Agents should ONLY EVER SEE their
          downlines, and their downline agents' downlines. Nobody else. Owners,
          Co Owners and Admins should see everyone."

         This list used to offer an agent every member of the club, staff and
         owners included, and hand every one of them to a send that
         fn_agent_wallet_send then refuses as out-of-downline. The list and the
         server disagreed, so the modal advertised transfers that could not
         happen. fn_club_cashier_members walks the same recursive
         club_members.agent_id edge that fn_club_cashier_can_transact refuses
         on, and is the same source the Cashier, the Trade grid and the Wallet
         Cashier already read - so all four surfaces and the database now agree
         by construction rather than by four hand-rolled attempts. */
      if (['super_agent', 'agent', 'sub_agent'].includes(normaliseRole(role))) {
        const { data: scoped, error: scopedErr } = await supabase.rpc('fn_club_cashier_members', {
          p_club_id: resolvedClub,
        });
        if (scopedErr) throw scopedErr;
        const scopedList: Recipient[] = ((scoped || []) as Array<Record<string, unknown>>)
          // fn_agent_wallet_send refuses a self-send outright, so offering it
          // is offering a guaranteed refusal.
          .filter((m) => viaClubBank || String(m.user_id) !== user.id)
          .map((m) => ({
            id: String(m.user_id),
            username: String(m.username || m.name || 'Unknown'),
            avatar_url: '',
            role: String(m.role || 'player'),
            balance: Number(m.chip_balance) || 0,
          }));
        setRecipients(scopedList);
        setIsLoadingRecipients(false);
        return;
      }

      const query = supabase
        .from('club_members')
        .select(
          `
                    user_id,
                    role,
                    users:user_id(
                        id,
                        username,
                        avatar_url:arena_avatar_url
                    )
                `
        )
        .eq('club_id', resolvedClub)
        // fn_club_bank_send refuses a banned, suspended or pending member, so
        // offering one is offering a refusal.
        .or('status.is.null,status.in.(active,approved)');

      // Only the bank roles reach this branch: the three agent roles returned
      // above with their downline. The bank may send to anyone in the club.
      const { data, error: queryError } = await query;
      if (queryError) throw queryError;

      // Get wallet balances for all recipients
      const recipientIds = (data || []).map((m: any) => m.users?.id).filter(Boolean);
      /* ═══ THE AGENT WAS SHOWN SIX-DAY-OLD BALANCES (fixed 2026-08-27) ═══
         This read the retired global wallet table, frozen since 2026-08-21,
         to decide what each recipient already holds - the number an agent
         looks at when choosing how many chips to send. Measured that day, one
         player read 3,313,727.73 there against a true 34,818.60. It reads the
         live club-scoped pool now, and scopes to THIS club, which is also the
         only balance that means anything in a club-chip transfer. */
      const { data: wallets } = await supabase
        .from('club_members')
        .select('user_id, chip_balance')
        .in('user_id', recipientIds)
        .eq('club_id', resolvedClub);

      const walletMap: Record<string, number> = {};
      (wallets || []).forEach((w: any) => {
        walletMap[w.user_id] = Number(w.chip_balance ?? 0) || 0;
      });

      const recipientList: Recipient[] = (data || [])
        .filter((m: any) => m.users?.id)
        .map((m: any) => ({
          id: m.users.id,
          username: m.users.username || 'Unknown',
          avatar_url: m.users.avatar_url || '',
          role: m.role,
          balance: walletMap[m.users.id] || 0,
        }))
        .sort((a: Recipient, b: Recipient) => {
          // Sort: agents first, then players
          const roleOrder: Record<string, number> = {
            owner: 0,
            co_owner: 0,
            admin: 0,
            super_agent: 1,
            agent: 1,
            sub_agent: 2,
            member: 3,
            player: 3,
          };
          return (roleOrder[a.role] || 3) - (roleOrder[b.role] || 3);
        });

      setRecipients(recipientList);
    } catch (err) {
      reportError(err, 'ChipTransferModal.Error_loading_recipients');
      if (isMounted.current) toast.error('Failed To Load Recipients');
    }
    setIsLoadingRecipients(false);
  };

  const filteredRecipients = useMemo(() => {
    if (!searchQuery.trim()) return recipients;
    const q = searchQuery.trim().toLowerCase();
    return recipients.filter(
      (r) =>
        r.username.toLowerCase().includes(q) ||
        r.role.toLowerCase().includes(q) ||
        (r.id === user?.id && 'you'.includes(q))
    );
  }, [recipients, searchQuery, user?.id]);

  const selectedRecipientData = useMemo(() => {
    if (
      pinnedRecipient &&
      pinnedRecipient !== 'missing' &&
      pinnedRecipient.id === selectedRecipient
    ) {
      return pinnedRecipient;
    }
    return recipients.find((r) => r.id === selectedRecipient);
  }, [pinnedRecipient, recipients, selectedRecipient]);

  // Preview and submission share the sender's choice and recipient eligibility.
  const recipientWallets: ClubBankRecipientWallet[] = selectedRecipientData
    ? clubBankRecipientWallets(selectedRecipientData.role)
    : [];
  const previewDestination: ClubBankRecipientWallet = selectedRecipientData
    ? clubBankDestinationFor(selectedRecipientData.role, chosenWallet)
    : 'player_wallet';
  const destinationLabel = SEND_DESTINATION_LABELS[previewDestination];
  // Every wallet the recipient holds, with its current balance, from the same
  // cashier read the Send Out screen uses (Dan 2026-10-15: "AND IT SHOULD HAVE
  // THERE CURRENT CHIP BALANCES AS WELL").
  const [balanceRefresh, setBalanceRefresh] = useState(0);
  const recipientBalances = useRecipientWalletBalances(
    isOpen ? clubId : null,
    selectedRecipientData?.id,
    balanceRefresh
  );

  // A different recipient starts from their default wallet again.
  useEffect(() => {
    setChosenWallet(null);
  }, [selectedRecipient]);
  useEffect(() => {
    if (!selectedRecipientData) {
      setDestinationBalance(null);
      return;
    }
    const read = recipientBalances?.[previewDestination];
    if (read !== undefined) {
      setDestinationBalance(read);
    } else if (previewDestination === 'player_wallet') {
      // The roster row already carries the player wallet; an unread agent or
      // promo wallet stays Unknown rather than a fabricated zero.
      setDestinationBalance(selectedRecipientData.balance);
    } else {
      setDestinationBalance(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    selectedRecipientData?.id,
    selectedRecipientData?.balance,
    previewDestination,
    recipientBalances,
  ]);

  const getTransferDescription = () => {
    const recipientData = selectedRecipientData;
    if (!recipientData) return '';
    const recipientLabel =
      recipientData.role === 'agent' || recipientData.role === 'super_agent'
        ? `Agent ${recipientData.username}`
        : recipientData.role === 'sub_agent'
          ? `Sub-Agent ${recipientData.username}`
          : recipientData.username;

    /* THE REASON MUST NAME THE ACCOUNT THAT PAID, because it is written into
       the chip_transactions row and is what somebody reads back months later.
       This asked isClubStaff, which is owner, co-owner and admin - one role
       short of the four that spend the club bank. A SUPER AGENT therefore
       debited the club treasury while the ledger recorded "Agent -> ...:
       player funding", describing the wrong source. It follows the same
       viaClubBank the send itself routes on, so the row and the money cannot
       disagree. */
    if (viaClubBank) {
      return `${clubName} → ${recipientLabel}: chip allocation`;
    }
    return `Agent → ${recipientLabel}: player funding (${clubName})`;
  };

  const handleTransfer = async () => {
    const transferAmount = Number(amount);

    if (!selectedRecipient) {
      setError('Please Select A Recipient');
      return;
    }
    if (!senderKnown) {
      setError(
        'Your Club Role Could Not Be Read, So The Source Wallet Is Unknown. Close And Try Again.'
      );
      return;
    }
    // The destination wallet is decided from the recipient's real row and is
    // never defaulted: an unknown recipient is a refusal, not a player-wallet send.
    if (!selectedRecipientData) {
      setError(
        pinnedRecipient === 'missing'
          ? 'That Person Is Not A Member Of This Club'
          : 'The Recipient Is Still Loading'
      );
      return;
    }
    try {
      assertChipAmount(transferAmount);
    } catch {
      setError('Enter A Positive Chip Amount With At Most Two Decimal Places');
      return;
    }
    // Only the club bank is a hard ceiling. An agent wallet can draw on a
    // credit line the server knows about and this browser does not, so the
    // server is the one to refuse an agent send.
    if (viaClubBank && senderBalance !== null && transferAmount > senderBalance) {
      setError(`Your ${sourceLabel} Only Holds ${formatWalletChips(senderBalance)} Chips.`);
      return;
    }
    if (!user?.id) return;
    if (transferInFlightRef.current) return;
    transferInFlightRef.current = true;

    setIsLoading(true);
    setError(null);

    try {
      const recipientData = selectedRecipientData;
      const description = note || getTransferDescription();

      /* ONE MONEY PATH. The route follows the CALLER's role. The destination
         is a wallet the RECIPIENT holds: fn_club_bank_send HONOURS
         p_destination (it credits chip_balance for 'player_wallet' and the
         agent wallet otherwise), so the recipient's role is read before this
         runs, never defaulted, and an owner may be paid into either wallet. */
      const resolvedForSend = (await resolveClubUUID(clubId)) || clubId;

      // Read from the recipient's real row, after the check above, never
      // defaulted. Both money paths honor the wallet the sender chose.
      const destination = clubBankDestinationFor(recipientData.role, chosenWallet);
      const kind = viaClubBank ? 'club_bank_send' : 'agent_send';
      let confirmationHeadline: string | undefined;
      await runAgentWalletOperation(
        {
          userId: user.id,
          clubId: resolvedForSend,
          targetId: selectedRecipient,
          kind,
          destination,
          amount: transferAmount,
        },
        async (operation) => {
          const { data: sendData, error: sendError } = await supabase.rpc(
            viaClubBank ? 'fn_club_bank_send' : 'fn_agent_wallet_send',
            {
              p_club_id: resolvedForSend,
              p_to_user_id: selectedRecipient,
              p_amount: transferAmount,
              p_destination: destination,
              p_reason: description,
              p_op_id: operation.operationId,
            }
          );
          if (sendError) throw sendError;
          if (!confirmedAgentWalletReceipt(sendData, transferAmount, kind, destination)) {
            throw new Error(sendData?.error || 'The Cashier Did Not Confirm That Transfer');
          }
          const drawn = Number(sendData.credit_drawn ?? 0) || 0;
          const drawnNote = drawn > 0 ? ` (${drawn.toLocaleString()} On Credit)` : '';
          confirmationHeadline = sendData.replayed
            ? `That Transfer Had Already Gone Through. ${transferAmount.toLocaleString()} Chips Are With ${recipientData.username || 'Them'}`
            : `Transferred ${transferAmount.toLocaleString()} To ${recipientData.username || 'Them'}${drawnNote}`;
        }
      );
      if (!isMounted.current) return;
      // A remounted caller can join the original request while its callback
      // still belongs to the old instance. Resolution proves a strict receipt;
      // show that confirmation even when this instance did not receive it.
      const headline =
        confirmationHeadline ??
        'Transfer Confirmed. ' +
          transferAmount.toLocaleString() +
          ' Chips Are With ' +
          (recipientData.username || 'Them');
      setSuccess(headline);
      toast.success(headline);
      setAmount('');
      setNote('');

      // Refresh sender balance, and the recipient's wallets beside the choice.
      setBalanceRefresh((n) => n + 1);
      await loadSenderInfo();

      if (onTransferComplete) onTransferComplete();

      successCloseTimerRef.current = setTimeout(() => {
        onClose();
        setSuccess(null);
      }, 1500);
    } catch (err: any) {
      reportError(err, 'ChipTransferModal.Transfer_error');
      const msg = err instanceof Error ? err.message : err?.message || String(err);
      if (isMounted.current) setError(msg);
    }
    setIsLoading(false);
    transferInFlightRef.current = false;
  };

  const handleClose = () => {
    if (successCloseTimerRef.current) {
      clearTimeout(successCloseTimerRef.current);
      successCloseTimerRef.current = null;
    }
    setError(null);
    setSuccess(null);
    setAmount('');
    setNote('');
    onClose();
  };

  if (!isOpen) return null;

  const quickAmounts = [100, 500, 1000, 5000];

  return (
    <div
      className="chip-transfer-overlay"
      onClick={handleClose}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          handleClose();
          return;
        }
        if (e.key !== 'Tab') return;
        const focusable = Array.from(
          modalRef.current?.querySelectorAll<HTMLElement>(
            'button:not([disabled]), input:not([disabled]):not([tabindex="-1"]), select:not([disabled]), [tabindex]:not([tabindex="-1"])'
          ) ?? []
        );
        if (focusable.length === 0) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }}
    >
      <div
        ref={modalRef}
        className="chip-transfer-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="chip-transfer-title"
        onClick={(e) => e.stopPropagation()}
        style={{
          opacity: mounted ? 1 : 0,
          transform: mounted ? 'translateY(0)' : 'translateY(8px)',
          transition: 'all 0.4s cubic-bezier(0.175, 0.885, 0.32, 1.275)',
        }}
      >
        <div className="chip-transfer-header">
          <h2 id="chip-transfer-title">Cashier Transfer</h2>
          <button
            ref={closeButtonRef}
            type="button"
            className="close-btn"
            onClick={handleClose}
            aria-label="Close"
          >
            X
          </button>
        </div>

        <div className="agent-balance">
          {/* Name the account, because it decides what the send can spend and
              which of two RPCs moves it. "Your Balance" was true of neither. */}
          <span>Your {sourceLabel}:</span>
          <span className="balance-amount">
            {senderBalance === null ? 'Unknown' : formatWalletChips(senderBalance)}
          </span>
        </div>
        {senderRoleFailed && (
          <div className="message error" role="alert">
            Your Club Role Could Not Be Read. Nothing Can Be Sent Until It Is.
          </div>
        )}
        {recipientId && pinnedRecipient === 'missing' && (
          <div className="message error" role="alert">
            That Person Is Not A Member Of This Club
          </div>
        )}
        {recipientId && selectedRecipientData && (
          <div className="agent-balance">
            <span>To {selectedRecipientData.username}:</span>
            <span className="balance-amount">{destinationLabel}</span>
          </div>
        )}

        <div className="chip-transfer-form">
          {/* WHICH WALLET (Dan 2026-10-11). Offered when the recipient holds two - an owner, co-owner or super agent.
              The owner's player wallet is the one they sit down with. */}
          {recipientWallets.length > 1 && (
            <div className="form-group">
              <span className="form-label" id="chip-transfer-wallet-label">
                Which Wallet
              </span>
              <div
                className="quick-amounts chip-transfer-wallets"
                role="radiogroup"
                aria-labelledby="chip-transfer-wallet-label"
              >
                {recipientWallets.map((wallet) => (
                  <button
                    key={wallet}
                    type="button"
                    role="radio"
                    aria-checked={previewDestination === wallet}
                    className={previewDestination === wallet ? 'is-on' : undefined}
                    onClick={() => setChosenWallet(wallet)}
                  >
                    {walletOptionLabel(
                      `Into ${SEND_DESTINATION_LABELS[wallet]}`,
                      recipientBalances,
                      wallet
                    )}
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Recipient Selection */}
          {!recipientId && (
            <div className="form-group">
              <label htmlFor="chip-transfer-search">Send To</label>
              <input
                id="chip-transfer-search"
                type="text"
                placeholder="Search Member, Role Or (You)..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                style={{
                  marginBottom: '8px',
                  padding: '8px',
                  borderRadius: '4px',
                  border: '1px solid #334155',
                  background: '#0f172a',
                  color: '#fff',
                  width: '100%',
                }}
                aria-label="Search Recipients"
              />
              {isLoadingRecipients ? (
                <div className="loading-text">Loading...</div>
              ) : (
                <select
                  value={selectedRecipient}
                  onChange={(e) => setSelectedRecipient(e.target.value)}
                  className="player-select"
                  aria-label="Recipient"
                >
                  <option value="">Select Recipient</option>
                  {filteredRecipients.map((r) => {
                    const isSelf = r.id === user?.id;
                    const roleTag =
                      r.role === 'owner'
                        ? '[Owner] '
                        : r.role === 'co_owner'
                          ? '[Co-Owner] '
                          : r.role === 'admin'
                            ? '[Admin] '
                            : r.role === 'super_agent'
                              ? '[Super-Agent] '
                              : r.role === 'agent'
                                ? '[Agent] '
                                : r.role === 'sub_agent'
                                  ? '[Sub-Agent] '
                                  : '';
                    return (
                      <option key={r.id} value={r.id}>
                        {isSelf ? '(You) ' : ''}
                        {roleTag}
                        {r.username} (Bal: {formatWalletChips(r.balance)})
                      </option>
                    );
                  })}
                </select>
              )}
            </div>
          )}

          {/* Amount Input */}
          <div className="form-group">
            <label htmlFor="chip-transfer-amount">Amount</label>
            <div className="amount-input-wrapper">
              <span className="currency-symbol" aria-hidden="true">
                ◉
              </span>
              <input
                id="chip-transfer-amount"
                type="number"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                placeholder="0"
                min="0"
                max={senderBalance ?? undefined}
                step="1"
              />
            </div>
            <div className="quick-amounts">
              {quickAmounts.map((val) => (
                <button key={val} type="button" onClick={() => setAmount(String(val))}>
                  {val.toLocaleString()}
                </button>
              ))}
              <button
                type="button"
                disabled={senderBalance === null}
                onClick={() => setAmount(String(senderBalance ?? 0))}
              >
                Max
              </button>
            </div>
          </div>

          {/* Preview */}
          {selectedRecipientData && amount && parseFloat(amount) > 0 && (
            <div className="transfer-preview">
              <div className="preview-row">
                <span>You:</span>
                <span>
                  {/* An unread balance is Unknown, never a fabricated 0 -> 0. */}
                  {senderBalance === null
                    ? 'Unknown'
                    : `${formatWalletChips(senderBalance)} → ${formatWalletChips(chipCents(Math.max(0, senderBalance - parseFloat(amount))))}`}
                </span>
              </div>
              <div className="preview-row">
                <span>
                  {selectedRecipientData.username} ({destinationLabel}):
                </span>
                <span>
                  {destinationBalance === null
                    ? 'Unknown'
                    : `${formatWalletChips(destinationBalance)} → ${formatWalletChips(chipCents(destinationBalance + parseFloat(amount)))}`}
                </span>
              </div>
            </div>
          )}

          {/* Note Input */}
          <div className="form-group">
            <label htmlFor="chip-transfer-note">Note (Optional)</label>
            <input
              id="chip-transfer-note"
              type="text"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="E.G., Weekly Allocation, Player Funding..."
            />
          </div>

          {/* Messages */}
          {error && <div className="message error">{error}</div>}
          {success && <div className="message success">{success}</div>}

          {/* Submit Button */}
          <button
            className="transfer-btn"
            onClick={handleTransfer}
            disabled={
              isLoading ||
              !selectedRecipient ||
              !amount ||
              !senderKnown ||
              senderBalance === null ||
              !selectedRecipientData
            }
          >
            {isLoading ? 'Processing...' : 'Confirm Transfer'}
          </button>
        </div>
      </div>
    </div>
  );
}
