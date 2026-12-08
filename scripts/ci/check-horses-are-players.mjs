#!/usr/bin/env node
/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  check-horses-are-players — every place a horse is treated differently, on purpose
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Dan, 2026-08-27, BINDING: "HORSES ARE NEVER EVER DISCLUDED BY DESIGN ON
 * ANYTHING! THEY MUST ALWAYS BE TREATED LIKE REAL LIVE PLAYERS!"
 * (World Hub CLAUDE.md section 10.5.)
 *
 * ── WHY A GATE, WHEN THE LAW IS ONE DAY OLD ────────────────────────────────
 *
 * Because its first fix was already inert when it was written.
 *
 * The law removed a horse-only predicate from `fn_nit_evictions` so the fleet
 * could be stood up by the VPIP rule like anybody else, and left a comment
 * saying "fn_nit_check's own sample floor spares a short sample, horses
 * included". But the rule is judged from `ca_hand_facts`, and the engine wrote
 * that table for humans only - so a horse's sample was not short, it was
 * permanently EMPTY, and `0 >= 100` is false. Every horse returned
 * `within_limits` for ever.
 *
 * Proved against production on 2026-08-27 in a rolled-back transaction: with
 * NIT Game demanding a 99% VPIP, the human was evicted on 24.6% over 544 hands
 * and the horse beside them came back `ok: true`. Fixing one end of a rule and
 * assuming the other end agrees is exactly the failure this gate is for.
 *
 * ── WHAT IT DOES ───────────────────────────────────────────────────────────
 *
 * Finds every place the horse flag CHANGES BEHAVIOUR in the client and the
 * engine (`!p.isHorse`, `is_horse === false`) and holds it against the
 * register below.
 *
 * It deliberately does not try to guess which way a given negation cuts:
 * `if (!seated?.is_horse) continue` EXCLUDES horses in one file and SELECTS
 * them in another, and a script that guessed would eventually guess wrong
 * about a rule that decides whether a player is thrown out of a game. So it
 * surfaces every site and asks a person to have written down which it is.
 *
 * The register is the point. Each entry is a claim, in writing, that the
 * difference is one of the two things the law still allows:
 *
 *   IDENTIFICATION   surfacing the flag as data, or the plumbing that creates,
 *                    seats, funds and steers the fleet;
 *   EQUAL OUTCOME    the horse reaches the same place by another road. The
 *                    test is never "did it run the same code", it is "did it
 *                    get the same outcome".
 *
 * A new exclusion, anywhere, fails the build until somebody writes down which
 * of those two it is. That is a deliberately small amount of friction placed
 * exactly where this law gets broken: by an agent adding one more `!isHorse`
 * because it looked tidy.
 *
 * Counts, not line numbers, so ordinary edits above a line do not fail CI.
 *
 * Run:  node scripts/ci/check-horses-are-players.mjs
 */

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, extname, relative, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../../');
const ROOTS = ['src', 'server/src'];
const EXTS = new Set(['.ts', '.tsx']);
const SKIP_DIRS = new Set(['node_modules', 'dist', '_to_delete', '__tests__', 'test-results']);

/**
 * Excluding shapes only. `!!p.is_horse` is a coercion and `isHorse: x` is a
 * field, and neither denies a horse anything, so neither is matched.
 */
const EXCLUDE = [
  /(?<!!)!\s*[\w.?]*\bis_?[Hh]orse\b/, //  !p.isHorse   /  !p.is_horse
  /\bis_?[Hh]orse\s*={2,3}\s*false\b/, //  is_horse === false
  /\bis_?[Hh]orse\s*!={1,2}\s*true\b/, //  isHorse !== true
];

/**
 * THE REGISTER. file -> { allowed, kind, why }
 *
 * `allowed` is how many excluding predicates that file may contain. Raising a
 * number, or adding a file, is the moment to prove the difference is
 * identification or an equal outcome - and to say so here.
 */
