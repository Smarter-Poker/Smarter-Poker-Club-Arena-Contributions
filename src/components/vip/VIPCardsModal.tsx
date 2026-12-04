/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  VIP INFO MODAL — What The Membership Includes
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Simplified modal showing:
 * - What a VIP gets, and what a non-VIP pays for it
 * - Current status
 * - Diamond pricing for non-VIP users
 */

import React, { useState, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import {
  VIP_MONTHLY_ALLOWANCES,
  FEATURE_PRICING,
  isPurchasable,
  loadFeaturePricing,
} from '../../services/VIPService';
import type { VipStatus } from '../../utils/vipStatus';
import { SpadeConsole, type ConsoleInk } from '../console/SpadeConsole';
import { appNavigate } from '../../lib/routerBridge';
import {
  VIP_MEMBERSHIP_PURCHASE_PATH,
  useVipIntroEligibility,
  vipMembershipPurchaseHref,
} from '../../hooks/useVipIntroEligibility';
import './VIPCardsModal.css';

interface VIPInfoModalProps {
  isOpen: boolean;
  onClose: () => void;
  vipStatus: VipStatus;
}

/**
 * EVERY ROW IS A PROMISE, SO EVERY ROW IS ENFORCED SOMEWHERE.
 *
 * Three rows were removed on 2026-09-05 because nothing implemented them:
 *
 *   "Available Themes: 3"          nothing reads it; Table Studio sells themes
 *                                  one at a time and does not meter a VIP.
 *   "Club Creation Limit: 3"       The club membership cap is the same for
 *                                  everyone and the server owns the number;
 *                                  fn_get_club_creation_eligibility is the
 *                                  preflight that reports it. Not a VIP
 *                                  benefit, and not the number 3.
 *   "Score Leaderboard Boost: 6%"  LeaderboardService applies no boost at all.
 */
const FEATURES = [
  {
    key: 'rabbit_hunt',
    label: 'Rabbit Hunts',
    vipValue: `${VIP_MONTHLY_ALLOWANCES.rabbitHunts} / Mo`,
    lifetimeValue: 'Unlimited',
  },
  /* The Smarter HUD (2026-12-03): the engine decides who sees it (active VIP), and it is not sold per
     use, so it has no Diamond price row. */
  {
    key: 'smarter_hud',
    label: 'Smarter HUD',
    vipFree: true,
    lifetimeValue: 'Included',
  },
  {
    key: 'show_stack_bb',
    label: 'Show Stack In BBs',
    vipFree: true,
    lifetimeValue: 'Included',
  },
  {
    key: 'offline_protection',
    label: 'Offline Protection',
    vipFree: true,
    lifetimeValue: 'Included',
  },
  {
    key: 'auto_time_bank',
    label: 'Auto Time Bank',
    vipFree: true,
    lifetimeValue: 'Included',
  },
  {
    key: 'time_bank_seconds',
    label: 'Free Time Bank',
    vipValue: `${VIP_MONTHLY_ALLOWANCES.timeBankSeconds}s / Mo`,
    lifetimeValue: 'Unlimited Standard 20-Second Activations',
  },
  {
    key: 'emoji_pack',
    label: 'Free Emojis',
    vipValue: `${VIP_MONTHLY_ALLOWANCES.emojis.toLocaleString()} / Mo`,
    lifetimeValue: 'All Digital Packs',
  },
  {
    key: 'tag_pack',
    label: 'Player Tags',
    vipValue: `${VIP_MONTHLY_ALLOWANCES.tags.toLocaleString()} / Mo`,
    lifetimeValue: 'All Digital Packs',
  },
  {
    key: 'throwable',
    label: 'All Throwables',
    vipValue: `${VIP_MONTHLY_ALLOWANCES.throwables.toLocaleString()} / Mo`,
    lifetimeValue: 'Unlimited',
  },
] as const;

export function VIPCardsModal({ isOpen, onClose, vipStatus }: VIPInfoModalProps) {
  const isVIP = vipStatus !== 'none';
  const isLifetime = vipStatus === 'lifetime';
  /* The first-month price a non-member is deciding on, from the server. No
     answer prints no price (src/hooks/useVipIntroEligibility.ts). */
  const vipIntro = useVipIntroEligibility(isOpen && !isVIP);
  const [visibleItems, setVisibleItems] = useState<Set<number>>(new Set());
  const staggerTimersRef = useRef<ReturnType<typeof setTimeout>[]>([]);
  const dialogRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  /**
   * Bumped once the server's own price table has been read, purely to re-render
   * with whatever it said. THIS TABLE IS A PRICE LIST AND IT MUST BE TRUE:
   * on 2026-08-25 it printed "0/session" and "Free" for two features that the
   * server charges 5 and 10 diamonds for. loadFeaturePricing patches
   * FEATURE_PRICING in place and reports the drift; without this state bump the
   * patch would land after render and the stale number would stay on screen.
   */
  const [pricingRevision, setPricingRevision] = useState(0);

  // Cleanup stagger timers on unmount
  useEffect(() => {
    return () => {
      staggerTimersRef.current.forEach((t) => clearTimeout(t));
    };
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    let alive = true;
    // Never rejects: it falls back to the cached table and reports the failure.
    loadFeaturePricing().then(() => {
      if (alive) setPricingRevision((n) => n + 1);
    });
    return () => {
      alive = false;
    };
  }, [isOpen]);

  useEffect(() => {
    if (isOpen) {
      staggerTimersRef.current.forEach((t) => clearTimeout(t));
      staggerTimersRef.current = FEATURES.map((_, i) =>
        setTimeout(() => setVisibleItems((prev) => new Set(prev).add(i)), i * 60)
      );
    }
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return undefined;

    const previousFocus = document.activeElement as HTMLElement | null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const focusable = () =>
      Array.from(
        dialogRef.current?.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], input:not([disabled]):not([tabindex="-1"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
        ) ?? []
      );
    const focusFrame = window.requestAnimationFrame(() => {
      (focusable()[0] ?? dialogRef.current)?.focus();
    });

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onCloseRef.current();
        return;
      }
      if (event.key !== 'Tab') return;

      const controls = focusable();
      if (controls.length === 0) {
        event.preventDefault();
        dialogRef.current?.focus();
        return;
      }

      const first = controls[0];
      const last = controls[controls.length - 1];
      const active = document.activeElement;
      if (event.shiftKey && (active === first || !dialogRef.current?.contains(active))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (active === last || !dialogRef.current?.contains(active))) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', onKeyDown);
    return () => {
      window.cancelAnimationFrame(focusFrame);
      document.removeEventListener('keydown', onKeyDown);
      document.body.style.overflow = previousOverflow;
      previousFocus?.focus();
    };
  }, [isOpen]);

  if (!isOpen) return null;

  const pill = isLifetime ? 'Lifetime' : isVIP ? 'Active' : 'Pay Per Use';
  const pillInk: ConsoleInk = isLifetime ? 'gold' : 'blue';

  /* ONE CONSOLE, ONE CREST (#ClubArenaConsole). The chassis is the spade
     master wearing the VIP crest; every word on it is printed on the black
     glass in the master's own inks. A member sees a page of content and one
     way out, so the foot is the flat cap and CLOSE is a lit word. A
     non-member sees a message and two actions, so the foot carries the two
     painted plates: Close on steel, Join on the blue glass. */
  return createPortal(
    <div className="vip-modal-overlay" onClick={onClose}>
      <div
        ref={dialogRef}
        className="vipc"
        role="dialog"
        aria-modal="true"
        aria-labelledby="vip-modal-title"
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
      >
        <SpadeConsole
          onClose={onClose}
          crest="vip"
          eyebrow="Club Arena Membership"
          title={isLifetime ? 'Lifetime VIP' : 'VIP'}
          titleId="vip-modal-title"
          pill={pill}
          pillInk={pillInk}
          foot="foot"
          className="vipc__console"
        >
          {/* Status */}
          {isVIP ? (
            <div className="vipc__status">
              <p className={`vipc__status-line sc-ink--${isLifetime ? 'gold' : 'blue'}`}>
                {isLifetime ? 'Lifetime Membership Active' : 'Membership Active'}
              </p>
              <p className="sc-copy sc-copy--center">
                {isLifetime
                  ? 'Unlimited Digital Club Arena Benefits Active'
                  : 'Included With Club Arena Membership'}
              </p>
            </div>
          ) : (
            <div className="vipc__status">
              <p className="vipc__status-line sc-ink--silver">Pay Per Feature</p>
              <p className="sc-copy sc-copy--center">Or Join Club Arena For A Membership</p>
              {/* The price a non-member decides on is its own line, never run
                  on from the sentence above. */}
              {vipIntro.priceLine && (
                <p className="sc-copy sc-copy--center sc-ink--gold">{vipIntro.priceLine}</p>
              )}
              {vipIntro.reasonLine && (
                <p className="sc-copy sc-copy--center">{vipIntro.reasonLine}</p>
              )}
            </div>
          )}

          {/* Features: rows on the glass, an engraved rule between each. */}
          <div className="vipc__table" role="table" aria-label="VIP Features">
            <div className="vipc__row vipc__row--head" role="row">
              <span className="sc-label sc-ink--blue" role="columnheader">
                Feature
              </span>
              <span className="sc-label sc-ink--blue vipc__cell--end" role="columnheader">
                VIP
              </span>
              <span className="sc-label sc-ink--blue vipc__cell--end" role="columnheader">
                Diamonds
              </span>
            </div>
            {FEATURES.map((feature, i) => {
              const pricing = FEATURE_PRICING[feature.key as keyof typeof FEATURE_PRICING];
              const vipFree = 'vipFree' in feature && feature.vipFree;
              const vipValue = 'vipValue' in feature ? feature.vipValue : null;
              const lifetimeValue = feature.lifetimeValue;
              /**
               * A price is a promise. Print one only for something the server
               * has a price row for; otherwise say so. `auto_time_bank` was
               * advertised at 5 diamonds while fn_purchase_feature answered
               * "unknown feature" for it, so the row quoted a charge that
               * could never be made.
               */
              const sellable = isPurchasable(feature.key);
              return (
                <div
                  key={feature.key}
                  role="row"
                  className="vipc__row"
                  style={{
                    opacity: visibleItems.has(i) ? 1 : 0,
                    transform: visibleItems.has(i) ? 'translateY(0)' : 'translateY(8px)',
                    transition: 'all 0.35s cubic-bezier(0.175, 0.885, 0.32, 1.275)',
                  }}
                >
                  <span className="vipc__feature sc-ink--silver" role="cell">
                    {feature.label}
                  </span>
                  <span
                    className={`vipc__value vipc__cell--end ${isLifetime ? 'sc-ink--gold' : 'sc-ink--blue'}`}
                    role="cell"
                  >
                    {isLifetime ? lifetimeValue : vipFree ? 'Free' : vipValue || ''}
                  </span>
                  <span
                    className="vipc__value vipc__cell--end sc-ink--muted"
                    role="cell"
                    data-pricing-revision={pricingRevision}
                  >
                    {!pricing
                      ? '-'
                      : !sellable
                        ? 'Not For Sale'
                        : `${pricing.cost.toLocaleString()} / ${pricing.usageType
                            .split('_')
                            .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
                            .join(' ')}`}
                  </span>
                </div>
              );
            })}
          </div>

          {isLifetime && (
            <section className="vipc__collection" aria-label="Lifetime Digital Collection">
              <strong className="sc-label sc-ink--gold">Lifetime Digital Collection</strong>
              <span className="sc-copy">All Cataloged Table Skins And Backgrounds</span>
              <span className="sc-copy">All Cataloged Card Backs And Dealer Buttons</span>
              <span className="sc-copy">All VIP Avatars, Frames, And Auras</span>
            </section>
          )}

          <div className="vipc__actions">
            <button
              type="button"
              className="vipc-word sc-ink--silver"
              onClick={onClose}
              aria-label="Close VIP Benefits"
            >
              Close
            </button>
            {!isVIP && (
              <a
                href={vipMembershipPurchaseHref()}
                className="vipc-word sc-ink--white"
                onClick={(event) => {
                  /* One tap to the membership tab with Monthly in view, routed
                     in-app so the native build keeps its own storefront. */
                  event.preventDefault();
                  onClose();
                  appNavigate(VIP_MEMBERSHIP_PURCHASE_PATH);
                }}
              >
                Get VIP Membership
              </a>
            )}
          </div>
        </SpadeConsole>
      </div>
    </div>,
    document.body
  );
}

export default VIPCardsModal;
