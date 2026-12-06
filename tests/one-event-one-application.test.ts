/**
 * ONE EVENT, ONE APPLICATION - AND A MESSAGE NEVER ARRIVES BEFORE THE STATE
 * THAT GIVES IT MEANING (2026-09-09).
 *
 * Two classes, one sweep, because they produce the same symptom: something a
 * player sees or is charged happens a number of times that is not one.
 *
 *   COUNTED TWICE. `handsPlayedRef` had two unconditional writers - the
 *   dealtIn-gated HAND_COMPLETED subscriber and a second, ungated increment
 *   on the hand-number effect - so every session reported double the hands
 *   and HALF the VPIP (its numerator is latched once per hand; its
 *   denominator was not). The jackpot fanfare played again on every reconnect
 *   inside the 60s replay window. The deal swish played on every hole-card
 *   re-push. An idempotency key was minted per ATTEMPT rather than per
 *   purchase in four places, which is a double charge on the one case a key
 *   exists for.
 *
 *   ARRIVED TOO EARLY. The showdown hold counted `showCards` from a snapshot
 *   the engine deliberately sends AFTER the event, so it was always 2 and the
 *   felt reset up to 800ms before the engine finished announcing. TURN_CHANGE
 *   - the frame that lands LAST - wrote the acting seat with none of the
 *   fence the snapshot beside it uses. The snapshot effect depended on a
 *   field it writes, so a resync re-applied the pre-gap snapshot over the
 *   recovery. Deferred chip flights closed over the seat ring as it stood
 *   seconds earlier, before the hero's own seat was known.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { sliceBlockAfter, sliceEnclosingBlock } from './helpers/sourceWindow';

const read = (p: string) => readFileSync(resolve(__dirname, '..', p), 'utf8');
const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '');
const PAGE = read('src/pages/TablePage.tsx');

describe('a hand is counted once', () => {
  it('TablePage no longer increments the session hand counters itself', () => {
    // useTableSession owns them, off HAND_COMPLETED, dealtIn-gated.
    expect(strip(PAGE)).not.toMatch(/handsPlayedRef\.current\+\+/);
    expect(strip(PAGE)).not.toMatch(/handsWonRef\.current\+\+/);
    const hook = strip(read('src/hooks/useTableSession.ts'));
    expect(hook).toMatch(/handsPlayedRef\.current \+= 1/);
  });

  it('a pot is added to the hero outcome once, inside the hand fence', () => {
    const arm = sliceEnclosingBlock(PAGE, 'heroHandOutcomeRef.current.won = true;', 0, 2);
    expect(arm).toMatch(/heroPotsCountedRef\.current\.has\(potKey\)/);
    expect(arm).toMatch(/heroHandOutcomeRef\.current\.handNumber === liveHandNumber/);
    // and the fence itself reads the hand number the EVENT carries
    expect(PAGE).toMatch(/const eventHandNumber = Number\(\(evt\.data as any\)\.hand_number\)/);
  });
});

describe('a cue plays once per thing that happened', () => {
  it('the jackpot fanfare is gated by the hit identity, like every other BBJ arm', () => {
    const at = PAGE.indexOf("case 'BBJ_HIT': {");
    expect(at).toBeGreaterThan(-1);
    const arm = PAGE.slice(at, PAGE.indexOf("case 'BBJ_PAYOUT_COMPLETE'", at));
    expect(arm).toMatch(/shouldAnnounceBbjHit\(/);
    expect(arm).toMatch(/kind: 'celebration'/);
    // The retained `bbj_hit` frame is redelivered on every connect.
    expect(arm).toMatch(/if \(announceHit\) \{/);
  });

  it('the deal swish plays for a deal, not for a re-push of the same cards', () => {
    expect(PAGE).toMatch(/heroDealSoundHandRef\.current !== dealtHandNumber/);
  });

  it('the ante flight does not stack a second chip click on the blinds', () => {
    const at = PAGE.indexOf("case 'ANTES_POSTED': {");
    expect(at).toBeGreaterThan(-1);
    const arm = PAGE.slice(at, PAGE.indexOf("case 'TURN_CHANGE'", at));
    expect(arm).not.toMatch(/soundService\.playChips\(\)/);
  });
});

describe('a money key identifies the purchase, not the attempt', () => {
  it('the auto top-up discriminates on the hand, never on a recomputed float', () => {
    expect(PAGE).toMatch(/autoTopUpKeyRef\.current\.hand !== topUpHand/);
    expect(PAGE).not.toMatch(/autoTopUpKeyRef\.current\.amount !== topUpAmount/);
  });

  it('the VIP purchase holds its key across an ambiguous failure', () => {
    const src = strip(read('src/pages/marketplace/MembershipTab.tsx'));
    expect(src).toContain("marketplacePurchaseScope(userId, 'vip-diamonds', planKey)");
    expect(src).toContain('readMarketplacePurchaseIntent(purchaseScope, payloadKey)');
    expect(src).toContain('readOrCreateMarketplacePurchaseIntent(purchaseScope, payloadKey)');
    expect(src).toContain('priceDiamonds: currentPlan.priceDiamonds');
    expect(src).toContain('isVerifiedVipPurchasePrecommitRefusal(err, {');
    expect(src).toContain('verifiedVipDiamondPurchaseReceipt(');
    expect(src).not.toContain('intentKeyRef');
    expect(src).not.toContain('intentPlanRef');
  });

  it('both Card checkout rails persist an exact offer identity across reloads', () => {
    const membership = strip(read('src/pages/marketplace/MembershipTab.tsx'));
    const diamonds = strip(read('src/pages/marketplace/DiamondsTab.tsx'));
    for (const src of [membership, diamonds]) {
      expect(src).toContain('readOrCreateMarketplacePurchaseIntent(');
      expect(src).toContain('purchaseIntent.requestId');
      expect(src).toContain('isVerifiedCheckoutPrecommitRefusal(err)');
    }
    expect(membership).toContain("marketplacePurchaseScope(userId, 'vip-card', currentPlan.id)");
    expect(membership).toContain('priceUsd: currentPlan.priceUsd');
    expect(membership).toContain('priceDiamonds: currentPlan.priceDiamonds');
    expect(diamonds).toContain("'diamond-package-card'");
    expect(diamonds).toContain('priceCents: currentPackage.priceCents');
    expect(diamonds).toContain('diamonds: currentPackage.diamonds');
    expect(diamonds).toContain('bonus: currentPackage.bonus');
    expect(diamonds).not.toContain('checkoutKeyRef');
  });

  it('the store purchase rotates only a terminal refusal or an explicit pre-commit price conflict', () => {
    const src = strip(read('src/pages/marketplace/StoreTab.tsx'));
    expect(src).toContain('const definitiveRefusal = apiError.definitive === true;');
    expect(src).toMatch(/if \(definitiveRefusal\) \{/);
    expect(src).toContain(
      'clearSessionPurchaseRequestIfMatches(purchaseScope, purchaseIntent.requestId)'
    );
    expect(src).toMatch(/apiError\.status === 409 && apiError\.data\?\.reason === 'price_changed'/);
    const priceChanged = sliceEnclosingBlock(
      src,
      "apiError.status === 409 && apiError.data?.reason === 'price_changed'"
    );
    expect(priceChanged).toContain('clearSessionPurchaseRequestIfMatches(');
    expect(priceChanged).toMatch(/if \(isCurrentOperation\(\)\) \{/);
    expect(priceChanged).toMatch(/closeBuy\(\);\s*onCatalogStale\(\);/);
    // A generic/ambiguous 409 does not satisfy either branch, so its key is
    // retained and the server can replay a possibly committed debit.
    expect(src).not.toMatch(/apiError\.status === 409\)\s*\{\s*purchaseKeyRef\.current/);
  });

  it('all three transports say which refusals are terminal, with the same list', () => {
    for (const f of [
      'src/services/UnionApiService.ts',
      'src/services/clubArenaApi.ts',
      'src/pages/marketplace/marketplaceShared.ts',
    ]) {
      expect(read(f), f).toMatch(/\[400, 401, 403, 404, 405, 422\]\.includes\(/);
    }
  });

  it('the agent dashboard sends an op id, scoped to the action AND the request', () => {
    const src = strip(read('src/pages/AgentDashboardPage.tsx'));
    expect(src).toContain('key: `${row.id}:approve`');
    expect(src).toContain('key: `${row.id}:reject`');
    expect(src).toMatch(/targetId:\s*row\.id,\s*kind:\s*'cashout_approve'/);
    expect(src).toMatch(/targetId:\s*row\.id,\s*kind:\s*'cashout_decline'/);
    const decision = sliceBlockAfter(src, 'const processCashout = async');
    expect(decision).toMatch(
      /decisions\.get\(\s*`\$\{cashout\.id\}:\$\{action\}`,\s*action\s*===\s*'approve'\s*\?\s*'cashout_approve'\s*:\s*'cashout_decline'\s*,?\s*\)/
    );
    expect(decision).toContain('start = captureCashoutStart(prepared)');
    expect(decision).toContain('await recoverCashoutOperation(start)');
    expect(decision).toContain('await runCashoutOperation(start)');
    expect(decision).not.toMatch(/randomUUID|newOpId|supabase\.rpc/);
    // The shared durable identity includes both the request and the action,
    // along with the account/club/amount/note; it is not minted per attempt.
    const preparation = sliceBlockAfter(
      read('src/services/AgentWalletIntent.ts'),
      'export async function prepareAgentCashoutOperation('
    );
    expect(preparation).toMatch(
      /intent\.userId,\s*intent\.clubId,\s*intent\.targetId,\s*intent\.kind/
    );
    expect(preparation).toContain('cashoutGenerations.prepare(hash, repeatable, isCurrent)');
  });

  it('spin activation takes the key from its caller', () => {
    expect(strip(read('src/services/SpinActivationService.ts'))).toMatch(
      /'X-Idempotency-Key': idempotencyKey \|\| uuid\(\)/
    );
  });
});

describe('a frame is read against the state that belongs to it', () => {
  it('the showdown hold counts the hands the EVENT reports', () => {
    expect(PAGE).toMatch(/hands: Math\.max\(2, sdResultsForCount\.length\)/);
    expect(strip(PAGE)).not.toMatch(/filter\(\(p\) => p && p\.showCards\)\.length/);
  });

  it('TURN_CHANGE carries the same fence the snapshot uses', () => {
    // 2026-10-04: the handler's inline copy of the fence became one rule in
    // src/lib/heroActedFence.ts, asked by the snapshot merge and by this
    // handler alike (the inline copy refused the engine handing the same
    // seat the next street). The pin moved with the mechanism: the handler
    // still consults the fence, for the hero's own seat, before it writes
    // the actor. tests/unit/heroActedFence.test.ts pins the rule itself.
    const arm = sliceBlockAfter(PAGE, "case 'TURN_CHANGE': {");
    expect(arm).toMatch(/judgeTurnChangeAgainstFence\(\s*heroActedFenceRef\.current,/);
    expect(arm).toMatch(/heroSeat: prev\.heroSeat,/);
    expect(arm).toMatch(/if \(!verdict\.accept\) return prev;/);
  });

  it('the snapshot effect does not depend on a field it writes', () => {
    expect(PAGE).toMatch(
      /mapEngineSnapshot\(engineSnapshot, userId, tableStateRef\.current\.maxPlayers\)/
    );
    expect(PAGE).not.toMatch(
      /\}, \[engineSnapshot, USE_ENGINE_WS, userId, tableState\.maxPlayers\]\)/
    );
  });

  it('a deferred chip flight reads the seat ring late', () => {
    expect(PAGE).toMatch(/seatPositionsRef\.current\[post\.seat - 1\]/);
    expect(PAGE).toMatch(/seatPositionsRef\.current\[seatIdx\]/);
  });

  it('a hero-seat read has a fallback for the window before the seat is known', () => {
    expect(PAGE).toMatch(/const resolveHeroSeat = useCallback\(\(\): number =>/);
    expect(PAGE).toMatch(/actionSeat === resolveHeroSeat\(\)/);
  });

  it('a fresh holding is not refused for colliding with the PREVIOUS hand board', () => {
    const src = strip(read('src/lib/tableCardDisplay.ts'));
    // 2026-12-06: widened, not replaced. The 2026-09-09 arm (row newer than the
    // live hand) stays; a board whose own hand is older than the row is the
    // same case seen from the other clock (a-fresh-deal-is-not-judged-by-the-last-board).
    expect(src).toMatch(
      /const boardIsOlder =\s*\(rowHand > 0 && liveHand > 0 && rowHand > liveHand\) \|\|\s*!boardCanJudgeHolding\(rowHand, boardHandNumber\);/
    );
    expect(src).toMatch(/if \(!boardIsOlder && heroCardsCollideWithBoard\(/);
  });

  it('the insurance payout is broadcast, so the stack it lands on moves', () => {
    const src = read('server/src/engine/ServerTableEngineSettlement.ts');
    expect(sliceEnclosingBlock(src, 'applyStackDeltas(insuranceDeltas)')).toMatch(
      /broadcastCurrentState\(\)/
    );
  });
});

describe('what an alert reads has to exist', () => {
  it('the counters an alert rule reads are on the always-on registry', () => {
    const src = read('server/src/observability/engineInstruments.ts');
    for (const c of [
      'showdownHandsTotal',
      'muckedHandsTotal',
      'bbjHitsDetectedTotal',
      'bbjPayoutsPaidTotal',
      'rpcErrorsTotal',
    ]) {
      expect(src, c).toMatch(new RegExp(`export const ${c}[^=]*= alwaysOnRegistry\\.counter\\(`));
    }
    // and they register at zero, or "no jackpot" and "no instrument" read alike
    expect(src).toMatch(/bbjHitsDetectedTotal\.inc\(0\)/);
  });

  it('the hands-dealt SLO reads the series the engine actually publishes', () => {
    const slo = read('infra/monitoring/slo-rules.yml');
    expect(slo).toMatch(/rate\(poker_hands_dealt_total\[5m\]\)/);
    expect(slo).not.toMatch(/rate\(poker_hands_total\[5m\]\)/);
  });

  it('the reconciler now checks that every rule reads a real series', () => {
    const chk = read('scripts/ci/check-alert-rules-match.mjs');
    expect(chk).toMatch(/label\/__name__\/values/);
    expect(chk).toMatch(/RULES THAT READ A SERIES PROMETHEUS HAS NEVER SEEN/);
  });
});