const PRESUME_ROSTER =
  'humanUserIds (Dan 2026-10-25, "TAG THEM ALL FROM THE START, UNLESS OTHERWISE PROVEN DIFFERENTLY", PLO only) hands the horse brain the roster of seats a person plays, so presumedAggressorRead can read each PERSON as an aggressive raiser until their own hands prove otherwise. It is IDENTIFICATION passed as data to the brain\'s opponent read: no horse is denied, paid, timed or treated differently by it, and it is recorded as the owner exception in CLAUDE.md 10.5. See docs/changelog/2026-10-25-plo-every-person-is-an-aggressive-raiser-until-proven-otherwise.md.';

const REGISTER = {
  'server/src/engine/HorseTrialHandReceipts.ts': {
    allowed: 1,
    kind: 'IDENTIFICATION',
    why: 'The randomised split trial of one Horse option (2026-12-03, PLO-OWNER lead-14 worker TRIAL) measures how PEOPLE respond to an option, so its receipts are written for hands a person was dealt into, and its outcome is the chips the Horses of the hand won or lost from the node on. The roster read decides which hands are measured and whose chips are summed; no horse is seated, paid, timed or denied anything by it, and every Horse in a hand is in the same arm and decides by the same rule.',
  },
  'server/src/services/StableHand.ts': {
    allowed: 1,
    kind: 'IDENTIFICATION',
    why: 'eligibleHorseBodies (2026-12-01) counts the population the curve takes its share of: the owner set the night cap as 5% of the HORSE population (2026-09-04), so the count keeps the members who are Horses and passes over the people. It is the one count the Stable Hand planner and the fleet seeder now share; before it the planner counted Horses (1,000) and the seeder counted every member (1,177), so the seeder seated Horses the planner stood up again within a minute. No horse is seated, stood, paid or timed by this line: it returns a number. A person is still counted as a body on the host (bodiesOnHostFrom, uniqueLive) and is never refused by the cap. See docs/changelog/2026-12-01-the-fleet-and-the-stable-hand-count-the-same-horses.md.',
  },
  'server/src/engine/HorseHoldemMultiwayOpeningIsPriced.law.test.ts': {
    allowed: 1,
    kind: 'EQUAL OUTCOME',
    why: 'The law of the multiway opening bet price (2026-11-26) flips is_horse on every opponent of a recorded audited node and asserts that the decision and its size are the same, which proves a Horse opponent and a person opponent are priced exactly alike. It is a test: it seats, pays, times and decides nothing for any horse.',
  },
  'server/src/engine/anOmahaFlopPressureCapIsPriced.law.test.ts': {
    allowed: 1,
    kind: 'IDENTIFICATION',
    why: 'The law of omahaFlopPressureCapIsPriced (2026-11-26) checks that the PLO4/PLO5 flop population the option prices with is fitted on PEOPLE\'s play only (owner order 2026-11-26: "the stats need to be used against human players, not horses"): it reads the fit script\'s filter text. The filter chooses whose hands a population statistic is measured from; every bettor, person or Horse, is priced by the same function, and no horse is seated, paid, timed or denied anything by it. It is a test: it decides nothing.',
  },
  'server/src/engine/anOmahaFacingBetPriorIsPeopleMeasured.law.test.ts': {
    allowed: 1,
    kind: 'IDENTIFICATION',
    why: 'The law of omahaFacingBetPriorIsPeopleMeasured (2026-11-26) checks that the generated PLO4/PLO5 facing-bet population is fitted on PEOPLE\'s play only (owner order 2026-11-26: "the stats need to be used against human players, not horses"): it reads the fit script\'s filter text. The filter chooses whose hands a population statistic is measured from; every bettor, person or Horse, is priced by the same function, and no horse is seated, paid, timed or denied anything by it. It is a test: it decides nothing.',
  },
  'server/src/engine/anOmahaFacingBetPriceNeverKeysOnIdentity.law.test.ts': {
    allowed: 1,
    kind: 'EQUAL OUTCOME',
    why: 'The identity law of the PLO4/PLO5 facing-bet price (2026-11-24) flips is_horse on every other seat of a recorded state and asserts that every verdict, EV and receipt is byte-identical, which proves a Horse opponent and a person opponent get exactly the same price. It is a test: it seats, pays, times and decides nothing for any horse.',
  },
  'server/src/benchmark/ReplayOpponentMemory.ts': {
    allowed: 1,
    kind: 'IDENTIFICATION',
    why: 'The offline opponent-memory replay labels each replayed Horse decision by who it faced (people, horse_only or mixed) so a replay result can be reported separately for decisions against people: the owner rule is that Horse-vs-Horse play never proves an improvement against people. It reads the flag as data for a report; it seats, pays, times and decides nothing for any horse, and no engine path imports it.',
  },
  'server/src/benchmark/ReplayTrafficBand.ts': {
    allowed: 2,
    kind: 'IDENTIFICATION',
    why: 'The offline replay labels each replayed Horse decision with the traffic band of the PERSON it faced (top1 / top3 / rest by contribution to the people fit data, or horse when no person is left), so a grade can be split with and without the dominant player. It reads the flag as data for a report; it seats, pays, times and decides nothing for any horse, and no engine path imports it.',
  },
  'server/src/engine/HorseComplaintReplay.ts': {
    allowed: 1,
    kind: 'IDENTIFICATION',
    why:
      PRESUME_ROSTER +
      ' The Phase 5 complaint replay rebuilds a recorded hand offline and passes the same roster the live decision received, so the replayed brain sees the table it saw. It decides nothing about any horse: it only replays and reports.',
  },
  'server/src/benchmark/Plo4PolicyLeague.ts': {
    allowed: 1,
    kind: 'IDENTIFICATION',
    why:
      PRESUME_ROSTER +
      ' The explicit offline human-field profile passes the same roster to the real decision consumer; horse-only populations remain unchanged.',
  },
  'server/src/benchmark/LeagueDecisionState.ts': {
    allowed: 1,
    kind: 'IDENTIFICATION',
    why:
      PRESUME_ROSTER +
      ' The duplicate league builds each Horse decision with the state production hands HorseLogic.decide (ServerTableEngineTurns), so it passes the same roster of seats a person plays. It decides nothing about any horse: it only builds the league decision input (ALeagueDecisionStateIsProductions.law.test.ts).',
  },
  'server/src/benchmark/OmahaAdversarialStress.test.ts': {
    allowed: 1,
    kind: 'IDENTIFICATION',
    why:
      PRESUME_ROSTER +
      ' This regression independently identifies the expected human-field seats and verifies the decision input excludes the hero and all opponent private cards. It excludes no horse from play or results.',
  },
  'server/src/engine/ACommittedStackIsNotFoldedAtAPrice.test-support.ts': {
    allowed: 1,
    kind: 'IDENTIFICATION',
    why:
      PRESUME_ROSTER +
      ' This test support rebuilds the decision-time request for six recorded tournament spots and passes the same roster the live decision received (ServerTableEngineTurns), so the rebuilt brain sees the table it saw. It decides nothing about any horse: it only rebuilds the request for the committed-stack law test.',
  },
  'server/src/services/HorseReplacementBoarding.ts': {
    allowed: 1,
    kind: 'IDENTIFICATION',
    why: 'The explicit original replacement boarding command verifies that the reserved Auth identity still belongs to an eligible horse before generating that horse’s subject session. This prevents the horse-control input device from signing in or joining for a human account. Every admitted horse uses the ordinary player membership transaction, limits and receipt; no horse player benefit or evidence is excluded.',
  },
  'server/src/services/HorseOnboarding.ts': {
    allowed: 1,
    kind: 'IDENTIFICATION',
    why: 'The original reserved replacement signup checks whether its own profile is already a horse. A false flag continues the normal onboarding conversion; a true flag resumes completion while preserving that horse’s learned brain and social identity. This identifies partial versus completed onboarding, never excludes a horse from play, evidence, earnings or a player feature.',
  },
  'server/src/engine/ServerTableEngineBase.ts': {
    allowed: 1,
    kind: 'EQUAL OUTCOME',
    why: 'humansSeated() drives the DEPLOY DRAIN gate: a server push restarts engines and voids the hand in flight. Chips are preserved either way, so nothing is taken from the horse; and because this platform is horse-heavy, counting horses here would mean no deploy could ever drain, which is an outage, not equal treatment. Raised for Dan in the 2026-08-27 audit.',
  },
  'server/src/engine/ServerTableEngineDealing.ts': {
    allowed: 4,
    kind: 'IDENTIFICATION',
    why: [
      "ALL FOUR leave the horse on its own input device (the law's second sanctioned exemption) or on the recovery path that serves it at least as well, and in each the horse ends up BETTER served than a human rather than worse.",
      '',
      "(0) the V48 voluntary straddle round - `if (!seated?.is_horse) continue`. A human enrolls in the voluntary straddle by clicking the table setting, which reaches toggleAutoStraddle through the seating route. A horse has no browser, so the engine supplies the same click from its persona before the straddle round. The loop only ever calls toggleAutoStraddle FOR A HORSE; a human's own enrollment is never read, written or overridden by it. Removing the guard would have the engine overwriting every human's straddle setting every hand, which is the actual bug this line prevents.",
      '',
      '(1) anyBustedPlayerCanAffordARebuy - `const humans = busted.filter(p => !p.is_horse)`. This decides whether the felt holds five seconds for a bust, and it decides it by reading club_members.chip_balance. A horse HAS no member wallet: it is funded from the club treasury through autoRebuyHorse/fn_horse_fund_from_treasury. Asking the wrong ledger about a horse would answer "cannot afford" and DENY it the pause. So the horse is asked its own question first, immediately above, and any horse below its two-rebuy stop-loss returns true - the pause is granted before a single wallet is read. A horse can therefore only ever gain a pause from this branch, never lose one.',
      '',
      '(2) standUpBustedCashPlayers - `const seated = this.seatedPlayers.filter(p => p.user_id && !p.is_horse)`. Busted horses are removed by recoverBustedSeatedHorses(), which runs on the SAME tick a few lines above this and is strictly more generous: it retries a treasury rebuy every 30s and only stands the horse up at stop-loss or on an empty treasury. Including horses here would let this sweep remove a horse DURING that 30s throttle, before its next funding attempt - taking a rebuy away that a human in the same position would have kept. The exclusion is what makes the two equal; removing it would be the bug.',
      '',
      "(3) offerCashBustWindows - `const humans = busted.filter(p => p.user_id && !p.is_horse)` (2026-11-11). It judges a human's member wallet at the bust and sends the rebuy sheet its 20 second deadline, arming that deadline's expiry. A horse has no member wallet and no sheet, and it answers at the bust through recoverBustedSeatedHorses exactly as branch (2) describes. Judging it here would arm a 20 second expiry that releases the horse through a path built for a human who never clicked, taking away the treasury rebuy that recovery would have made. The horse is still counted in the table pause, through branch (1), on the same answer as before.",
      '',
      'None of these branches withholds anything a human receives. (1) and (2) were added 2026-08-28 with the busted-seat release (Dan: "make sure that the user gets removed from the table as soon as they have no chips"), which until then existed for horses and not for humans at all.',
    ].join('\n'),
  },
  'server/src/lightning/LightningBankTheWin.ts': {
    allowed: 1,
    kind: 'IDENTIFICATION',
    why: 'Bank the win on Lightning (owner 2026-11-10): picks the horses whose committed pool hand put them at their 4-6x line, one orbit after a big pot and due for the big blind, and stands them up through the ordinary Leave door a person uses (hit-and-run included). The same fleet steering the Classic settlement step does; it denies a horse nothing.',
  },
  'server/src/engine/ServerTableEngineSettlement.ts': {
    allowed: 2,
    kind: 'IDENTIFICATION',
    why: "Horse cash-out plumbing: picks the horses that have hit their deterministic stack target and stands them up on their big blind. Fleet steering, and it denies a horse nothing. And the PLO5 horse top-up step (Dan 2026-10-24, 30% Auto Top Up / 70% add-on): it selects the horses because a human refills through their own Auto Top Up switch or Add Chips button in the client; this is the horse's input device for the same two features, paid from its own wallet like a human's. It gives a horse what a human has, and denies it nothing.",
  },
  'server/src/handlers/faultInjection.ts': {
    allowed: 1,
    kind: 'EQUAL OUTCOME',
    why: 'Refuses a chaos DRILL on any table with a real person at it. Drills are deliberate damage; declining to inflict it on humans is not a benefit withheld from horses.',
  },
  'server/src/lightning/LightningHandHost.ts': {
    allowed: 5,
    kind: 'IDENTIFICATION',
    why: [
      'Sets has_human on the Lightning hand_history row exactly as services/supabase/handHistory.ts does for a physical hand, so sp_prune_hand_history applies the same retention rule. Storage policy only: the horse is matched, dealt, timed and settled identically.',
      "clientControls() (2026-10-22) answers false for a non-horse participant: it only decides WHO supplies a horse's input, the brain or the account's own authenticated client (the Lightning pilot witnesses). A horse whose client controls its seat gets exactly the human clock, time bank, timeout and decision announcement; nothing is withheld. See docs/changelog/2026-10-22-a-horse-accounts-own-client-drives-its-seat.md.",
      "offerHorseEarlyLooks() (Dan 2026-10-24, \"HORSES SHOULD FOLD RIGHT AWAY IF THEY WERE ALREADY FOLDING\") skips a non-horse participant because it is the horse INPUT DEVICE pressing Lightning Fold: a person presses the same fast_fold door with their own button, and the horse's press goes through that identical door (handlePlayerAction 'fast_fold', foldAvailable, the operator switch). Nothing is withheld from either. See docs/changelog/2026-10-24-lightning-horses-four-games-and-fast-fold.md.",
      `Both decideLightningHorse calls (two filters): ${PRESUME_ROSTER}`,
    ].join('\n'),
  },
  'server/src/engine/ServerTableEngineHandEvents.ts': {
    allowed: 1,
    kind: 'IDENTIFICATION',
    why: 'Only a Horse seat has a private Horse decision receipt. Human and Horse seats continue through the same turn clock and action handling.',
  },
  'server/src/engine/ServerTableEngineTurns.ts': {
    allowed: 4,
    kind: 'IDENTIFICATION',
    why:
      "The horse decision's gameState.humanUserIds: " +
      PRESUME_ROSTER +
      "\nTwo are the horse INPUT DEVICE (2026-10-22): yieldHorseTurnToOwnClient and releaseOwnClientControl return early for a non-horse seat because they only cancel or resume the brain's decision for a horse account whose own authenticated client took or released its seat. A human seat has no brain decision to cancel or resume. The horse driven by its own client gets the same human clock, time bank and timeout as anybody else. See docs/changelog/2026-10-22-a-horse-accounts-own-client-drives-its-seat.md." +
      "\nThe fourth is noteHorseTurnResolvedWithoutDecision (2026-11-05): a RECEIPT, not a rule. The engine forces the same check or fold at a horse seat and a human seat, through the same forceResolveSeat; the horse seat additionally fires horse_turn_resolved_without_decision because Dan's order requires every horse turn to be decided by the brain, and a human timing out is a person away from the keyboard, not a defect. See docs/changelog/2026-11-05-a-clock-expiry-belongs-to-its-turn.md.",
  },
  'server/src/services/supabase/handHistory.ts': {
    allowed: 1,
    kind: 'IDENTIFICATION',
    why: 'Sets has_human, which sp_prune_hand_history reads to spare human hands from the 7 day purge. Retention is a STORAGE policy, and the law explicitly leaves that knob to Dan rather than to an agent: hand_history is 3.6 GB over 1.57M hands and grows ~221k hands a day.',
  },
  'server/src/engine/ServerTableEngineRunout.ts': {
    allowed: 3,
    kind: 'IDENTIFICATION',
    why: [
      "Two Horse input-device paths select horses: scheduling a horse's pineapple discard and its insurance response. Both hand a horse a feature it would otherwise sit out of.",
      'The third predicate, in pineappleDiscardJournalContext, identifies the matching seated Horse before attaching private Horse decision/execution evidence. A human forced-runout discard still uses the same request and controller commit with null Horse journal context; observePineappleDiscardAcceptance then skips only Horse attribution, not the discard. This prevents human actions from being mislabeled as Horse evidence and changes no player entitlement or outcome.',
      'PineappleDiscardJournalContext.test.ts retains the actual-controller mixed Horse/human forced-runout case (both discard, only the Horse gets a private receipt) and the human-context preparation control.',
    ].join('\n'),
  },
  'server/src/services/HorseTableGestures.ts': {
    allowed: 1,
    kind: 'IDENTIFICATION',
    why: 'The annoy needle picks its TARGET from the people at the table, on the owner\u2019s own words (Dan 2026-11-11: "OR JUST TO ANNOY A PLAYER" - the point is a person\u2019s reaction, and a needle thrown horse-to-horse at a railed table spends the throw budget on nobody). It identifies the audience, not a beneficiary: no horse is denied anything by not being pelted, horses remain full targets of the won/lost/all-in throws exactly like any player, and every horse is equally eligible to BE the thrower.',
  },
  'server/src/services/HorseHandReview.ts': {
    allowed: 2,
    kind: 'IDENTIFICATION',
    why: 'Horse-ONLY again: writes the per-hand leak review rows for the fleet, and (2026-09-05) touches ca_horse_fleet_state - a table that has a row per horse and none per human - with the settlement time. Horses get MORE here than humans do, not less.',
  },
  'server/src/engine/aPloFacingBetPriorTableNamesItsPeopleFit.law.test.ts': {
    allowed: 1,
    kind: 'IDENTIFICATION',
    why: "The law that every PLO facing-bet bluff/fold prior table names its fit (2026-11-26) checks that a fitted population table's generator measures PEOPLE's play only (owner order 2026-11-26: \"the stats need to be used against human players, not horses\"): one fixture line is a generator's filter text, a string the law reads, not code that runs. It chooses whose hands a statistic is measured from; every bettor, person or Horse, is priced by the same function, and no horse is seated, paid, timed or denied anything by it. It is a test: it decides nothing.",
  },
};

