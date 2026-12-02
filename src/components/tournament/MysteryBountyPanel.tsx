import { usePlayerPreference } from '../../hooks/usePlayerPreference';
/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  MYSTERY BOUNTY LOBBY PANEL — sections 31 to 36, 41, 47, 67, 68, 73
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Three sections, in Dan's order, inside the tournament lobby that already
 * exists rather than on a page of their own:
 *
 *   A. PRIZES        the full ladder, original / remaining / awarded per tier
 *   B. AWARDED       what has been won, by whom, off whose knockout, and when
 *   C. LEADERBOARD   who is winning the bounty half of the event
 *
 * Above them the advertised TOP bounty (section 10) and the activation status
 * (section 73), and below the leaderboard a per-player payout view (section 41).
 *
 * THE RULES THAT SHAPED THIS
 *
 *   Section 33: an exhausted MAJOR bounty is NOT hidden. A 5,000 chest that has
 *   been won still reads "5,000 / 0 Remaining / Won By <name>" for the rest of
 *   the event, because "what was in this tournament" is the question a player is
 *   asking and a disappeared row answers it wrongly. Lower tiers collapse behind
 *   a control, they are not dropped: section 34 says the history stays reachable.
 *
 *   Section 36 / 69: the leaderboard comes from fn_mystery_bounty_leaderboard.
 *   Never from the animation history, never from a running client tally. A
 *   spectator who joined ten minutes ago sees the same numbers as a player who
 *   has been here since level one.
 *
 *   Section 38: nothing here touches a chip stack. These are wallet payouts and
 *   the panel is read-only.
 *
 * ─── THE CONSOLE (#ClubArenaConsole, 2026-09-08) ─────────────────────────────
 *
 * The panel was a stack of rounded cards with a four-tile pool grid, a colour
 * swatch per tier and coloured tier names. It is Dan's approved spade master
 * now: MYSTERY BOUNTY is engraved in the header well, the stage sits in the
 * well's painted pill slot, and every figure prints as a row on the black glass
 * between the rails - label in the master's lit blue on the left, value in
 * silver on the right, an engraved rule between rows. The swatches are gone
 * (an emblem is part of the render or it is not there), and the tier colours
 * with them: the classifier's palette carries purples and cyans, and Dan's rule
 * is the house colours only. A headline tier reads in gold, an exhausted one in
 * muted ink, and nothing is drawn.
 *
 * MONEY STAYS EXACT HERE. `formatCents` is the panel's only money formatter and
 * tests/components/MysteryBountyPanel.test.tsx pins its output string for
 * string ("5,000 x1", "36 Mystery Bounties Drawn From A 13,000 Chip Pool"): a
 * bounty ladder is a list of prizes a player is being promised, so it is not a
 * browsing figure to abbreviate.
 */

import { useEffect, useMemo, useState, type ComponentProps } from 'react';
import { supabase } from '../../lib/supabase';
import { reportError } from '../../utils/errorReporter';
import { runWithRequestDeadline } from '../../utils/requestDeadline';
import type { UseMysteryBountyResult } from '../../hooks/useMysteryBounty';
import {
  formatCents,
  topBountyCents,
  remainingCents,
  awardedCents,
  chestCounts,
  largestAward,
  activationStatusLine,
  playerTotalsFromAwards,
  type MysteryBountyAward,
} from '../../services/MysteryBountyService';
import { isHeadlineTier, mysteryBountyTierLabel } from '../../config/mysteryBountyTiers';
import { moneyAdjectiveAtUnit } from '../../utils/format';
import { SpadeConsole } from '../console/SpadeConsole';
import { ClubPageSection } from '../club/ClubPageSection';
import { useMysteryBountyPoolSoFar } from '../../hooks/useMysteryBountyPoolSoFar';
import styles from './MysteryBountyPanel.module.css';
import './MysteryBountyArena.css';

export interface MysteryBountyPanelProps {
  tournamentId: string;
  /** False for any event that is not a mystery bounty. The panel renders null. */
  isMysteryBounty: boolean;
  /**
   * The live view, from `useMysteryBounty`.
   *
   * Passed IN rather than fetched here so the page that hosts this panel can
   * also advertise the top bounty on its own summary tab (section 10) off the
   * same three RPC calls. A second hook instance inside the panel would double
   * every fetch and let the two surfaces disagree for a few hundred ms after a
   * reveal.
   */
  data: UseMysteryBountyResult;
  /** Highlights the viewer's own leaderboard row. */
  currentUserId?: string | null;
  /** Enables the "final position" half of the player payout view (section 41). */
  isCompleted?: boolean;
  /**
   * THE GRID THIS EVENT PAYS ON (2026-09-20). Every figure in this panel is
   * cents off `fn_mystery_bounty_*`, and a Diamond chest holds whole Diamonds,
   * so the panel cannot print any of them until it is told the unit. Required
   * and undefaulted for the reason
   * `a-tournament-prize-knows-its-unit.law.test.ts` records: a defaulted unit
   * is "I could not tell" folded into a confident cent.
   *
   * The host reads it once from the tournament's arena embed with
   * `tournamentRowUnitCents`; it is not derived here, because this panel is
   * handed a view of the bounty RPCs and never sees a club row.
   */
  unitCents: number;
  /** #SmarterDesign (Batch T2, 2026-11-28): opt-in arena workspace dress for
   *  arena hosts (TournamentPage). Non-arena hosts (BountiesTab in
   *  TournamentDetails) leave this off and keep the painted SpadeConsole. */
  arena?: boolean;
}

/** The arena case accepts the console's props so both frames render identical
 *  headings, pills and sections. */
function ArenaCase(props: ComponentProps<typeof SpadeConsole>) {
  return <ClubPageSection {...props} arena />;
}

/** How many awards to list before "Show All". */
const COLLAPSED_AWARD_LIMIT = 8;

function safeCount(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.trunc(n) : 0;
}

function shortWhen(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
}

/** "Ann And Bob" for a split, "Ann" for a solo knockout. */
function winnerNames(award: MysteryBountyAward): string {
  const names = award.recipients.map((r) => r.username).filter(Boolean);
  if (names.length === 0) return 'Player';
  if (names.length === 1) return names[0];
  return `${names.slice(0, -1).join(', ')} And ${names[names.length - 1]}`;
}

interface PlayerPayout {
  position: number | null;
  prize: number;
  status: string | null;
}

export default function MysteryBountyPanel({
  tournamentId,
  isMysteryBounty,
  data,
  currentUserId,
  isCompleted,
  unitCents,
  arena = false,
}: MysteryBountyPanelProps) {
  const Frame = arena ? ArenaCase : SpadeConsole;
  const frameClass = arena ? `${styles.panel} mbp--arena` : styles.panel;
  const painted = (cls: string) => (arena ? '' : ` ${cls}`);
  const rowCls = (base: string) => (arena ? `${base} arena-ledger-row mbp-row` : base);
  const { inventory, awards, awardsTotal, leaderboard, isLoading, isUnavailable, pendingReveals } =
    data;

  const [showAllAwards, setShowAllAwards] = usePlayerPreference(
    'mysteryBounty.showAllAwards',
    false,
    'global'
  );
  const [selectedUserId, setSelectedUserId] = useState<string | null>(null);
  const payoutScope = JSON.stringify([
    tournamentId,
    selectedUserId,
    isMysteryBounty,
    Boolean(isCompleted),
  ]);
  const [payoutRead, setPayoutRead] = useState<{
    scope: string;
    status: 'loading' | 'loaded' | 'missing' | 'unread';
    payout: PlayerPayout | null;
  } | null>(null);
  // The render boundary also protects the first paint before effect cleanup.
  const currentPayout = payoutRead?.scope === payoutScope ? payoutRead : null;
  const playerPayout = currentPayout?.payout;
  const payoutMessage =
    !currentPayout || currentPayout.status === 'loading'
      ? 'Loading'
      : currentPayout.status === 'unread'
        ? 'Could Not Be Read'
        : currentPayout.status === 'missing'
          ? 'Not Available'
          : null;

  /**
   * Who won each tier, for the section 33 "Won By" line.
   *
   * Built from the AWARD rows (the server's record) rather than from anything
   * the page has watched happen, so it is identical after a reload.
   */
  const wonByTier = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const a of awards) {
      const key = `${a.tier}:${a.amountCents}`;
      const list = map.get(key) ?? [];
      list.push(winnerNames(a));
      map.set(key, list);
    }
    return map;
  }, [awards]);

  /* Dan 2026-10-21: "ALL MYSTERY BOUNTY TOURNAMENTS NEED TO HAVE THE 'MYSTERY
     BOUNTY' AMOUNTS DISPLAYED IN THE REWARDS". Before the chests are sealed
     the panel shows the actual mystery pool so far, read live. It never
     shows a projected ladder or chest count (Dan 2026-11-07: "NEVER EVER USE
     'PROJECTED PAYOUTS' ANYWHERE AND EVER. YOU ONLY USE ACTUAL REAL TIME
     TOTALS!"). Dan 2026-11-13: "ONCE THE PRIZE POOL IS 'FINALIZED' (AFTER THE
     ADD ON PERIOD) ALL MYSTERY BOUNTY PRIZES SHOULD BE SHOWN... DO NOT WAIT
     UNTIL PLAYERS ARE ITM": the engine seals the real ladder when entry closes
     and fn_mystery_bounty_inventory lists it while the stage is still pending. */
  const poolSoFar = useMysteryBountyPoolSoFar(
    tournamentId,
    isMysteryBounty &&
      !isLoading &&
      !isUnavailable &&
      (inventory?.tiers?.length ?? 0) === 0 &&
      (inventory?.stage ?? 'pending') === 'pending',
    unitCents
  );

  const perPlayer = useMemo(() => playerTotalsFromAwards(awards), [awards]);
  const biggest = useMemo(() => largestAward(awards), [awards]);

  // Section 41: each read belongs to its event, player and completion state.
  useEffect(() => {
    let alive = true;
    const controller = new AbortController();
    if (!selectedUserId || !tournamentId || !isMysteryBounty) {
      setPayoutRead(null);
      return;
    }
    setPayoutRead({ scope: payoutScope, status: 'loading', payout: null });
    (async () => {
      try {
        const { data, error } = await runWithRequestDeadline(
          (signal) =>
            supabase
              .from('tournament_players')
              .select('position, prize, status')
              .eq('tournament_id', tournamentId)
              .eq('user_id', selectedUserId)
              .abortSignal(signal)
              .maybeSingle(),
          { signal: controller.signal }
        );
        if (!alive) return;
        if (error) throw error;
        const rawPos = (data as { position: number | null } | null)?.position;
        const rawPrize = Number((data as { prize: number | null } | null)?.prize);
        setPayoutRead({
          scope: payoutScope,
          status: data ? 'loaded' : 'missing',
          payout: data
            ? {
                position:
                  typeof rawPos === 'number' && Number.isFinite(rawPos) && rawPos > 0
                    ? Math.trunc(rawPos)
                    : null,
                prize: Number.isFinite(rawPrize) && rawPrize >= 0 ? rawPrize : 0,
                status: (data as { status: string | null }).status ?? null,
              }
            : null,
        });
      } catch (err) {
        if (!alive) return;
        reportError(err, 'MysteryBountyPanel.loadPlayerPayout');
        setPayoutRead({ scope: payoutScope, status: 'unread', payout: null });
      }
    })();
    return () => {
      alive = false;
      controller.abort();
    };
  }, [selectedUserId, tournamentId, isMysteryBounty, payoutScope]);

  if (!isMysteryBounty) return null;
  if (isLoading || isUnavailable) {
    return (
      <Frame
        as="div"
        className={frameClass}
        eyebrow="Mystery Bounty"
        title="Bounties"
        pill={isLoading ? 'Loading' : 'Unavailable'}
        pillInk="muted"
        foot="foot"
      >
        <div className={`${styles.empty}${painted('sc-copy sc-copy--center')} mbp-empty`}>
          {isLoading ? 'Loading The Mystery Bounty Ladder' : 'Mystery Bounty Data Unavailable'}
        </div>
        {!isLoading && (
          <div className={arena ? 'arena-switch arena-ops-keys mbp-keys' : 'mbp-keys'}>
            <button
              type="button"
              className={arena ? 'mbp-key' : `${styles.collapseBtn} sc-ink--blue`}
              onClick={data.refresh}
            >
              Try Again
            </button>
          </div>
        )}
      </Frame>
    );
  }

  const tiers = inventory?.tiers ?? [];
  const top = topBountyCents(inventory);
  const counts = chestCounts(inventory);
  const stage = inventory?.stage ?? 'pending';

  /**
   * Dan 2026-10-21: "SHOW WHICH 'BOUNTIES' ARE STILL AVAILABLE IN THAT
   * TOURNAMENT, AND WHICH ONES WERE PAID OUT OR SELECTED ALREADY." Every tier
   * is listed for the whole event, exhausted ones included (they read muted,
   * with who won them). Nothing collapses behind a control any more.
   */
  const visibleTiers = tiers;
  const notDrawnYet = tiers.length === 0 && stage === 'pending';
  const showPoolSoFar =
    notDrawnYet && poolSoFar !== null && Number.isFinite(poolSoFar) && poolSoFar > 0;

  const visibleAwards = showAllAwards ? awards : awards.slice(0, COLLAPSED_AWARD_LIMIT);

  /* The stage, printed into the master's painted pill slot. Green while the
     chests are live, muted before they are drawn, blue once they are all out. */
  const stagePill = stage === 'active' ? 'Live' : stage === 'complete' ? 'Closed' : 'Pending';
  const stagePillInk: 'green' | 'blue' | 'muted' =
    stage === 'active' ? 'green' : stage === 'complete' ? 'blue' : 'muted';

  const selectedTotals = selectedUserId ? perPlayer.get(selectedUserId) : undefined;
  const selectedBoardRow = selectedUserId
    ? leaderboard.find((r) => r.userId === selectedUserId)
    : undefined;
  /* Leaderboard first: it is the server's own aggregate. The award-derived
     totals are the fallback and the only source for "largest". */
  const selectedBounties = safeCount(
    selectedBoardRow?.bountiesWon ?? selectedTotals?.bountiesWon ?? 0
  );
  const rawSelectedEarnings = selectedBoardRow?.earningsCents ?? selectedTotals?.earningsCents ?? 0;
  const selectedEarnings =
    Number.isFinite(rawSelectedEarnings) && rawSelectedEarnings >= 0 ? rawSelectedEarnings : 0;
  const playerPrizeCents = Math.round(
    (Number.isFinite(playerPayout?.prize) ? (playerPayout?.prize ?? 0) : 0) * 100
  );
  const originalChestCount = safeCount(counts.original);
  const remainingChestCount = safeCount(counts.remaining);
  const revealedAwardsCount = Math.max(awards.length, safeCount(awardsTotal));

  return (
    <Frame
      as="div"
      className={frameClass}
      eyebrow="Mystery Bounty"
      title="Bounties"
      pill={stagePill}
      pillInk={stagePillInk}
      foot="foot"
    >
      {/* ── Section 10: the advertised top bounty, derived from real chests ── */}
      {top > 0 && (
        <div className={`${styles.headline} mbp-headline`}>
          <span className={`${styles.headlineLabel}${painted('sc-label sc-ink--blue')} mbp-label`}>
            Top Mystery Bounty
          </span>
          <span className={`${styles.headlineValue}${painted('sc-ink--gold')} mbp-gold`}>
            {formatCents(top, unitCents)}
          </span>
          <span className={`${styles.headlineSub} mbp-sub`}>
            {originalChestCount.toLocaleString('en-US')} Mystery Bounties Drawn From A{' '}
            {formatCents(inventory?.poolCents ?? 0, unitCents)} {moneyAdjectiveAtUnit(unitCents)}{' '}
            Pool
          </span>
        </div>
      )}

      {/* ── Section 73: before it opens, say why ── */}
      <div className={`${styles.status} mbp-status`} aria-live="polite">
        {stage === 'active' && <span className={styles.livePulse} aria-hidden="true" />}
        <span>{activationStatusLine(inventory)}</span>
      </div>

      {/* PRIZES SET AT ENTRY CLOSE (Dan 2026-11-13). While the phase has not
          opened the list below is the sealed ladder, cut from the finalized
          pool. Say so, with the time, so nobody reads it as an estimate. */}
      {stage === 'pending' && tiers.length > 0 && (
        <div className={`${styles.status} mbp-status`} data-testid="mystery-prizes-set">
          <span>
            {inventory?.sealedAt
              ? `Prizes Set At Entry Close, ${shortWhen(inventory.sealedAt)}. They Open When The Mystery Phase Starts`
              : 'Prizes Set At Entry Close. They Open When The Mystery Phase Starts'}
          </span>
        </div>
      )}

      {/* Section 68: the largest bounty won so far, and who took it. Listed
          separately from the ladder because "the biggest one anybody has hit"
          is the number the rail actually follows, and it is one of the things
          that must move on a reveal without a refresh. Derived from the award
          rows, so a reload rebuilds it exactly. */}
      {biggest && (
        <div className={`${styles.status} mbp-status`}>
          <span>
            Largest Mystery Bounty Won: {formatCents(biggest.amountCents, unitCents)} By{' '}
            {winnerNames(biggest.award)}
          </span>
        </div>
      )}

      {inventory && (
        <div className={`${styles.rows} mbp-rows`}>
          <div className={rowCls(styles.figure)}>
            <span className={arena ? 'mbp-label' : 'sc-label sc-ink--blue'}>Bounty Pool</span>
            <span className={`${styles.figureValue}${painted('sc-ink--silver')} mbp-value`}>
              {formatCents(showPoolSoFar ? (poolSoFar ?? 0) : inventory.poolCents, unitCents)}
            </span>
          </div>
          <div className={rowCls(styles.figure)}>
            <span className={arena ? 'mbp-label' : 'sc-label sc-ink--blue'}>Awarded</span>
            <span className={`${styles.figureValue}${painted('sc-ink--silver')} mbp-value`}>
              {formatCents(awardedCents(inventory), unitCents)}
            </span>
          </div>
          <div className={rowCls(styles.figure)}>
            <span className={arena ? 'mbp-label' : 'sc-label sc-ink--blue'}>Still In Play</span>
            <span className={`${styles.figureValue}${painted('sc-ink--silver')} mbp-value`}>
              {formatCents(showPoolSoFar ? (poolSoFar ?? 0) : remainingCents(inventory), unitCents)}
            </span>
          </div>
          <div className={rowCls(styles.figure)}>
            <span className={arena ? 'mbp-label' : 'sc-label sc-ink--blue'}>Chests Left</span>
            <span className={`${styles.figureValue}${painted('sc-ink--silver')} mbp-value`}>
              {notDrawnYet
                ? 'Not Drawn Yet'
                : `${remainingChestCount.toLocaleString('en-US')} Of ${originalChestCount.toLocaleString('en-US')}`}
            </span>
          </div>
        </div>
      )}

      {/* ══ A. PRIZES (sections 31, 32, 33, 47) ══ */}
      <section className={`${styles.section} mbp-section`}>
        <div className={`${styles.sectionHead} mbp-section-head`}>
          <h4 className={`${styles.sectionTitle}${painted('sc-ink--silver')} mbp-section-title`}>
            Mystery Bounty Prizes
          </h4>
          {pendingReveals > 0 ? (
            <span className={`${styles.sectionNote}${painted('sc-ink--blue')} mbp-section-note`}>
              Updating
            </span>
          ) : null}
        </div>
        <div className={`${styles.rows} mbp-rows`}>
          {showPoolSoFar ? (
            <div className={`${styles.empty}${painted('sc-copy sc-copy--center')} mbp-empty`}>
              {formatCents(poolSoFar ?? 0, unitCents)} In The Mystery Bounty Pool So Far. Every
              Mystery Bounty Prize Is Shown Here Once The Prize Pool Is Finalized
            </div>
          ) : tiers.length === 0 ? (
            <div className={`${styles.empty}${painted('sc-copy sc-copy--center')} mbp-empty`}>
              {isLoading
                ? 'Loading The Mystery Bounty Ladder'
                : stage === 'pending'
                  ? 'Every Mystery Bounty Prize Is Shown Here Once The Prize Pool Is Finalized'
                  : 'No Mystery Bounties Were Drawn For This Event'}
            </div>
          ) : (
            visibleTiers.map((t) => {
              const exhausted = t.remaining === 0;
              const winners = wonByTier.get(`${t.tier}:${t.amountCents}`) ?? [];
              const origCount = safeCount(t.original).toLocaleString('en-US');
              return (
                <div
                  key={`${t.tier}:${t.amountCents}`}
                  className={`${rowCls(styles.tierRow)} ${exhausted ? styles.tierRowExhausted : ''}`}
                >
                  <span className={`${styles.tierMain} mbp-main`}>
                    <span
                      className={`${styles.tierAmount} ${
                        arena
                          ? exhausted
                            ? 'mbp-muted'
                            : isHeadlineTier(t.tier)
                              ? 'mbp-gold'
                              : 'mbp-value'
                          : exhausted
                            ? 'sc-ink--muted'
                            : isHeadlineTier(t.tier)
                              ? 'sc-ink--gold'
                              : 'sc-ink--silver'
                      }`}
                    >
                      {formatCents(t.amountCents, unitCents)} x{origCount}
                    </span>
                    <span
                      className={`${styles.tierName}${painted('sc-label sc-ink--blue')} mbp-live`}
                    >
                      {mysteryBountyTierLabel(t.tier)}
                    </span>
                    {winners.length > 0 && (
                      <span className={`${styles.tierWonBy}${painted('sc-ink--muted')} mbp-muted`}>
                        Won By {winners.join(', ')}
                      </span>
                    )}
                  </span>
                  <span className={`${styles.tierCounts} mbp-side`}>
                    <span
                      className={`${styles.tierRemaining} ${
                        arena
                          ? exhausted
                            ? 'mbp-muted'
                            : 'mbp-value'
                          : exhausted
                            ? 'sc-ink--muted'
                            : 'sc-ink--silver'
                      }`}
                    >
                      {safeCount(t.remaining).toLocaleString('en-US')} Available
                    </span>
                    <span className={`${styles.tierOriginal}${painted('sc-ink--muted')} mbp-muted`}>
                      {safeCount(t.awarded).toLocaleString('en-US')} Paid Out Of{' '}
                      {safeCount(t.original).toLocaleString('en-US')}
                    </span>
                  </span>
                </div>
              );
            })
          )}
        </div>
      </section>

      {/* ══ B. AWARDED (sections 34, 35) ══ */}
      <section className={`${styles.section} mbp-section`}>
        <div className={`${styles.sectionHead} mbp-section-head`}>
          <h4 className={`${styles.sectionTitle}${painted('sc-ink--silver')} mbp-section-title`}>
            Mystery Bounties Awarded
          </h4>
          <span className={`${styles.sectionNote}${painted('sc-ink--blue')} mbp-section-note`}>
            {revealedAwardsCount.toLocaleString('en-US')} Revealed
          </span>
        </div>
        <div className={`${styles.rows} mbp-rows`}>
          {awards.length === 0 ? (
            <div className={`${styles.empty}${painted('sc-copy sc-copy--center')} mbp-empty`}>
              {stage === 'pending'
                ? 'No Mystery Bounties Have Been Opened Yet'
                : 'The First Chest Has Not Been Opened Yet'}
            </div>
          ) : (
            visibleAwards.map((a) => (
              <div key={a.awardId} className={rowCls(styles.awardRow)}>
                <span className={`${styles.awardMain} mbp-main`}>
                  <span className={`${styles.awardWinners}${painted('sc-ink--silver')} mbp-value`}>
                    {winnerNames(a)}
                  </span>
                  <span
                    className={`${styles.awardTier} ${
                      arena
                        ? isHeadlineTier(a.tier)
                          ? 'mbp-gold'
                          : 'mbp-live'
                        : `sc-label ${isHeadlineTier(a.tier) ? 'sc-ink--gold' : 'sc-ink--blue'}`
                    }`}
                  >
                    {mysteryBountyTierLabel(a.tier)}
                  </span>
                  <span className={`${styles.awardMeta}${painted('sc-ink--muted')} mbp-muted`}>
                    Knocked Out {a.eliminated.username}
                    {a.handId ? ` / Hand ${a.handId}` : ''}
                  </span>
                </span>
                <span className={`${styles.awardSide} mbp-side`}>
                  <span
                    className={`${styles.awardAmount} ${
                      arena
                        ? isHeadlineTier(a.tier)
                          ? 'mbp-gold'
                          : 'mbp-value'
                        : isHeadlineTier(a.tier)
                          ? 'sc-ink--gold'
                          : 'sc-ink--silver'
                    }`}
                  >
                    {formatCents(a.amountCents, unitCents)}
                  </span>
                  <span className={`${styles.awardWhen}${painted('sc-ink--muted')} mbp-muted`}>
                    {shortWhen(a.revealedAt)}
                  </span>
                </span>
              </div>
            ))
          )}
        </div>
        {awards.length > COLLAPSED_AWARD_LIMIT && (
          <div className={arena ? 'arena-switch arena-ops-keys mbp-keys' : 'mbp-keys'}>
            <button
              type="button"
              className={arena ? 'mbp-key' : `${styles.collapseBtn} sc-ink--blue`}
              onClick={() => setShowAllAwards((v) => !v)}
            >
              {showAllAwards
                ? 'Show Recent Only'
                : `Show All ${awards.length.toLocaleString('en-US')} Awards`}
            </button>
          </div>
        )}
      </section>

      {/* ══ C. LEADERBOARD (section 36) ══
          Every button inside this section is a leaderboard ROW - the test reads
          them by role and indexes them. Do not add a control here. */}
      <section className={`${styles.section} mbp-section`}>
        <div className={`${styles.sectionHead} mbp-section-head`}>
          <h4 className={`${styles.sectionTitle}${painted('sc-ink--silver')} mbp-section-title`}>
            Mystery Bounty Leaderboard
          </h4>
          <span className={`${styles.sectionNote}${painted('sc-ink--blue')} mbp-section-note`}>
            By Bounty Earnings
          </span>
        </div>
        <div className={`${styles.rows} mbp-rows`}>
          {leaderboard.length === 0 ? (
            <div className={`${styles.empty}${painted('sc-copy sc-copy--center')} mbp-empty`}>
              Nobody Has Won A Mystery Bounty Yet
            </div>
          ) : (
            leaderboard.map((row, i) => {
              const rowBountiesWon = safeCount(row.bountiesWon);
              return (
                <button
                  type="button"
                  key={row.userId}
                  className={`${rowCls(styles.lbRow)} ${row.userId === currentUserId ? `${styles.lbRowMe} mbp-lb-me` : ''}`}
                  onClick={() =>
                    setSelectedUserId((prev) => (prev === row.userId ? null : row.userId))
                  }
                >
                  <span className={`${styles.lbRank}${painted('sc-ink--blue')} mbp-live`}>
                    {i + 1}
                  </span>
                  <span className={`${styles.lbName}${painted('sc-ink--silver')} mbp-value`}>
                    {row.username}
                    <span className={`${styles.lbCount}${painted('sc-ink--muted')} mbp-muted`}>
                      {rowBountiesWon.toLocaleString('en-US')} Bount
                      {rowBountiesWon === 1 ? 'y' : 'ies'} Won
                    </span>
                  </span>
                  <span className={`${styles.lbEarnings}${painted('sc-ink--silver')} mbp-value`}>
                    {formatCents(row.earningsCents, unitCents)}
                  </span>
                </button>
              );
            })
          )}
        </div>
      </section>

      {/* ══ Section 41: one player's payout, public ══ */}
      {selectedUserId && (
        <div
          className={`${styles.playerCard} mbp-player-card`}
          role="region"
          aria-label="Player Payout Summary"
          aria-live="polite"
        >
          <div className={`${styles.playerHead} mbp-section-head`}>
            <span className={`${styles.playerName}${painted('sc-ink--white')} mbp-section-title`}>
              {selectedBoardRow?.username ?? selectedTotals?.username ?? 'Player'}
            </span>
            <div className={arena ? 'arena-switch mbp-close-wrap' : 'mbp-keys'}>
              <button
                type="button"
                className={arena ? 'mbp-key' : `${styles.playerClose} sc-ink--blue`}
                onClick={() => setSelectedUserId(null)}
                aria-label="Close Player Payout"
              >
                Close
              </button>
            </div>
          </div>
          <div className={`${styles.rows} mbp-rows`}>
            <div className={rowCls(styles.figure)}>
              <span className={arena ? 'mbp-label' : 'sc-label sc-ink--blue'}>Bounties Won</span>
              <span className={`${styles.figureValue}${painted('sc-ink--silver')} mbp-value`}>
                {selectedBounties.toLocaleString('en-US')}
              </span>
            </div>
            <div className={rowCls(styles.figure)}>
              <span className={arena ? 'mbp-label' : 'sc-label sc-ink--blue'}>Bounty Earnings</span>
              <span className={`${styles.figureValue}${painted('sc-ink--silver')} mbp-value`}>
                {formatCents(selectedEarnings, unitCents)}
              </span>
            </div>
            <div className={rowCls(styles.figure)}>
              <span className={arena ? 'mbp-label' : 'sc-label sc-ink--blue'}>Largest Bounty</span>
              <span className={`${styles.figureValue}${painted('sc-ink--silver')} mbp-value`}>
                {formatCents(selectedTotals?.largestCents ?? 0, unitCents)}
              </span>
            </div>
            {isCompleted && (
              <>
                <div className={rowCls(styles.figure)}>
                  <span className={arena ? 'mbp-label' : 'sc-label sc-ink--blue'}>
                    Final Position
                  </span>
                  <span className={`${styles.figureValue}${painted('sc-ink--silver')} mbp-value`}>
                    {payoutMessage
                      ? payoutMessage
                      : playerPayout?.position
                        ? `#${playerPayout.position}`
                        : 'Not Finished'}
                  </span>
                </div>
                <div className={rowCls(styles.figure)}>
                  <span className={arena ? 'mbp-label' : 'sc-label sc-ink--blue'}>
                    Tournament Prize
                  </span>
                  <span className={`${styles.figureValue}${painted('sc-ink--silver')} mbp-value`}>
                    {payoutMessage ? payoutMessage : formatCents(playerPrizeCents, unitCents)}
                  </span>
                </div>
              </>
            )}
            <div className={rowCls(styles.figure)}>
              <span className={arena ? 'mbp-label' : 'sc-label sc-ink--blue'}>Total Payout</span>
              <span className={`${styles.figureValue}${painted('sc-ink--gold')} mbp-gold`}>
                {payoutMessage
                  ? payoutMessage
                  : formatCents(playerPrizeCents + selectedEarnings, unitCents)}
              </span>
            </div>
          </div>
        </div>
      )}
    </Frame>
  );
}

export { MysteryBountyPanel };