function walk(dir, acc = []) {
  for (const entry of readdirSync(dir)) {
    if (SKIP_DIRS.has(entry)) continue;
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) walk(full, acc);
    else if (EXTS.has(extname(entry))) acc.push(full);
  }
  return acc;
}

const found = {}; // file -> [{ line, text }]

for (const r of ROOTS) {
  let files = [];
  try {
    files = walk(join(ROOT, r));
  } catch {
    continue; // a root that does not exist in this checkout
  }
  for (const file of files) {
    const rel = relative(ROOT, file);
    const lines = readFileSync(file, 'utf8').split('\n');
    lines.forEach((line, idx) => {
      const t = line.trim();
      if (t.startsWith('*') || t.startsWith('//') || t.startsWith('/*')) return; // comments never run
      if (EXCLUDE.some((re) => re.test(line))) {
        (found[rel] ||= []).push({ line: idx + 1, text: t.slice(0, 110) });
      }
    });
  }
}

const problems = [];

for (const [file, hits] of Object.entries(found)) {
  const entry = REGISTER[file];
  if (!entry) {
    problems.push({
      file,
      kind: 'UNREGISTERED',
      hits,
      msg: 'excludes horses and is not in the register',
    });
  } else if (hits.length > entry.allowed) {
    problems.push({
      file,
      kind: 'GREW',
      hits,
      msg: `has ${hits.length} horse exclusions, the register allows ${entry.allowed}`,
    });
  }
}

// A register entry whose file no longer excludes anything is stale - say so,
// but do not fail: deleting an exclusion is the outcome this gate wants.
const stale = Object.keys(REGISTER).filter((f) => !found[f]);

if (problems.length > 0) {
  console.error('\ncheck-horses-are-players FAILED\n');
  console.error('Dan 2026-08-27 (binding): "HORSES ARE NEVER EVER DISCLUDED BY DESIGN');
  console.error('ON ANYTHING! THEY MUST ALWAYS BE TREATED LIKE REAL LIVE PLAYERS!"\n');
  for (const p of problems) {
    console.error(`  ${p.file} ${p.msg}:`);
    for (const h of p.hits) console.error(`      ${h.line}: ${h.text}`);
  }
  console.error('\nIf a horse ends up WORSE OFF than a human, it is a bug - fix it.');
  console.error('If the difference is identification, or the horse reaches the same');
  console.error('outcome another way, add the file to REGISTER in this script and');
  console.error('write down which of the two it is and why.\n');
  process.exit(1);
}

if (stale.length > 0) {
  console.log(`check-horses-are-players: OK - ${stale.length} register entry(s) now unused:`);
  for (const f of stale) console.log(`    ${f} (exclusion gone - drop it from REGISTER)`);
} else {
  console.log(
    `check-horses-are-players: OK - ${Object.keys(found).length} registered exclusion(s), all justified.`
  );
}
