import { verifiedSavedPresence } from './savedProfilePresence.js';
import { clearDecisionHud, installDecisionHud } from '../opponentHud/OpponentHud.js';
import {
  clearDecisionRecord,
  installDecisionRecord,
} from '../opponentRecord/OpponentRecordDecision.js';
import { withIcmTableSharedCacheReadOnly } from '../IcmModel.js';
import { installOmahaTurn4bHudProviders } from '../opponentHud/OmahaTurn4bHudProviders.js';
import { warmOmahaMathCore } from '../omahaMathCore/OmahaMathCoreWarmUp.js';
import { omahaBetReadLearn, omahaBetReadLongBuilder } from '../HorseOmahaBetRead.js';
import { holdemBetReadLearn, holdemBetReadLongBuilder } from '../HorseHoldemBetRead.js';
import {
  opponentRecordWindowOf,
  ownRecordRowOf,
  ownRecordStoredHandsOf,
  type OwnRecordRow,
} from '../HorseOwnRecordLongWindow.js';
import {
  appendOwnRecordRows,
  OWN_RECORD_APPEND_MAX,
  OWN_RECORD_PAGE_ROWS,
  readOwnRecordPage,
} from '../../services/HorseOwnRecordStore.js';
import { HorseDeepDiveCapture } from '../HorseDeepDiveReceipt.js';
import { HORSE_REQUEST_MAX_PLANS } from './requestRetentionBudget.js';
import { horseHybridDecisionMatches } from '../HorseHybridProfile.js';
import { HorsePlanReadCapture } from '../HorsePlanReadReceipt.js';
import { HorseRangeConsumptionCapture } from '../HorseRangeConsumptionReceipt.js';
import { horseHistoryReadProvenanceIsValid } from './ownPublicHistoryProvenance.js';
import {
  isolateMemoryIsValid,
  type IsolateMemorySample,
} from '../../observability/isolateMemory.js';
import {
  HORSE_FEATURE_AUTHORITY_VERSION,
  HORSE_FEATURE_FLAGS,
  admitHorseFeatureReleaseAuthority,
  horseFeatureDomainVerdict,
  type HorseFeatureFlags,
} from '../HorseFeatureAuthority.js';
import {
  admitHorseTournamentFlagReleaseAuthority,
  admittedTournamentFlag,
  type HorseTournamentFlagAdmission,
} from '../HorseTournamentFlagAuthority.js';
import { computeHorseUpgradeActivationManifest } from '../HorseUpgradeActivationManifest.js';
import {
  readHorsePooledPublicBootstrapByEvidence,
  setPooledBootstrapFailureSink,
  type HorsePooledPublicBootstrap,
} from '../../services/HorsePooledPublicBootstrap.js';
import { admitHorsePhase8GuardAuthority } from '../HorseTournamentCatastropheGuardAuthority.js';
import { CATASTROPHE_GUARD_VERSION } from '../HorseTournamentCatastropheGuard.js';
import { PHASE8_GUARD_PROTECTED_RELEASE_SELECTION } from '../HorseTournamentCatastropheGuardSelection.js';
import { horsePhase14RunningCatalogVersion } from '../HorsePhase14Authority.js';
import { functionalKernelSnapshotRefusal } from '../../services/horseCorrectiveReview/kernelObjective.js';
import { correctiveBaselineCompositionIsUsable } from '../../services/horseCorrectiveReview/kernelComposition.js';
import { PHASE10_PROTECTED_RELEASE_SELECTION } from '../HorsePhase10Authority.js';
import { PHASE11_PROTECTED_RELEASE_SELECTIONS } from '../HorsePhase11Authority.js';
import { PHASE12_PROTECTED_RELEASE_SELECTIONS } from '../HorsePhase12Authority.js';
import { PHASE13_PROTECTED_RELEASE_SELECTIONS } from '../HorsePhase13Authority.js';
import { evidenceDigest } from '../../services/horseCorrectiveReview/authority.js';
import {
  admitHorsePhase14ReleaseAttachment,
  admitHorsePhase14LiveAttachment,
  HORSE_PHASE14_DOMAINS,
  horsePhase14ContinuationVersion,
  horsePhase14CorrectiveMode,
} from '../HorsePhase14Authority.js';
import { CORRECTIVE_KERNEL_CATALOG_VERSION } from '../../services/horseCorrectiveReview/kernelCatalog.js';
import type { CorrectiveFunctionalKernelCatalog as CorrectiveKernelCatalog } from '../../services/horseCorrectiveReview/kernelObjective.js';
import type { CorrectiveKernelAttachmentAdmission } from '../../services/horseCorrectiveReview/kernelAdmission.js';
import {
  createCorrectiveKernelEvaluator,
  type CorrectiveKernelEvaluator,
} from '../../services/horseCorrectiveReview/liveKernel.js';
import {
  correctiveDecisionDomain,
  correctiveDomainKey,
  CORRECTIVE_DOMAINS,
} from '../../services/horseCorrectiveReview/domain.js';
import { validHorseTournamentPayoutTerms } from '../HorseTournamentPayoutTerms.js';
import { validOpponentDonorProfiles, type MemorySize } from '../HorseOpponentMemory.js';
import { ownPublicHistoryIsValid } from './ownPublicHistory.js';
import { horseObserverReadContextFromRequest } from '../HorseObserverReadContext.js';
import { HorseObserverReads, type HorseObserverReadReceipt } from './observerReads.js';
import { horseOpponentMemorySchema } from '../../services/HorseOpponentMemory.js';
import { decodeDiamondCashFees } from '../../domain/diamondCashFeeSnapshot.js';
import { horseTournamentProvenanceMatchesSnapshot } from '../HorseTournamentContextProvenance.js';
import {
  horsePlanContextFromDecision,
  horsePlanBatchBindingFromRequest,
  horsePlanBatchBindingIsValid,
  horsePlanBatchBindingKey,
  type HorsePlanBatchBinding,
  type HorsePlanIssueDisposition,
  type HorsePlanRefusal,
} from '../HorsePlanHandIdentity.js';
import {
  createHorsePlanEffectReceipt,
  horsePlanAcceptanceIsValid,
  horsePlanBatchIdentity,
  horsePlanIssuedBatchDigest,
  horsePlanPolicyGenerationFromDecision,
  reconstructHorsePlanEffects,
  type HorsePlanAcceptance,
  type HorsePlanEffectReceipt,
  type HorsePlanLiveHand,
  type HorsePlanPolicyAuthority,
  type HorsePlanPolicyGeneration,
  type HorsePlanRecovery,
  type HorsePlanReceiptDisposition,
} from '../HorsePlanEffectReceipt.js';
import { resolveReleaseIdentity } from '../../releaseIdentity.js';
import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import v8 from 'node:v8';
import {
  startHorseDecisionJournal,
  stopHorseDecisionJournal,
  journalHorseDecision,
  journalHorseExecution,
  journalHorseAcceptedHand,
  journalHorseDiscard,
  journalHorseDiscardExecution,
  journalHorseRequestLifecycle,
  journalHorsePlanReceipt,
  horseDecisionJournalConfigured,
  horseDecisionJournalHealth,
  type HorseJournalHealth,
} from '../../services/HorseDecisionJournal.js';
import { horseJournalJson } from '../../services/horseDecisionJournal/record.js';
import { validateHorseDiscardExecution } from '../../services/horseDecisionJournal/discard.js';
import {
  horseLifecycleKeys,
  horseLifecycleRequestDigest,
  isHorseLifecycleRequest,
  type HorseLifecycleRequest,
  type HorseLifecycleOutcome,
  type HorseLifecycleOrigin,
} from '../../services/horseDecisionJournal/lifecycle.js';

import { HorseLogic } from '../HorseLogic.js';
import { HorseMind } from '../HorseMind.js';
import { publicMemoryDomainIsValid } from '../HorsePublicMemoryDomain.js';
import { completedHandActionsForMind } from './completedHandActions.js';
import { HorseMindMirror, type HorseMindMirrorOutcome } from './mindMirror.js';
import { readReturnedRosterTransport } from '../../services/horseAcceptedRoster/schema.js';
import {
  horseMindHandFromDecision,
  horseMindHandFromCompletion,
} from '../HorseMindHandIdentity.js';
import {
  encodeHorseDecisionReads,
  decodeHorseDecisionReads,
  type HorseDecisionReadFrame,
} from '../HorseDecisionReadFrame.js';
import {
  horseDecisionEffectsAreValid,
  horseDecisionEffectsKey,
  horseDecisionEffectsMatchRequest,
  horsePlanHandKey,
  horseReferenceWagerWasRetained,
} from '../HorseDecisionEffects.js';
import { prepareTournamentFutureHandFacts } from '../HorseTournamentFutureHand.js';
import type { CapturedHorseMindDecision, HorseMindDecisionEffect } from '../HorseMind.js';
import {
  restoreFastRandom,
  saveFastRandom,
  fastRandom,
  omahaReservoirReadsTotal,
} from '../HorseEval.js';
import { equityGovernor } from '../EquityLoadGovernor.js';
import { bettingStructureFor } from '../BettingStructure.js';
import { calculateContestablePot } from '../PokerEngine.js';
import { horseVariantRulesFor } from '../VariantRules.js';
import { horsePolicyRegistration } from '../HorsePolicyRegistry.js';
import { buildJointCardLayout, type JointCardLayoutInput } from '../multiway/JointCardLayout.js';
import { validateDealtSeatCensus } from '../multiway/DealtSeatCensus.js';
import {
  buildTournamentMState,
  TOURNAMENT_ANTE_TYPES,
  TOURNAMENT_CONTEXT_INCOMPLETE,
  TOURNAMENT_CONTEXT_STATUSES,
} from '../HorseTournamentPreflop.js';
import {
  armWorkerWatchcounterRelay,
  drainBrainWatchcounterDeltas,
  noteDecisionMs,
  noteFire,
  noteHorseStreetPrewarm,
  noteHorseTelemetryOpportunity,
} from '../BrainTelemetry.js';
import { horseTournamentDecisionRecord } from '../HorseTournamentDecisionRecord.js';
import { handOptionReceiptsOf } from '../HorseHandOptionReceipts.js';
import type { HorseDecision } from '../../types.js';
import {
  admitHorsePhase8ReleaseAuthority,
  admitHorsePhase8LiveAuthority,
  PHASE8_PROTECTED_RELEASE_SELECTION,
  HorseQualifiedAuthorityHolder,
  type HorseAuthorityAdmission,
  type HorseAuthorityReceipt,
} from '../HorseQualifiedAuthority.js';
import { liveHorsePhase8Safety } from '../HorsePhase8Safety.js';
import { PHASE8_POLICY, type Phase8Mode } from '../HorseTournamentPostflop.js';
import {
  admitHorsePhase10ReleaseAuthority,
  admitHorsePhase10LiveAuthority,
  horsePhase10AdmittedMode,
} from '../HorsePhase10Authority.js';
import { PLO4_POLICY_PACK } from '../plo4/Plo4PolicyPack.js';
import type { Plo4LiveMode } from '../plo4/Plo4LivePolicy.js';
import {
  admitHorsePhase11ReleaseAuthority,
  admitHorsePhase11LiveAuthority,
  horsePhase11AdmittedMode,
  HORSE_PHASE11_VARIANTS,
} from '../HorsePhase11Authority.js';
import {
  isOmahaPolicyVariant,
  OMAHA_VARIANT_PACKS,
  type OmahaPolicyVariant,
} from '../omaha/OmahaVariantPolicyPack.js';
import type { OmahaVariantMode } from '../omaha/OmahaVariantLivePolicy.js';
import {
  admitHorsePhase12ReleaseAuthority,
  admitHorsePhase12LiveAuthority,
  horsePhase12AdmittedMode,
  HORSE_PHASE12_VARIANTS,
} from '../HorsePhase12Authority.js';
import {
  isRemainingPolicyVariant,
  REMAINING_VARIANT_PACKS,
  type RemainingPolicyVariant,
} from '../remainingVariants/RemainingVariantPolicyPack.js';
import type { RemainingVariantMode } from '../remainingVariants/RemainingVariantLivePolicy.js';
import {
  admitHorsePhase13ReleaseAuthority,
  admitHorsePhase13LiveAuthority,
  horsePhase13AdmittedMode,
  horsePhase13ContinuationVersion,
  HORSE_PHASE13_VARIANTS,
} from '../HorsePhase13Authority.js';
import { isJointVariant, type JointVariant } from '../multiway/JointInputBinding.js';
import type { JointPolicyMode } from '../multiway/JointLivePolicy.js';
import { gtoChartCount, gtoChartStoreIdentity } from '../GtoCharts.js';
import { gtoPostflopCount, gtoPostflopStoreIdentity, textureClass } from '../GtoPostflop.js';
import { gtoPostflopV31Count, gtoPostflopV31Dataset } from '../GtoPostflopV31.js';
import { hydrateHorseMind } from '../../services/HorseMindHydrator.js';
import {
  exploitHydrationSinceMs,
  hydrateHorseExploitReads,
  type ExploitHydrationResult,
} from '../../services/HorseExploitHydrator.js';
import {
  hydrateHorseMindFromDb,
  startHorseMindPersistence,
  stopHorseMindPersistence,
} from '../../services/HorseMindPersistence.js';
import {
  startBrainTelemetryFlush,
  stopBrainTelemetryFlush,
} from '../../services/BrainTelemetryFlush.js';
import {
  startHorseUpgradeEvidenceFlush,
  stopHorseUpgradeEvidenceFlush,
} from '../../services/HorseUpgradeEvidenceFlush.js';
import {
  loadGtoChartsForBoot,
  startGtoChartLoader,
  stopGtoChartLoader,
} from '../../services/GtoChartLoader.js';
import {
  loadGtoPostflopForBoot,
  startGtoPostflopLoader,
  stopGtoPostflopLoader,
} from '../../services/GtoPostflopLoader.js';
import {
  loadGtoPostflopV31ForBoot,
  requireGtoV31ServingBinding,
  startGtoPostflopV31Loader,
  stopGtoPostflopV31Loader,
} from '../../services/GtoPostflopV31Loader.js';
import { noteGtoV31CellContractV3ServingSwitch } from '../GtoV31CellContractV3Serving.js';
import {
  solverPolicyArtifactStatus,
  startSolverPolicyArtifactLoader,
  stopSolverPolicyArtifactLoader,
} from '../../gto/SolverPolicyArtifactLoader.js';
import type {
  DeepHorseDecisionRequest,
  DecidePineappleDiscardRequest,
  FastHorseDecisionRequest,
  HorseDecisionJobRequest,
  HorseDecisionWorkerRequest,
  HorseDecisionWorkerReadiness,
  HorseDecisionWorkerResponse,
  ObserveCompletedHandRequest,
  CommitDecisionEffectsRequest,
  RetireDecisionEffectsRequest,
  HorseDecisionStatusRequest,
} from './protocol.js';
import { buildHorseDecisionKey, validatedHorsePolicySamplingKey } from './protocol.js';
import {
  horseDecisionReplayState,
  horseCorrectiveReplayState,
  currentHorseDecisionRuntime,
} from './replayState.js';
import {
  ABSENT_STYLE_SWITCH_SOURCE,
  StyleSwitchHolder,
  styleSwitchBrainOpts,
  styleSwitchDecisionOpts,
} from '../HorseStyleSwitch.js';
import {
  ABSENT_OPTION_SWITCH_SOURCE,
  OptionSwitchHolder,
  optionSwitchDecisionOpts,
  optionSwitchShadowFlip,
  optionSwitchShadowOptions,
  type OptionSwitchStates,
  type OptionSwitchValue,
} from '../HorseOptionSwitch.js';
import {
  OPTION_TRIAL_HARD_MS,
  OptionTrialHolder,
  optionTrialCounterKeys,
  optionTrialDecisionOf,
  optionTrialOnStates,
  optionTrialReceiptOf,
  optionTrialScreen,
  optionTrialSideOf,
  type OptionTrialDecision,
  type OptionTrialReceipt,
} from '../HorseOptionTrial.js';
import {
  OptionShadowBudget,
  optionShadowCounterKeys,
  optionShadowPerMinute,
  optionShadowPersonPresence,
  optionShadowPick,
  optionShadowReceiptOf,
  type OptionShadowReceipt,
} from '../HorseOptionShadow.js';
import {
  OPTION_SHADOW_STAGE,
  OPTION_SHADOW_STAGE_ACTED_BUDGET_MS,
  optionShadowStageCompanions,
  optionShadowStageDirectionKeys,
  optionShadowStaged,
  optionShadowStageGameCode,
  optionShadowStageGameOf,
  optionShadowStageIsHoldem,
  OptionShadowStageGuard,
  optionShadowStageInScope,
  optionShadowStageIsLightning,
  optionShadowStageChargedMs,
  optionShadowStageAllocatedBytes,
  optionShadowStageGcOnlySlow,
  optionShadowStageMajorGcMs,
  optionShadowStageOptionSkipKeys,
  optionShadowStagePloDirectionKeys,
  optionShadowStageWallOnlySlow,
  OPTION_SHADOW_STAGE_SLOW_MS,
  OPTION_SHADOW_STAGE_ELIGIBLE_HELD,
  OPTION_SHADOW_STAGE_ELIGIBLE_HELD_TTL_MS,
  optionShadowStageEligibleKeys,
  optionShadowStageEligibleOf,
  type OptionShadowStageTable,
} from '../HorseOptionShadowStage.js';
import {
  clearStyleOptionsApplied,
  clearStyleShadowEngaged,
  styleActionReceiptOf,
  styleActionReceiptPick,
  takeStyleOptionsApplied,
  type StyleActionReceiptOption,
  STYLE_READ_BUDGET_MS,
  STYLE_SHADOW_REDECIDE_BUDGET_MS,
  styleReceiptFormat,
  styleReceiptFormatCode,
  styleShadowAggregateKey,
  styleShadowOptionCode,
  styleShadowPick,
  takeStyleLiveEngaged,
  takeStyleReadMs,
  takeStyleShadowEngaged,
  type StyleShadowEngagement,
} from '../HorseStyleShadow.js';
import {
  type DecisionRuleReceipt,
  type DecisionTournamentNote,
  decisionRuleReceiptsSoFar,
  decisionTournamentNoteSoFar,
  noteSecondLookFires,
  withBrainTelemetrySuspended,
  withDecisionFireScope,
  withOncePerDecisionReceiptsSuppressed,
  withSecondLookFireCapture,
} from '../BrainTelemetry.js';
import { noteHorseUpgradeDecision } from '../HorseUpgradeEvidence.js';
import { reportError } from '../../services/errorReporter.js';

/** Trusted in-process construction seam; never part of the live wire protocol. */
export type HorseDecisionWorkerAuthorityHolderFactory = (
  owner:
    | 'phase8_guard'
    | 'phase8'
    | 'phase10'
    | 'phase11'
    | 'phase12'
    | 'phase13'
    | 'phase14'
    | 'features',
  variant: string | null,
  runningVersion: string,
  freshEpoch: string
) => HorseQualifiedAuthorityHolder;

export interface HorseDecisionWorkerDependencies {
  isolateMemory?(): IsolateMemorySample | null;
  /**
   * 2026-11-13 STYLE READ LIVE SWITCH: the per-option runtime state (HorseStyleSwitch). Absent: a holder over the
   * absent source, so every option stays at its source default (off).
   */
  styleSwitch?: StyleSwitchHolder;
  /**
   * 2026-11-14 EVERY DECISION UPGRADE HAS A LIVE SWITCH: the switched values of the registered non-style options
   * (HorseOptionSwitch). Absent: a holder over the absent source, so every option runs at its release default.
   */
  optionSwitch?: OptionSwitchHolder;
  /**
   * 2026-12-03 THE TRIAL (HorseOptionTrial.ts): the running randomised split trial, delivered on its own message.
   * Absent (every test and replay that does not pass one): no trial, and nothing of it runs.
   */
  optionTrial?: OptionTrialHolder;
  /**
   * 2026-11-18 OPTION SHADOW: shadow re-decisions allowed per clock minute in this worker (HorseOptionShadow).
   * Absent: HORSE_OPTION_SHADOW_PER_MINUTE, else OPTION_SHADOW_PER_MINUTE_DEFAULT. 0 stops them.
   */
  optionShadowPerMinute?: number;
  /**
   * 2026-11-20 SHADOW STAGE (HorseOptionShadowStage): the staged options (PLO4/PLO5 cash; hold'em since 2026-11-24). Absent: OPTION_SHADOW_STAGE.
   * A test passes its own table to stage an option the registry already holds.
   */
  optionShadowStage?: OptionShadowStageTable;
  admitFeatureAuthority?(): HorseAuthorityAdmission;
  /** v53PloTourneyIcm activation: the shipped tournament-flag selection only. */
  admitTournamentFlagAuthority?(): HorseTournamentFlagAdmission;
  /** Trusted isolated benchmark construction only; never accepted from IPC. */
  offlineFeatureFlags?: boolean;
  journalEnabled?: () => boolean;
  journalDecision?: typeof journalHorseDecision;
  journalExecution?: typeof journalHorseExecution;
  journalAcceptedHand?: typeof journalHorseAcceptedHand;
  journalDiscard?: typeof journalHorseDiscard;
  journalDiscardExecution?: typeof journalHorseDiscardExecution;
  journalLifecycle?: typeof journalHorseRequestLifecycle;
  /** Phase 15.1: the durable accepted-effect receipt's private journal sink. */
  journalPlanReceipt?: typeof journalHorsePlanReceipt;
  /** 2026-11-20 SHADOW STAGE: test seam, told each staged receipt when it is made (production: absent). */
  onStagedOptionShadowReceipt?: (
    request: FastHorseDecisionRequest,
    receipt: OptionShadowReceipt
  ) => void;
  /** Release SHA bound into each receipt; absent means unavailable (null). */
  sourceRelease?: () => string | null;
  startServices(): Promise<HorseDecisionWorkerReadiness>;
  /**
   * Worker-start warm-up (2026-11-21, lane CORE-POOLED-3): called once, after startServices and before READY is
   * sent, so no request can be waiting for it. Production: one throwaway PLO math core computation
   * (OmahaMathCoreWarmUp.ts). Absent: nothing runs.
   */
  warmUp?(): void;
  publicProfileBootstrap?(): HorsePooledPublicBootstrap | null;
  exploitFloorBootstrap?(): ExploitHydrationResult | null;
  stopServices(): Promise<void>;
  decide: typeof HorseLogic.decide;
  prepareOriginalReads?: typeof HorseLogic.prepareOriginalReads;
  decideDiscard: typeof HorseLogic.decideDiscard;
  runDecisionReadView?<T>(
    request: FastHorseDecisionRequest,
    fn: () => T,
    carriedOpts?: FastHorseDecisionRequest['opts']
  ): T;
  captureDecisionEffects<T>(fn: () => T): CapturedHorseMindDecision<T>;
  applyDecisionEffects(effects: readonly HorseMindDecisionEffect[]): void;
  /**
   * The mind view the FAST read frame is encoded from, after the decision.
   * Absent: the selected individual HorseMind view. A replay passes the view it decided
   * in, so the frame it re-encodes is the original's and not its own process's.
   */
  snapshotDecisionReads?: typeof HorseMind.snapshotDecisionReads;
  saveRng(): number;
  restoreRng(state: number): void;
  governorScale(): number;
  /**
   * Run one decision at one governor scale and return that scale, which is the
   * value journaled beside the decision (EquityLoadGovernor.withDecisionScale).
   * Optional for injected test runtimes: without it the scale is read once,
   * before the decision.
   */
  atGovernorScale?<T>(fn: () => T): { value: T; scale: number };
  workerReadiness(): HorseDecisionWorkerReadiness;
  /** This thread's decision journal report, relayed by STATUS to /health. */
  journalHealth?(): HorseJournalHealth | null;
  observeCompletedHand(request: ObserveCompletedHandRequest): void;
  /**
   * Whether this worker's shard owns the completed hand's table (lane.ts
   * shards by the fence's table id). Absent: every hand is this worker's own,
   * exactly as before 2026-10-16 (one worker, or an injected test runtime).
   */
  ownsCompletedHand?(request: ObserveCompletedHandRequest): boolean;
  /** OPPONENT RECORD LONG WINDOW test seams (production: the durable store, services/HorseOwnRecordStore.ts). */
  appendOwnRecordRows?(rows: readonly OwnRecordRow[]): Promise<number | null>;
  readOwnRecordPage?(
    fromMs: number,
    throughMs: number,
    after: { atMs: number; key: string } | null
  ): Promise<OwnRecordRow[] | null>;
  /** The boot read's start (epoch ms); production: HorseExploitHydrator.exploitHydrationSinceMs. */
  ownRecordThroughMs?(): number | null;
  /** Wall clock for the long layer's ages (epoch ms); production: Date.now. */
  wallClockMs?(): number;
  /** Legacy diagnostic injection, retained for caller compatibility. Live
   * independent observations never invoke a pooled mirror learner. */
  learnMirroredHand?(request: ObserveCompletedHandRequest): HorseMindMirrorOutcome;
  /**
   * THE LONG-TERM MEMORY LEARNS AGAIN (2026-11-05). Each horse decides from
   * its own private observer sandbox (observerReads.ts), and since 2026-10-26
   * completed hands were learned ONLY there. The process-wide HorseMind that
   * HorseMindPersistence flushes to horse_mind_stats / horse_mind_pairs /
   * horse_mind_stats_scoped never learned a live hand again, so after the
   * boot replay's first flush those tables stopped receiving writes and every
   * restart reloaded only what was replayed at boot.
   *
   * This feeds that persisted memory (never a decision: no live decision
   * reads the process-wide mind, see 'does not expose process-wide opponent
   * history to a FAST horse'). `owned` is whether this shard owns the hand's
   * table. The owner observes it directly, which marks its players dirty for
   * the flush, exactly as before 2026-10-26; another shard adds the hand's
   * contribution through HorseMindMirror without marking anything dirty, so
   * the owner's flushed row stays the floor's and no row is written twice.
   * Absent in an injected test runtime: nothing is persisted.
   */
  learnPersistedMemory?(request: ObserveCompletedHandRequest, owned: boolean): void;
  noteDecision(scope: string, ms: number): void;
  noteFeature(feature: string): void;
  now(): number;
  /**
   * SHADOW STAGE BREAKER (2026-11-23): this worker thread's own CPU time in ms (process.threadCpuUsage, the calling
   * thread only), read around a staged re-decision so the breaker charges the time it ran
   * (optionShadowStageChargedMs). NaN when it cannot be read. Absent in an injected test runtime: wall time only.
   */
  threadCpuMs?(): number;
  /**
   * A SLOW RE-DECISION IS A GARBAGE-COLLECTION PAUSE (2026-12-02, lead-13 lane cost): starts a GC profile of the span
   * that follows (v8.GCProfiler); stop() gives the major-collection time in it (ms) and the bytes it allocated, NaN when
   * unreadable. Read around a staged re-decision (its charge excludes the major collection) and around the acted fast
   * decide (the live rate the watch compares the option's against). Absent in an injected test runtime: none.
   */
  gcProfile?(): HorseDecisionGcProfile | null;
  /**
   * Admit the committed protected-release Phase 8 selection. Absent in an
   * injected test runtime means no selection: every decision stays shadow.
   */
  admitPhase8Authority?(): HorseAuthorityAdmission;
  admitPhase8GuardAuthority?(): HorseAuthorityAdmission;
  /** The worker's live Phase 8 safety sentinel; a reason withdraws authority. */
  phase8SafetyDisabledReason?(): string | null;
  /**
   * P10.3: admit the committed protected-release Phase 10 (PLO4) selection.
   * Absent in an injected test runtime means no selection: PLO4 stays shadow.
   */
  admitPhase10Authority?(): HorseAuthorityAdmission;
  /**
   * P11.3: admit one Phase 11 pack's committed protected-release selection.
   * Absent in an injected test runtime means no selection: every pack stays shadow.
   */
  admitPhase11Authority?(variant: OmahaPolicyVariant): HorseAuthorityAdmission;
  /**
   * P12.3: admit one Phase 12 pack's committed protected-release selection.
   * Absent in an injected test runtime means no selection: every pack stays shadow.
   */
  admitPhase12Authority?(variant: RemainingPolicyVariant): HorseAuthorityAdmission;
  /**
   * P13.3: admit one joint variant's committed protected-release selection.
   * Absent in an injected test runtime means no selection: the joint owner
   * stays shadow for every variant.
   */
  admitPhase13Authority?(variant: JointVariant): HorseAuthorityAdmission;
  admitPhase14Attachment?(domain: string): CorrectiveKernelAttachmentAdmission;
  correctiveDraw?(): number;
}

let publicProfileBootstrap: HorsePooledPublicBootstrap | null = null;
let exploitFloorBootstrap: ExploitHydrationResult | null = null;
let ownedServicesStarted = false;

/** The exact chart and open-node stores this worker decides with (Phase 6C G4). */
function horseSolverStoreIdentity() {
  return { charts: gtoChartStoreIdentity(), postflop: gtoPostflopStoreIdentity() };
}

/**
 * One line per worker boot step, so the container log shows which read held
 * READY (2026-10-24, engine boot time). Timing only: each operation's result
 * and rejection pass through unchanged.
 */
function bootStepTimer(
  shardIndex: number
): (<T>(name: string, operation: () => Promise<T>) => Promise<T>) & { ready(): void } {
  const startedAt = Date.now();
  const step = async <T>(name: string, operation: () => Promise<T>): Promise<T> => {
    const stepStartedAt = Date.now();
    let outcome = 'failed';
    try {
      const value = await operation();
      outcome = 'ok';
      return value;
    } finally {
      const now = Date.now();
      console.log(
        `[HorseDecisionWorker] shard ${shardIndex} boot step ${name} ${outcome} in ` +
          `${now - stepStartedAt}ms (${now - startedAt}ms since worker services began)`
      );
    }
  };
  return Object.assign(step, {
    ready: () =>
      console.log(
        `[HorseDecisionWorker] shard ${shardIndex} services ready ${Date.now() - startedAt}ms after they began`
      ),
  });
}

/**
 * Start every mutable service consumed by HorseLogic inside the worker that
 * owns HorseLogic. READY is withheld until the durable mind and all solver
 * stores have completed their initial hydration. `shard` names this worker's
 * position among its decision-lane peers (worker.ts reads it from
 * `workerData`), so its journal writer opens its own archive rather than the
 * one every shard shared before 2026-09-28.
 */
export async function startOwnedServices(shard?: {
  index: number;
}): Promise<HorseDecisionWorkerReadiness> {
  if (ownedServicesStarted) {
    return {
      solverStores: {
        charts: gtoChartCount(),
        postflop: gtoPostflopCount(),
        postflopV31: gtoPostflopV31Count(),
        postflopV31Dataset: gtoPostflopV31Dataset(),
      },
      solverStoreIdentity: horseSolverStoreIdentity(),
      solverPolicyArtifact: solverPolicyArtifactStatus(),
      governor: equityGovernor.snapshot(),
      upgradeManifest: computeHorseUpgradeActivationManifest(),
    };
  }
  ownedServicesStarted = true;

  try {
    armWorkerWatchcounterRelay(true);
    installOmahaTurn4bHudProviders();
    // A decision worker whose Monte Carlo can be cut by its own loop delay
    // is not the brain the packs qualified with (client.ts,
    // horseDecisionWorkerEnv). Refuse readiness rather than decide with it.
    assertDecisionWorkerRunsFullSample();
    const step = bootStepTimer(shard?.index ?? 0);
    // Persistence starts before hydration, matching the production invariant:
    // a slow read may never prevent newly learned rows from becoming flushable.
    startHorseMindPersistence();
    startBrainTelemetryFlush();
    // Per-Horse upgrade evidence (2026-11-14): armed and drained beside the fleet counters it refines.
    startHorseUpgradeEvidenceFlush();
    startHorseDecisionJournal(shard);
    equityGovernor.startSampling();
    startSolverPolicyArtifactLoader();

    /* THE MIND'S OWN CHAIN NO LONGER HOLDS THE OTHER LOADS (2026-10-24, Wave H).
       The durable mind read (pairs, scoped, stats) and its preceding
       opponent_memory_schema probe used to hold independent solver/bootstrap
       loads behind them. Only the mind hydration + replay chain depends on
       opponent_memory_schema, so that ordering is kept as one chain while the
       pooled public bootstrap, exploit replay, chart, open-node and V31 stores
       start immediately beside it. READY is still withheld until every one of
       them has finished, exactly as before. */
    const bootLoads = await Promise.allSettled([
      step('pooled_public_profiles', async () => {
        setPooledBootstrapFailureSink((f) =>
          noteFire(`horse_pooled_public_bootstrap_unavailable_${f}`)
        );
        publicProfileBootstrap = await readHorsePooledPublicBootstrapByEvidence();
        console.log(
          `[HorseDecisionWorker] shard ${shard?.index ?? 0} pooled public bootstrap ` +
            (publicProfileBootstrap
              ? `loaded ${publicProfileBootstrap.profiles.length} profiles at ${publicProfileBootstrap.availableAtMs}`
              : 'unavailable')
        );
        noteFire(
          publicProfileBootstrap
            ? 'horse_pooled_public_bootstrap_loaded'
            : 'horse_pooled_public_bootstrap_unavailable'
        );
        if (publicProfileBootstrap?.complete === false)
          noteFire(`horse_pooled_public_bootstrap_partial_${publicProfileBootstrap.failure}`);
      }),
      step('opponent_memory_schema', () => horseOpponentMemorySchema()).then((opponentSchema) => {
        noteFire(`horse_opponent_memory_schema_${opponentSchema}`);
        if (opponentSchema === 'installed') HorseMind.enableDurableOpponentMemory();
        return step('horse_mind_db', () => hydrateHorseMindFromDb()).then((lastFlush) =>
          step('horse_mind_replay', () => hydrateHorseMind(lastFlush))
        );
      }),
      // 2026-10-22: the maniac read survives the daily reset - replay the
      // recent human hands into the decayed exploit counters before READY.
      step('exploit_reads', async () => {
        exploitFloorBootstrap = await hydrateHorseExploitReads();
        return exploitFloorBootstrap;
      }),
      step('gto_charts', () => loadGtoChartsForBoot()),
      step('gto_postflop', () => loadGtoPostflopForBoot()),
      step('gto_postflop_v31', () => {
        // Live workers serve a promoted V31 dataset only on a bound engine commit.
        requireGtoV31ServingBinding(process.env.GIT_COMMIT_SHA);
        return loadGtoPostflopV31ForBoot();
      }),
    ]);
    // A failed load must not drain writers while another load can still
    // hydrate or replay into them. Join every started operation before the
    // catch below owns teardown; never publish READY for a partial boot.
    for (const result of bootLoads) {
      if (result.status === 'rejected') throw result.reason;
    }

    // The fixed rollout population belongs to this worker. Prepare its card
    // facts before READY so the first eligible decisions pay no scoring cost.
    await step('tournament_future_hand_facts', async () => prepareTournamentFutureHandFacts());
    step.ready();

    // Periodic refresh begins only after the first authoritative load. The
    // loader start functions are idempotent and own unref'd timers.
    startGtoChartLoader();
    startGtoPostflopLoader();
    startGtoPostflopV31Loader();

    return {
      solverStores: {
        charts: gtoChartCount(),
        postflop: gtoPostflopCount(),
        postflopV31: gtoPostflopV31Count(),
        postflopV31Dataset: gtoPostflopV31Dataset(),
      },
      solverStoreIdentity: horseSolverStoreIdentity(),
      solverPolicyArtifact: solverPolicyArtifactStatus(),
      governor: equityGovernor.snapshot(),
      upgradeManifest: computeHorseUpgradeActivationManifest(),
    };
  } catch (error) {
    await stopOwnedServices();
    throw error;
  }
}

/** The decision worker thread's governor is off, so every decision runs at
 * scale 1 (EQUITY_GOVERNOR=off from horseDecisionWorkerEnv). Exported for tests. */
export function assertDecisionWorkerRunsFullSample(
  governor: { snapshot(): { enabled: boolean }; current(): number } = equityGovernor
): void {
  if (governor.snapshot().enabled || governor.current() !== 1)
    throw new Error(
      'live horse decision worker must start with EQUITY_GOVERNOR=off: a governed worker cuts the qualified Monte Carlo sample'
    );
}

/** Stop clocks first, then drain the two durable writers. Idempotent. */
async function stopOwnedServices(): Promise<void> {
  if (!ownedServicesStarted) return;
  ownedServicesStarted = false;
  stopGtoPostflopV31Loader();
  stopGtoPostflopLoader();
  stopGtoChartLoader();
  stopSolverPolicyArtifactLoader();
  equityGovernor.stopSampling();
  await stopHorseDecisionJournal();
  await Promise.all([
    stopBrainTelemetryFlush(),
    stopHorseMindPersistence(),
    stopHorseUpgradeEvidenceFlush(),
  ]);
}

/** The worker's completed-hand learner: whichever HorseMind state is current
 * (a horse's private sandbox, or the process-wide persisted memory). */
function observeCompletedHandInMind(request: ObserveCompletedHandRequest): void {
  // Complete the action stream after the last Horse decision. Forced posts
  // must not shift observe()'s controller sequence positions.
  const completed = completedHandActionsForMind(request.actions, request.scope);
  const identity = horseMindHandFromCompletion(request);
  if (completed && identity) {
    const previousScope = HorseMind.currentScope();
    HorseMind.setDecisionScope(completed.scope);
    try {
      HorseMind.observe(
        completed.actions,
        [],
        identity,
        undefined,
        request.bigBlind,
        // FIXED-LIMIT BETS ARE NEVER PROBES: every accepted-hand sender names the
        // hand's variant in riverCallContext (handHistory.ts, LightningHorseObservation.ts).
        request.riverCallContext ? bettingStructureFor(request.riverCallContext.variant) : null
      );
    } finally {
      HorseMind.setDecisionScope(previousScope);
    }
  }
  HorseMind.observeHandComplete(
    request.handKey,
    request.actions,
    request.bigBlind,
    request.showdown,
    request.scope,
    request.durableOpponentProfiles !== undefined,
    request.riverCallContext,
    request.retainedRiverCalls,
    styleMemoryModeOf(request),
    request.styleHasHuman === true,
    styleSpeedOf(request)
  );
  // omahaBetReadIsPerOpponent's learner (HorseOmahaBetRead): PLO4/PLO5 cash one-board hands only; memory only,
  // idempotent per hand; it never throws and changes no decision while the option is off.
  const capture = ownRecordCapture;
  const atMs = capture ? Date.now() : 0;
  let handActionAtMs = 0;
  for (const a of request.actions ?? []) {
    const t = (a as { timestamp?: unknown })?.timestamp;
    if (typeof t === 'number' && Number.isFinite(t) && t > handActionAtMs) handActionAtMs = t;
  }
  omahaBetReadLearn(
    {
      handKey: request.handKey,
      variant: request.riverCallContext?.variant ?? '',
      mode: styleMemoryModeOf(request) ?? 'tournament',
      actions: (request.actions ?? []) as never,
      board: request.betReadBoard ?? null,
      shown: new Map(Object.entries(request.betReadShown ?? {})),
      showdown: request.showdown ?? null,
      boardCount: request.riverCallContext?.boardCount ?? 1,
      // omahaBetReadIsModeSplit: the hand's public memory domain speed (table / Lightning) files it into that mode's
      // rows too; absent, the pooled rows only
      speed: styleSpeedOf(request) ?? null,
      handTimestampMs: handActionAtMs > 0 ? handActionAtMs : null,
    },
    capture
      ? (incs, speed) => {
          // OPPONENT RECORD LONG WINDOW (2026-12-01): the durable record's row of this hand (the writer stores it)
          const v = String(request.riverCallContext?.variant ?? '').toLowerCase();
          const row =
            v === 'plo4' || v === 'plo5'
              ? ownRecordRowOf(request.handKey, v, atMs, speed, incs)
              : null;
          if (row) capture.push(row);
        }
      : undefined
  );
  // holdemRiverFacingBetPriorIsPeopleMeasured's learner (HorseHoldemBetRead): NLH cash one-board hands only, what a
  // heads-up river first bet was shown to be; memory only, idempotent per hand; it never throws and changes no
  // decision while the option is off.
  let holdemHandAtMs = 0;
  for (const a of request.actions ?? []) {
    const t = (a as { timestamp?: unknown })?.timestamp;
    if (typeof t === 'number' && Number.isFinite(t) && t > holdemHandAtMs) holdemHandAtMs = t;
  }
  holdemBetReadLearn(
    {
      handKey: request.handKey,
      variant: request.riverCallContext?.variant ?? '',
      mode: styleMemoryModeOf(request) ?? 'tournament',
      actions: (request.actions ?? []) as never,
      board: request.betReadBoard ?? null,
      shown: new Map(Object.entries(request.betReadShown ?? {})),
      showdown: request.showdown ?? null,
      boardCount: request.riverCallContext?.boardCount ?? 1,
      handTimestampMs: holdemHandAtMs > 0 ? holdemHandAtMs : null,
    },
    capture
      ? (incs) => {
          const row = ownRecordRowOf(
            request.handKey,
            'nlh',
            atMs,
            styleSpeedOf(request) ?? null,
            incs
          );
          if (row) capture.push(row);
        }
      : undefined
  );
}

/**
 * OPPONENT RECORD LONG WINDOW (2026-12-01, lane INFRA): while set, the bet-record learners hand each learned hand's
 * increments here as durable rows (executeObservation sets it around one observation of a hand this worker owns,
 * when the window setting is above its default; null otherwise: nothing is captured).
 */
let ownRecordCapture: OwnRecordRow[] | null = null;

/**
 * L-016 (2026-11-15): the hand's public memory domain speed for the style learner, from the accepted hand's own
 * public rules (the Lightning host sends {speed:'lightning'}, a Classic table {speed:'table'}). Absent or invalid:
 * undefined, and the learner files the hand into the pooled maps only, as before. Exported for the wiring test.
 */
export function styleSpeedOf(request: {
  publicMemoryDomain?: unknown;
}): 'table' | 'lightning' | undefined {
  return publicMemoryDomainIsValid(request.publicMemoryDomain)
    ? request.publicMemoryDomain.speed
    : undefined;
}

/**
 * STYLE READ: the hand's own format (sent for every hand with a valid public memory domain); the exact-context
 * profile rows are only a fallback for an older sender. Exported for the wiring test.
 */
export function styleMemoryModeOf(request: {
  styleMemoryMode?: 'cash' | 'tournament';
  durableOpponentProfiles?: ReadonlyArray<{ mode: 'cash' | 'tournament' }>;
}): 'cash' | 'tournament' | undefined {
  return request.styleMemoryMode ?? request.durableOpponentProfiles?.[0]?.mode;
}

/** Whether a decision's observer receipt says this horse's own public history
 * loaded. A pooled receipt is version 3 even when it did; its individual half
 * then says version 2 (observerReads.ts). Exported for tests. */
export function ownPublicHistoryLoaded(receipt: HorseObserverReadReceipt | null): boolean {
  return receipt?.version === 2 || receipt?.individualVersion === 2;
}

/** Bounded dedupe for hands another shard owns (mindMirror.ts). */
const persistedMemoryMirror = new HorseMindMirror();

/** See HorseDecisionWorkerDependencies.learnPersistedMemory. */
export function learnCompletedHandInPersistedMemory(
  request: ObserveCompletedHandRequest,
  owned: boolean
): void {
  if (owned) observeCompletedHandInMind(request);
  else persistedMemoryMirror.learn(request, observeCompletedHandInMind);
}

/** A started GC profile (HorseDecisionWorkerDependencies.gcProfile). */
export interface HorseDecisionGcProfile {
  stop(): { majorGcMs: number; allocatedBytes: number };
}

/** See HorseDecisionWorkerDependencies.gcProfile. Never throws: null when the runtime has no GCProfiler. */
export function liveGcProfile(): HorseDecisionGcProfile | null {
  try {
    const Profiler = (
      v8 as unknown as { GCProfiler?: new () => { start(): void; stop(): unknown } }
    ).GCProfiler;
    if (typeof Profiler !== 'function') return null;
    const used0 = v8.getHeapStatistics().used_heap_size;
    const p = new Profiler();
    p.start();
    return {
      stop: () => {
        try {
          const r = p.stop() as { statistics?: unknown } | undefined;
          const used1 = v8.getHeapStatistics().used_heap_size;
          const stats = Array.isArray(r?.statistics)
            ? (r!.statistics as Parameters<typeof optionShadowStageMajorGcMs>[0])
            : null;
          return {
            majorGcMs: optionShadowStageMajorGcMs(stats),
            allocatedBytes: optionShadowStageAllocatedBytes(used0, used1, stats),
          };
        } catch {
          return { majorGcMs: Number.NaN, allocatedBytes: Number.NaN };
        }
      },
    };
  } catch {
    return null;
  }
}

/** See HorseDecisionWorkerDependencies.threadCpuMs. Never throws: NaN when the runtime cannot read it. */
export function liveThreadCpuMs(): number {
  try {
    const read = (process as unknown as { threadCpuUsage?: () => { user: number; system: number } })
      .threadCpuUsage;
    if (typeof read !== 'function') return Number.NaN;
    const u = read.call(process);
    return (u.user + u.system) / 1000;
  } catch {
    return Number.NaN;
  }
}

export const defaultHorseDecisionWorkerDependencies: HorseDecisionWorkerDependencies = {
  journalEnabled: horseDecisionJournalConfigured,
  journalDecision: journalHorseDecision,
  journalExecution: journalHorseExecution,
  journalAcceptedHand: journalHorseAcceptedHand,
  journalDiscard: journalHorseDiscard,
  journalDiscardExecution: journalHorseDiscardExecution,
  journalLifecycle: journalHorseRequestLifecycle,
  journalPlanReceipt: journalHorsePlanReceipt,
  sourceRelease: () => resolveReleaseIdentity().releaseSha,
  startServices: startOwnedServices,
  warmUp: () => {
    const warm = warmOmahaMathCore();
    // boot log only (like the boot steps): no counter, no decision, no journal record
    console.log(
      `[HorseDecisionWorker] omaha math core warm-up ${warm.ok ? 'ok' : 'failed'} in ${Math.round(warm.ms)}ms`
    );
  },
  publicProfileBootstrap: () => {
    const saved = publicProfileBootstrap;
    publicProfileBootstrap = null;
    return saved;
  },
  exploitFloorBootstrap: () => {
    const saved = exploitFloorBootstrap;
    exploitFloorBootstrap = null;
    return saved;
  },
  stopServices: stopOwnedServices,
  admitPhase8Authority: () => admitHorsePhase8LiveAuthority(),
  admitPhase8GuardAuthority: () => admitHorsePhase8GuardAuthority(),
  phase8SafetyDisabledReason: () => liveHorsePhase8Safety.disabledReason,
  admitPhase10Authority: () => admitHorsePhase10LiveAuthority(),
  admitFeatureAuthority: () => admitHorseFeatureReleaseAuthority(),
  admitTournamentFlagAuthority: () => admitHorseTournamentFlagReleaseAuthority(),
  admitPhase11Authority: (variant) => admitHorsePhase11LiveAuthority(variant),
  admitPhase12Authority: (variant) => admitHorsePhase12LiveAuthority(variant),
  admitPhase13Authority: (variant) => admitHorsePhase13LiveAuthority(variant),
  admitPhase14Attachment: (domain) => admitHorsePhase14LiveAttachment(domain),
  correctiveDraw: fastRandom,
  decide: HorseLogic.decide.bind(HorseLogic),
  prepareOriginalReads: HorseLogic.prepareOriginalReads.bind(HorseLogic),
  decideDiscard: HorseLogic.decideDiscard.bind(HorseLogic),
  captureDecisionEffects: (fn) => HorseMind.captureDecisionEffects(fn),
  applyDecisionEffects: (effects) => HorseMind.applyDecisionEffects(effects),
  saveRng: saveFastRandom,
  restoreRng: restoreFastRandom,
  // THE WORKER DECIDES WITH THE QUALIFIED BRAIN (2026-10-16). The decision
  // worker thread is spawned with EQUITY_GOVERNOR=off (client.ts,
  // horseDecisionWorkerEnv) and startOwnedServices refuses to become ready
  // otherwise, so the scale every decision reads, and journals, is 1: the
  // same full sample every Phase 10-13 strength league qualified.
  governorScale: () => equityGovernor.current(),
  atGovernorScale: (fn) => equityGovernor.withDecisionScale(fn),
  journalHealth: horseDecisionJournalHealth,
  workerReadiness: () => ({
    solverStores: {
      charts: gtoChartCount(),
      postflop: gtoPostflopCount(),
      postflopV31: gtoPostflopV31Count(),
      postflopV31Dataset: gtoPostflopV31Dataset(),
    },
    solverStoreIdentity: horseSolverStoreIdentity(),
    solverPolicyArtifact: solverPolicyArtifactStatus(),
    governor: equityGovernor.snapshot(),
    upgradeManifest: computeHorseUpgradeActivationManifest(),
  }),
  observeCompletedHand: observeCompletedHandInMind,
  learnPersistedMemory: learnCompletedHandInPersistedMemory,
  noteDecision: noteDecisionMs,
  noteFeature: noteFire,
  now: () => performance.now(),
  threadCpuMs: liveThreadCpuMs,
  gcProfile: liveGcProfile,
};

/** SHADOW STAGE (2026-11-20): staged receipts held for the next journaled decision record, at most this many. */
const STAGED_RECEIPTS_HELD = 8;
/** OPPONENT RECORD LONG WINDOW: the writer's queue bound, the load's page bound and the build slice. */
const OWN_RECORD_QUEUE_MAX = 5000;
const OWN_RECORD_MAX_PAGES = 200;
const OWN_RECORD_BUILD_SLICE = 1000;
/** One staged receipt as it rides in a later decision record: it names the decision it re-decided. */
interface StagedOptionShadowReceipt {
  decisionKey: string;
  requestId: number;
  decisionTimeMs: number;
  receipt: OptionShadowReceipt;
}

/** SHADOW STAGE (2026-11-20): one staged re-decision handed over after its decision was answered. */
interface OptionShadowStageDeferred {
  request: FastHorseDecisionRequest;
  player: FastHorseDecisionRequest['player'];
  gameState: FastHorseDecisionRequest['gameState'];
  base: NonNullable<Parameters<HorseDecisionWorkerDependencies['decide']>[4]>;
  option: string;
  state: OptionSwitchValue | undefined;
  actual: { action: string; amount?: number };
  rngBefore: number;
  governorScale: number;
  actedMs: number;
  table: OptionShadowStageTable;
  lane: number;
  /** RARE-SPOT ADMISSION (2026-12-01): the option's `eligible` check held for the answered decision. */
  eligible?: boolean;
  /** The decision's own frozen read frame (the second look's), for a held eligible pick re-decided after other jobs. */
  frame?: HorseDecisionReadFrame | null;
  planContext?: ReturnType<typeof horsePlanBatchBindingFromRequest>['planContext'];
  /** The worker clock when the pick was handed over (the held TTL). */
  handedAt?: number;
  /** Already held once (counted once). */
  held?: boolean;
  /** The second-look link of this decision (admitted second-look count). */
  look?: StagedLook | null;
}

/**
 * ADMITTED SECOND LOOK (2026-12-01, PLO-OWNER lead-12 lane INFRA; extends #12456). The staged decision's link between
 * its stage re-decision and its second look, shared by reference, so either may come first: once the pick was
 * admitted (re-decided) AND the second look answered, option_shadow_<option>_admitted_second_look_<same|moved_...>
 * is counted once.
 */
interface StagedLook {
  option: string;
  fast: { action: string; amount?: number };
  admitted?: boolean;
  person?: boolean;
  deep?: { action: string; amount?: number | null };
  counted?: boolean;
}

/**
 * Resolve on a later event-loop turn (setImmediate's check phase), never inside
 * the macrotask that queued it. See HorseDecisionWorkerRuntime.receive.
 */
function nextEventLoopTurn(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

function asMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const child of Object.values(value as Record<string, unknown>)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

/** P14.2 worker boundary: a valid, bounded transport whose capsule names this
 * observation's table, hand number and committed hand id. Never throws. */
export function acceptedRosterBindsToHand(request: ObserveCompletedHandRequest): boolean {
  try {
    const transport = readReturnedRosterTransport(request.acceptedActorRoster);
    if (!transport || typeof request.committedHandId !== 'string') return false;
    const roster = transport.roster;
    return (
      request.handKey === `${roster.tableId}:${roster.handNumber}` &&
      request.generation === roster.handNumber &&
      request.committedHandId.toLowerCase() === roster.handId
    );
  } catch {
    return false;
  }
}

/**
 * Worker-side FIFO. The promise chain is the sole execution lane: no two
 * HorseLogic calls can interleave while they temporarily install their
 * fence-derived RNG stream or read and update worker-owned HorseMind state.
 */
/** The table a fence belongs to: the part before its first colon (the shard key). */
export const streetPrewarmTable = (fence: string): string => {
  const colon = fence.indexOf(':');
  return colon > 0 ? fence.slice(0, colon) : fence;
};

/** One report per process for a per-Horse evidence fold that threw (executeFastWithUpgradeEvidence). */
let upgradeEvidenceFoldFailureReported = false;
/** Reported once per process: the receipts-by-format split threw after the answer was sent (counted every time). */
let receiptFormatSplitFailureReported = false;

/** Did any holdem_* receipt fire in this decision's scope (one pass, no allocation beyond the Set iterator)? */
function firedAnyHoldemReceipt(fired: ReadonlySet<string>): boolean {
  for (const key of fired) if (key.startsWith('holdem_')) return true;
  return false;
}

/**
 * RECEIPTS BY FORMAT (2026-11-19, Horse Switch lane, telemetry only; swarm NLH-CASH I4 and LIGHTNING I2). The keys a
 * FAST decision's fire scope held, copied under the hand's format so a receipt's reach can be stated per format:
 *  - every holdem_* key, in every format: fmt_<c|t|l>_<key>_seen (c Classic cash, t tournament, l Lightning);
 *  - in a Lightning decision, every other key too: fmt_l_<key>_seen.
 * A trailing _seen of the key is not doubled. One count per decision in which the key fired (the scope is a set), so
 * fmt_t_<key>_seen / holdem_option_decision_tournament is the tournament share of the decisions that fired it; the
 * key's own count (fires) is unchanged. Lightning is cash: holdem_option_decision_cash and the unsplit keys keep
 * counting it, as before. The set of keys is bounded by the registered receipts (HorseDataLedger, family fmt_*).
 * receiptBasesByFormat gives the <key> part (the fmt_ key is built at its one noteFeature site). Read after the answer
 * was sent; never read by a decision.
 */
export function receiptBasesByFormat(
  fired: ReadonlySet<string>,
  format: 'cash' | 'tournament' | 'lightning'
): string[] {
  const out: string[] = [];
  for (const key of fired) {
    if (key.startsWith('fmt_')) continue;
    if (format !== 'lightning' && !key.startsWith('holdem_')) continue;
    out.push(key.endsWith('_seen') ? key.slice(0, -'_seen'.length) : key);
  }
  return out;
}

export class HorseDecisionWorkerRuntime {
  /** Private, actor-bounded read views; never included in IPC or telemetry.
   * Repeated identical fast identities are ambiguous and disable that second
   * look. Eviction/expiry retains the already-returned fast decision.
   */
  private readonly secondLookReads = new Map<
    string,
    {
      at: number;
      frame: HorseDecisionReadFrame | null;
      snapshot: FastHorseDecisionRequest;
      observerReads?: HorseObserverReadReceipt | null;
      /** SHADOW STAGE (2026-12-01): the option this decision handed to the stage and the fast answer it compares
       * against, so the second look can count when its answer moved off that answer (telemetry only). */
      staged?: StagedLook | null;
    }
  >();
  private static readonly MAX_SECOND_LOOK_READS = 128;
  private static readonly SECOND_LOOK_READ_TTL_MS = 60_000;

  /** Pending ownership cannot be displaced by later traffic or elapsed compute
   * time. Only explicit retirement/application makes an entry reclaimable.
   * Still volatile: the durable accepted-effect receipt written at the first
   * terminal transition is the only state that outlives this worker epoch. */
  private readonly issuedPlanBatches = new Map<
    string,
    {
      at: number;
      binding: HorsePlanBatchBinding;
      bindingKey: string;
      effects: HorseMindDecisionEffect[];
      effectsKey: string;
      state: 'issued' | 'ambiguous' | 'applied' | 'failed' | 'retired' | 'no_effects';
      /** Phase 15.1 receipt inputs captured at issue, never from a caller. */
      issuedBatchDigest: string;
      finalAction: Readonly<{ action: string; amount: number | null }>;
      policy: HorsePlanPolicyGeneration;
      /** The original FAST request: the receipt joins its journal decision. */
      request: FastHorseDecisionRequest | null;
    }
  >();
  /** A new worker runtime is a new epoch; receipts name the epoch they came from. */
  readonly planEpoch = randomUUID();
  private static readonly MAX_ISSUED_PLAN_BATCHES = HORSE_REQUEST_MAX_PLANS;
  private static readonly ISSUED_PLAN_BATCH_TTL_MS = 60_000;

  private issuePlanBatch(
    binding: HorsePlanBatchBinding,
    effects: HorseMindDecisionEffect[],
    at: number,
    decision: HorseDecision,
    request: FastHorseDecisionRequest
  ): HorsePlanIssueDisposition {
    for (const [key, entry] of this.issuedPlanBatches) {
      if (
        entry.state !== 'issued' &&
        at - entry.at > HorseDecisionWorkerRuntime.ISSUED_PLAN_BATCH_TTL_MS
      ) {
        this.issuedPlanBatches.delete(key);
        this.deps.noteFeature('phase15_plan_terminal_expired');
      }
    }
    const key = JSON.stringify([binding.generation, binding.fence]);
    const old = this.issuedPlanBatches.get(key);
    if (old) {
      // Neither identical nor conflicting FAST reissue can replace its original
      // local occurrence. An already applied original may still ACK idempotently.
      if (old.state === 'issued') old.state = 'ambiguous';
      return 'reissue_unavailable';
    }
    if (this.issuedPlanBatches.size >= HorseDecisionWorkerRuntime.MAX_ISSUED_PLAN_BATCHES) {
      const terminal = [...this.issuedPlanBatches].find(([, entry]) => entry.state !== 'issued');
      if (!terminal) return effects.length ? 'capacity_unavailable' : 'no_effects';
      this.issuedPlanBatches.delete(terminal[0]);
      this.deps.noteFeature('phase15_plan_terminal_evicted');
    }
    this.issuedPlanBatches.set(key, {
      at,
      binding,
      bindingKey: horsePlanBatchBindingKey(binding)!,
      effects: deepFreeze(structuredClone(effects)),
      effectsKey: horseDecisionEffectsKey(effects)!,
      state: effects.length ? 'issued' : 'no_effects',
      issuedBatchDigest: effects.length ? horsePlanIssuedBatchDigest(binding, effects)! : '',
      finalAction: Object.freeze({ action: decision.action, amount: decision.amount ?? null }),
      policy: effects.length
        ? horsePlanPolicyGenerationFromDecision(decision)
        : Object.freeze({ graph: null, candidates: Object.freeze([]) }),
      request: effects.length ? request : null,
    });
    return effects.length ? 'issued' : 'no_effects';
  }

  private readViewKey(
    request: FastHorseDecisionRequest | DeepHorseDecisionRequest,
    rng: number
  ): string {
    return JSON.stringify([
      request.generation,
      request.fence,
      request.decisionKey,
      request.decisionTimeMs,
      rng,
    ]);
  }
  private operation: Promise<void> = Promise.resolve();
  private readonly cancelled = new Map<number, 'cancelled' | 'expired'>();
  /** Requests received but not yet terminal, independent of numeric order. */
  private readonly pendingRequestIds = new Set<number>();
  private accepting = true;
  private started = false;
  private stopped = false;
  private readyPromise: Promise<HorseDecisionWorkerReadiness> | null = null;
  /** Worker-owned Phase 8 authority. Admitted once from the committed release
   * selection; never from a request. A new worker is a new epoch. */
  private readonly phase8Authority: HorseQualifiedAuthorityHolder;
  private readonly phase8GuardAuthority: HorseQualifiedAuthorityHolder;
  private phase8GuardAuthorityAdmitted = false;
  private phase8AuthorityAdmitted = false;
  private readonly featureAuthority: HorseQualifiedAuthorityHolder;
  /** 2026-11-13 STYLE READ LIVE SWITCH (HorseStyleSwitch): the source default (off) unless a source is supplied. */
  private get styleSwitch(): StyleSwitchHolder {
    return (this.styleSwitchHolder ??=
      this.deps.styleSwitch ??
      new StyleSwitchHolder(ABSENT_STYLE_SWITCH_SOURCE, (f) => this.deps.noteFeature(f)));
  }
  private styleSwitchHolder: StyleSwitchHolder | undefined;
  /** 2026-11-14 (HorseOptionSwitch): nothing switched (every release default) unless a source is supplied. */
  /**
   * THE READ VIEW SEES THE OPTION THE DECISION WILL RUN (2026-11-15). The observer reads carry the durable shown river
   * record (and, for holdemProfileCompletenessCap, the incomplete-row names) into the decision's detached state only for a decision whose options turn that option on
   * (observerReads.run). The live option switch delivers its value inside the worker, after the request was built,
   * so the read view is given the EFFECTIVE value: the switch row when there is one (on or off), else the request's
   * own. With no row for the option the request's own options are returned, so nothing changes.
   */
  private readViewOpts(request: FastHorseDecisionRequest): FastHorseDecisionRequest['opts'] {
    // The options whose evidence the observer reads carry only when the decision's options turn them on.
    const carried = ['styleLongShownMemory', 'holdemProfileCompletenessCap'] as const;
    let switched: Partial<Record<(typeof carried)[number], boolean | undefined>>;
    try {
      // fleet-wide, like the decision's own read of the switched set
      const readViewStates = this.optionSwitch.refresh(performance.now());
      switched = optionSwitchDecisionOpts(readViewStates);
    } catch {
      return request.opts;
    }
    let opts = request.opts;
    for (const name of carried) {
      const value = switched[name];
      if (value === undefined || value === (request.opts?.[name] === true)) continue;
      opts = { ...opts, [name]: value };
    }
    // Only the options are handed on. The request object itself is never copied: the observer view is stored under
    // the original object, and the receipt, the history acknowledgement and every effect commit look it up there.
    return opts;
  }

  private get optionSwitch(): OptionSwitchHolder {
    return (this.optionSwitchHolder ??=
      this.deps.optionSwitch ??
      new OptionSwitchHolder(ABSENT_OPTION_SWITCH_SOURCE, (f) => this.deps.noteFeature(f)));
  }
  private optionSwitchHolder: OptionSwitchHolder | undefined;
  private get optionShadowBudget(): OptionShadowBudget {
    return (this.optionShadowBudgetHolder ??= new OptionShadowBudget(
      this.deps.optionShadowPerMinute ??
        optionShadowPerMinute(
          typeof process !== 'undefined' ? process.env?.HORSE_OPTION_SHADOW_PER_MINUTE : undefined
        )
    ));
  }
  private optionShadowBudgetHolder: OptionShadowBudget | undefined;
  /** 2026-11-20 SHADOW STAGE: this worker's latency breakers and Horse-only cap (HorseOptionShadowStage). */
  private readonly optionShadowStageGuard = new OptionShadowStageGuard();
  /** The one staged re-decision waiting for its answered decision's job to end (scheduleOptionShadowStage). */
  private optionShadowStageDeferred: OptionShadowStageDeferred | null = null;
  /** RARE-SPOT ADMISSION (2026-12-01): eligible picks held across a backlog, oldest first (at most
   *  OPTION_SHADOW_STAGE_ELIGIBLE_HELD). */
  private optionShadowStageHeld: OptionShadowStageDeferred[] = [];
  /** The acted decide's GC profile while it runs (noteDecideGc); see startGcProfile. */
  private openDecideGc: HorseDecisionGcProfile | null = null;
  /** OPPONENT RECORD LONG WINDOW: the window the runtime settings named (null: the default, nothing written or loaded). */
  private ownRecordWindow: { longDays: number; halfLifeDays: number } | null = null;
  private ownRecordLoad: 'idle' | 'loading' | 'loaded' | 'failed' = 'idle';
  private ownRecordQueue: OwnRecordRow[] = [];
  private ownRecordFlushing = false;
  private ownRecordLastFlushMs = 0;
  /** Jobs this worker has started: a staged re-decision runs only if no job started since its decision's. */
  private laneJobs = 0;
  /**
   * Staged receipts made since the last journaled decision (at most STAGED_RECEIPTS_HELD; older ones are dropped
   * and counted). They ride in the NEXT decision record this worker journals, field stagedOptionShadowReceipts.
   */
  private stagedOptionShadowReceipts: StagedOptionShadowReceipt[] = [];
  /**
   * 2026-11-15 (owner rule 11:26, every option switchable live): the registered options that are PROCESS switches
   * rather than decision options: fixedLimitBetsAreNeverProbes, read by HorseMind.observe wherever it
   * counts, inside a decision or not, and (2026-11-21) styleShiftReleaseIsNoiseAware, read by the exploit learner
   * and the gear-shift gate. The read is the decision's own holder on the same clock (it re-reads only
   * when the poll window has passed), so an off row reaches the counts at the next job, and no row, an unreadable,
   * invalid or stale read put back the source default, never the last value.
   */
  private applyProcessSwitches(): void {
    const states = this.optionSwitch.refresh(performance.now());
    const opts = optionSwitchDecisionOpts(states);
    HorseMind.applyFixedLimitBetsAreNeverProbesOption(opts);
    HorseMind.applyStyleShiftReleaseIsNoiseAwareOption(opts);
  }
  private featureAuthorityAdmitted = false;
  private tournamentFlagAdmission: HorseTournamentFlagAdmission | null = null;
  /** v53PloTourneyIcm is worker-owned: on only inside an admitted card's
   * domain. A request can never turn it on; an offline benchmark worker keeps
   * its explicit caller arm, exactly as the cash feature flags do. */
  private tournamentFlagOn(request: FastHorseDecisionRequest | DeepHorseDecisionRequest): boolean {
    if (this.deps.offlineFeatureFlags === true) return request.opts?.v53PloTourneyIcm === true;
    if (!this.tournamentFlagAdmission) {
      try {
        this.tournamentFlagAdmission = this.deps.admitTournamentFlagAuthority?.() ?? {
          status: 'refused',
          reason: 'unselected',
        };
      } catch {
        this.tournamentFlagAdmission = { status: 'refused', reason: 'missing_evidence' };
      }
    }
    return admittedTournamentFlag(this.tournamentFlagAdmission, request.gameState);
  }
  private featureAdmission(request: FastHorseDecisionRequest | DeepHorseDecisionRequest): {
    flags: HorseFeatureFlags;
    receipt: HorseDecision['featureAuthority'];
  } {
    if (!this.featureAuthorityAdmitted) {
      this.featureAuthorityAdmitted = true;
      try {
        this.featureAuthority.apply(
          this.deps.admitFeatureAuthority?.() ?? {
            status: 'refused',
            reason: 'unselected',
            transient: false,
          }
        );
      } catch {
        this.featureAuthority.apply({
          status: 'refused',
          reason: 'unreadable_evidence',
          transient: true,
        });
      }
    }
    if (this.deps.offlineFeatureFlags === true)
      return {
        flags: Object.fromEntries(
          HORSE_FEATURE_FLAGS.map((k) => [k, request.opts?.[k] === true])
        ) as HorseFeatureFlags,
        receipt: undefined,
      };
    const a = this.featureAuthority.current(),
      receipt = this.featureAuthority.receipt();
    const verdict = horseFeatureDomainVerdict(
      a,
      this.featureAuthority.verdict(receipt, Date.now()) === 'usable',
      request.gameState,
      request.opts
    );
    // Only a selected authority has a domain to be inside or outside of.
    if (verdict.status === 'admitted')
      this.deps.noteFeature('horse_feature_authority_admitted_in_domain');
    else if (verdict.reason === 'outside_admitted_domain')
      this.deps.noteFeature('horse_feature_authority_outside_admitted_domain');
    else if (verdict.reason !== 'no_authority')
      this.deps.noteFeature(`horse_feature_authority_refused_${verdict.reason}`);
    const flags = verdict.flags;
    const domain = a?.featureDomain;
    return {
      flags,
      receipt:
        Object.values(flags).some(Boolean) && domain && a?.featureCompositionDigest
          ? {
              version: 'horse-feature-decision-v1',
              authority: receipt,
              flags,
              domain,
              compositionDigest: a.featureCompositionDigest,
            }
          : undefined,
    };
  }
  private readonly phase10Authority: HorseQualifiedAuthorityHolder;
  private phase10AuthorityAdmitted = false;
  private readonly phase11Authority: Readonly<
    Record<OmahaPolicyVariant, HorseQualifiedAuthorityHolder>
  >;
  private phase11AuthorityAdmitted = false;
  private readonly phase12Authority: Readonly<
    Record<RemainingPolicyVariant, HorseQualifiedAuthorityHolder>
  >;
  private phase12AuthorityAdmitted = false;
  private readonly phase13Authority: Readonly<Record<JointVariant, HorseQualifiedAuthorityHolder>>;
  private phase13AuthorityAdmitted = false;
  private readonly phase14Authority: Readonly<Record<string, HorseQualifiedAuthorityHolder>>;
  private readonly phase14Catalogs = new Map<string, Readonly<CorrectiveKernelCatalog>>();
  private phase14AuthorityAdmitted = false;
  /** Bounded idle-time prewarm cache (board texture + solver cell matrix). */
  private readonly prewarmedStreets = new Map<string, string | null>();
  /** Each observer's own public history; no floor-wide read inheritance. */
  private readonly observerReads = new HorseObserverReads();
  constructor(
    private readonly emitResponse: (message: HorseDecisionWorkerResponse) => void,
    private readonly deps: HorseDecisionWorkerDependencies = defaultHorseDecisionWorkerDependencies,
    /** Test seam; production always yields to a real event-loop turn. */
    private readonly turnEventLoop: () => Promise<void> = nextEventLoopTurn,
    /** Offline/test construction only. Never accepted in an IPC request;
     * production uses fresh epochs and its ordinary qualified admissions. */
    authorityHolder: HorseDecisionWorkerAuthorityHolderFactory = (
      _owner,
      _variant,
      version,
      epoch
    ) => new HorseQualifiedAuthorityHolder(epoch, version)
  ) {
    armWorkerWatchcounterRelay(true);
    installOmahaTurn4bHudProviders();
    this.featureAuthority = authorityHolder(
      'features',
      null,
      HORSE_FEATURE_AUTHORITY_VERSION,
      randomUUID()
    );
    this.phase8Authority = authorityHolder('phase8', null, PHASE8_POLICY.version, randomUUID());
    this.phase8GuardAuthority = authorityHolder(
      'phase8_guard',
      null,
      CATASTROPHE_GUARD_VERSION,
      randomUUID()
    );
    this.phase10Authority = authorityHolder(
      'phase10',
      null,
      PLO4_POLICY_PACK.version,
      randomUUID()
    );
    const phase11Epoch = randomUUID();
    this.phase11Authority = Object.freeze(
      Object.fromEntries(
        HORSE_PHASE11_VARIANTS.map((variant) => [
          variant,
          authorityHolder('phase11', variant, OMAHA_VARIANT_PACKS[variant].version, phase11Epoch),
        ])
      ) as Record<OmahaPolicyVariant, HorseQualifiedAuthorityHolder>
    );
    const phase12Epoch = randomUUID();
    this.phase12Authority = Object.freeze(
      Object.fromEntries(
        HORSE_PHASE12_VARIANTS.map((variant) => [
          variant,
          authorityHolder(
            'phase12',
            variant,
            REMAINING_VARIANT_PACKS[variant].version,
            phase12Epoch
          ),
        ])
      ) as Record<RemainingPolicyVariant, HorseQualifiedAuthorityHolder>
    );
    const phase13Epoch = randomUUID();
    this.phase13Authority = Object.freeze(
      Object.fromEntries(
        HORSE_PHASE13_VARIANTS.map((variant) => [
          variant,
          authorityHolder(
            'phase13',
            variant,
            horsePhase13ContinuationVersion(variant),
            phase13Epoch
          ),
        ])
      ) as Record<JointVariant, HorseQualifiedAuthorityHolder>
    );
    const phase14Epoch = randomUUID();
    this.phase14Authority = Object.freeze(
      Object.fromEntries(
        HORSE_PHASE14_DOMAINS.map((domain) => [
          domain,
          authorityHolder(
            'phase14',
            domain,
            horsePhase14ContinuationVersion(domain, horsePhase14RunningCatalogVersion(domain)),
            phase14Epoch
          ),
        ])
      )
    );
  }

  start(): Promise<HorseDecisionWorkerReadiness> {
    if (this.readyPromise) return this.readyPromise;
    this.started = true;
    this.admitPhase8Authority();
    this.admitPhase8GuardAuthority();
    this.admitPhase10Authority();
    this.admitPhase11Authority();
    this.admitPhase12Authority();
    this.admitPhase13Authority();
    this.admitPhase14Authority();
    // The admitted state of every authority is counted only once the owned
    // services have started: telemetry is armed by startServices, and a count
    // taken before that is silently dropped (no phaseN_authority_worker_*
    // counter had ever reached horse_brain_telemetry before this).
    this.readyPromise = this.deps.startServices().then((readiness) => {
      try {
        this.deps.warmUp?.();
      } catch {
        /* a warm-up never stops a worker */
      }
      const saved = this.deps.publicProfileBootstrap?.();
      if (saved && !this.observerReads.bootstrapPublicProfiles(saved))
        this.deps.noteFeature('horse_pooled_public_bootstrap_refused');
      const floorBoot = this.deps.exploitFloorBootstrap?.();
      if (floorBoot) this.observerReads.bootstrapFloorExploitReads(floorBoot);
      this.noteAuthorityAdmissions();
      return { ...readiness, phase8GuardAuthority: this.phase8GuardAuthority.receipt() };
    });
    void this.readyPromise
      .then((readiness) => this.send({ type: 'READY', ...readiness }))
      .catch((error) => {
        this.accepting = false;
        this.send({ type: 'ERROR', requestId: null, message: asMessage(error) });
      });
    return this.readyPromise;
  }

  private send(message: HorseDecisionWorkerResponse): void {
    const deltas = drainBrainWatchcounterDeltas();
    if (deltas.length > 0 && message.type !== 'STOPPED' && message.type !== 'ERROR') {
      this.emitResponse({
        ...message,
        watchcounterDeltas: deltas,
      } as unknown as HorseDecisionWorkerResponse);
      return;
    }
    if (deltas.length > 0) {
      this.emitResponse({
        type: 'WATCHCOUNTER_DELTA',
        watchcounterDeltas: deltas,
      });
    }
    this.emitResponse(message);
  }

  private executeStreetPrewarm(raw: {
    fence?: unknown;
    street?: unknown;
    board?: unknown;
    variant?: unknown;
    mode?: unknown;
    effectiveStackBB?: unknown;
  }): void {
    if (!this.accepting || this.stopped || this.pendingRequestIds.size > 0) return;
    if (!Array.isArray(raw.board) || raw.board.length < 3 || raw.board.length > 5) return;
    const street =
      raw.street === 'flop' || raw.street === 'turn' || raw.street === 'river'
        ? raw.street
        : raw.board.length === 3
          ? 'flop'
          : raw.board.length === 4
            ? 'turn'
            : 'river';
    const fence = typeof raw.fence === 'string' ? raw.fence : 'table';
    const variant =
      typeof raw.variant === 'string' && raw.variant.trim() ? raw.variant.toLowerCase() : 'nlh';
    const mode = raw.mode === 'tournament' ? 'tournament' : 'cash';
    const boardCards = raw.board as Array<{ rank: string; suit: string }>;
    const boardKey = `${streetPrewarmTable(fence)}|${street}|${boardCards
      .map((c) => `${String(c?.rank ?? '')}${String(c?.suit ?? '')}`)
      .join('')}`;
    if (this.prewarmedStreets.has(boardKey)) return;
    const savedRng = this.deps.saveRng();
    try {
      const tex = textureClass(boardCards as never);
      if (this.prewarmedStreets.size >= 256) {
        const oldest = this.prewarmedStreets.keys().next().value;
        if (oldest !== undefined) this.prewarmedStreets.delete(oldest);
      }
      this.prewarmedStreets.set(boardKey, tex);
      // What a prewarm warms is the board texture memo above, nothing else.
      // It used to end with a V31 cell lookup given arguments that are not
      // that function's parameters; the lookup matched no key, returned null
      // and warmed nothing (removed 2026-11-12). effectiveStackBB is still
      // accepted on the message and is unused.
      noteHorseStreetPrewarm(variant, mode, street);
    } catch {
      /* idle prewarm never fails the worker */
    } finally {
      this.deps.restoreRng(savedRng);
    }
    const deltas = drainBrainWatchcounterDeltas();
    if (deltas.length > 0) {
      this.emitResponse({
        type: 'WATCHCOUNTER_DELTA',
        watchcounterDeltas: deltas,
      });
    }
  }

  receive(message: HorseDecisionWorkerRequest): void {
    if (message.type === 'PREWARM_STREET') {
      if (!this.accepting || this.stopped || this.pendingRequestIds.size > 0) return;
      this.operation = this.operation
        .then(async () => {
          try {
            await this.turnEventLoop();
          } catch {
            /* yield guard */
          }
          this.executeStreetPrewarm(message as unknown as Record<string, unknown>);
        })
        .catch(() => undefined);
      return;
    }

    if (message.type === 'CANCEL') {
      // A cancellation delivered after synchronous work returned is a normal
      // race. Retain it only while that exact request is known pending. This
      // remains correct when a priority effect commit overtakes queued work.
      if (
        this.pendingRequestIds.has(message.requestId) &&
        !this.cancelled.has(message.requestId) &&
        (message.reason === undefined || ['cancelled', 'expired'].includes(message.reason))
      )
        this.cancelled.set(message.requestId, message.reason ?? 'cancelled');
      return;
    }

    if (message.type === 'SHUTDOWN') {
      if (this.stopped) return;
      this.accepting = false;
      this.operation = this.operation
        .then(() => this.shutdown())
        .catch((error) => {
          this.send({ type: 'ERROR', requestId: null, message: asMessage(error) });
        });
      return;
    }

    if (!this.accepting) {
      this.send({
        type: 'ERROR',
        requestId: message.requestId,
        generation: message.generation,
        fence: message.fence,
        message: 'horse decision worker is stopping',
      });
      return;
    }

    if (!this.started) void this.start();
    if (this.pendingRequestIds.has(message.requestId)) {
      this.send({
        type: 'ERROR',
        requestId: message.requestId,
        generation: message.generation,
        fence: message.fence,
        message: 'duplicate horse decision worker request id',
      });
      return;
    }
    this.pendingRequestIds.add(message.requestId);
    /*
     * ONE JOB PER EVENT-LOOP TURN (2026-09-11)
     *
     * The client now posts several jobs ahead of the one running (client.ts,
     * "ONE LANE, NOT ONE MESSAGE AT A TIME"). Node hands a port's queued
     * messages to JS back to back - up to max(queued, 1000) per wake-up,
     * draining microtasks after each - so chaining execute() straight onto
     * this promise would run a whole window of synchronous HorseLogic without
     * a single event-loop turn in between. The governor's one-second sampler,
     * the mind-persistence and telemetry flush timers and every CANCEL would
     * wait behind it, and under a standing backlog the port need never empty.
     * Each job therefore starts on its own turn, after timers and newly
     * arrived messages have run - exactly the rhythm this worker had when the
     * client posted one job at a time. FIFO is unchanged: the chain is still
     * the only execution lane. The yield can never reject the chain.
     */
    this.operation = this.operation
      .then(async () => {
        try {
          await this.turnEventLoop();
        } catch {
          /* a failed yield must never stall or reject the only lane */
        }
      })
      .then(() => this.execute(message));
  }

  /** Test seam and graceful-worker close join. */
  async drain(): Promise<void> {
    // the lane can grow while it is joined (a staged shadow re-decision is put on it when its job ends)
    let joined: Promise<void>;
    do {
      joined = this.operation;
      await joined;
    } while (joined !== this.operation);
  }

  private async execute(request: HorseDecisionJobRequest): Promise<void> {
    this.laneJobs++;
    let admitted: HorseLifecycleRequest | undefined;
    try {
      await this.readyPromise;
      try {
        this.assertEnvelope(request);
      } catch (error) {
        // A malformed snapshot belongs to one table/turn. Marking this
        // rejection explicitly lets the client take that caller's legal
        // fail-safe action without restarting the process-wide worker. Errors
        // after this boundary still mean runtime/execution corruption and are
        // deliberately emitted without `recoverable` below.
        this.send({
          type: 'ERROR',
          requestId: request.requestId,
          generation: request.generation,
          fence: request.fence,
          message: asMessage(error),
          recoverable: true,
        });
        return;
      }
      if (isHorseLifecycleRequest(request))
        admitted = this.admitLifecycle(request, 'worker_compute');
      const cancellation = this.cancelled.get(request.requestId);
      if (cancellation) {
        if (admitted) this.terminalLifecycle(admitted, cancellation);
        this.send({
          type: 'CANCELLED',
          requestId: request.requestId,
          generation: request.generation,
          fence: request.fence,
        });
        return;
      }

      // FIXED-LIMIT BETS ARE NEVER PROBES, live switch (2026-11-15): set this thread's process switch from the
      // registry before the job runs, so everything it counts (the read view's history, the in-decision
      // observation, the completed-hand learner and the persisted memory) counts with one value.
      this.applyProcessSwitches();
      let outcome: HorseLifecycleOutcome = 'success';
      if (request.type === 'DECIDE_FAST')
        outcome = (
          this.deps.runDecisionReadView ?? this.observerReads.run.bind(this.observerReads)
        )(request, () => this.executeFastWithUpgradeEvidence(request), this.readViewOpts(request));
      else if (request.type === 'DECIDE_DEEP') outcome = this.executeDeep(request);
      else if (request.type === 'OBSERVE_REQUEST_RETIREMENT') {
        // Canonical shape and attribution are checked without executing a
        // policy. The origin explicitly says it never reached compute dispatch.
        admitted = this.admitLifecycle(request.retiredRequest, 'client_not_dispatched');
        outcome = request.outcome;
        this.send({
          type: 'ACK',
          requestId: request.requestId,
          generation: request.generation,
          fence: request.fence,
          operation: 'OBSERVE_REQUEST_RETIREMENT',
        });
      } else if (request.type === 'OBSERVE_COMPLETED_HAND') this.executeObservation(request);
      else if (request.type === 'COMMIT_DECISION_EFFECTS') this.executeEffectCommit(request);
      else if (request.type === 'RETIRE_DECISION_EFFECTS') this.executeEffectRetirement(request);
      else if (request.type === 'OBSERVE_EXECUTION') {
        try {
          this.deps.journalExecution?.(request.witness);
        } catch {
          this.deps.noteFeature('phase15_journal_capture_unavailable');
        }
        this.send({
          type: 'ACK',
          requestId: request.requestId,
          generation: request.generation,
          fence: request.fence,
          operation: 'OBSERVE_EXECUTION',
        });
      } else if (request.type === 'OBSERVE_DISCARD_EXECUTION') {
        try {
          this.deps.journalDiscardExecution?.(request.execution);
        } catch {
          this.deps.noteFeature('phase15_journal_discard_capture_unavailable');
        }
        this.send({
          type: 'ACK',
          requestId: request.requestId,
          generation: request.generation,
          fence: request.fence,
          operation: 'OBSERVE_DISCARD_EXECUTION',
        });
      } else if (request.type === 'DECIDE_DISCARD') this.executeDiscard(request);
      else this.executeStatus(request);
      if (admitted) this.terminalLifecycle(admitted, outcome);
    } catch (error) {
      if (admitted) this.terminalLifecycle(admitted, 'exception');
      this.send({
        type: 'ERROR',
        requestId: request.requestId,
        generation: request.generation,
        fence: request.fence,
        message: asMessage(error),
      });
    } finally {
      this.cancelled.delete(request.requestId);
      this.pendingRequestIds.delete(request.requestId);
      // SHADOW STAGE (2026-11-20): this job has ended and been answered; only now may its staged pick be scheduled
      this.scheduleOptionShadowStage();
    }
  }

  private admitLifecycle(
    request: HorseLifecycleRequest,
    origin: HorseLifecycleOrigin
  ): HorseLifecycleRequest | undefined {
    if (!(this.deps.journalEnabled?.() ?? true) || !this.deps.journalLifecycle) return;
    try {
      // Capture the original validated bytes before mutable policy work.
      const snapshot: HorseLifecycleRequest = JSON.parse(horseJournalJson(request));
      horseLifecycleKeys(snapshot);
      this.deps.journalLifecycle(snapshot, {
        version: 1,
        phase: 'requested',
        request: snapshot,
        requestDigest: horseLifecycleRequestDigest(snapshot),
        origin,
      });
      return snapshot;
    } catch {
      this.deps.noteFeature('phase15_journal_capture_unavailable');
      return;
    }
  }

  private terminalLifecycle(request: HorseLifecycleRequest, outcome: HorseLifecycleOutcome): void {
    try {
      this.deps.journalLifecycle?.(request, {
        version: 1,
        phase: 'terminal',
        requestDigest: horseLifecycleRequestDigest(request),
        outcome,
      });
    } catch {
      this.deps.noteFeature('phase15_journal_capture_unavailable');
    }
  }

  private assertEnvelope(request: HorseDecisionJobRequest): void {
    if (!Number.isSafeInteger(request.requestId) || request.requestId <= 0) {
      throw new Error('requestId must be a positive safe integer');
    }
    if (!Number.isSafeInteger(request.generation) || request.generation < 0) {
      throw new Error('generation must be a non-negative safe integer');
    }
    if (typeof request.fence !== 'string' || request.fence.length === 0) {
      throw new Error('fence must be a non-empty string');
    }
    if (request.type === 'OBSERVE_REQUEST_RETIREMENT') {
      if (
        !request.retiredRequest ||
        !isHorseLifecycleRequest(request.retiredRequest) ||
        !['cancelled', 'expired'].includes(request.outcome) ||
        request.retiredRequest.requestId >= request.requestId ||
        request.retiredRequest.generation !== request.generation ||
        request.retiredRequest.fence !== request.fence ||
        this.pendingRequestIds.has(request.retiredRequest.requestId)
      )
        throw Error('invalid private Horse request retirement');
      this.assertEnvelope(request.retiredRequest);
      horseLifecycleKeys(request.retiredRequest);
    }
    if (
      (request.type === 'DECIDE_FAST' || request.type === 'DECIDE_DEEP') &&
      (!Number.isFinite(request.decisionTimeMs) || request.decisionTimeMs < 0)
    ) {
      throw new Error('decisionTimeMs must be a finite epoch');
    }
    if (
      (request.type === 'DECIDE_FAST' || request.type === 'DECIDE_DEEP') &&
      request.opts &&
      ('mindObservationHand' in request.opts ||
        'mindPlanContext' in request.opts ||
        'gtoV31DatasetChecksum' in request.opts ||
        'onGtoV31Decision' in request.opts ||
        request.opts.phase8Postflop === 'candidate' ||
        request.opts.phase10Plo4 === 'candidate' ||
        request.opts.phase11Omaha === 'candidate' ||
        request.opts.phase12Remaining === 'candidate' ||
        'phase12EvidenceMode' in request.opts ||
        request.opts.phase13Joint === 'candidate' ||
        'phase13EvidenceMode' in request.opts ||
        'phase14Corrective' in request.opts ||
        'phase14EvidenceMode' in request.opts ||
        (request.opts.phase14 !== undefined && request.opts.phase14 !== 'off') ||
        'phase11EvidenceMode' in request.opts ||
        'phase10EvidenceMode' in request.opts)
    ) {
      throw new Error('offline candidate controls are forbidden in live decision requests');
    }
    if (request.type === 'DECIDE_FAST' || request.type === 'DECIDE_DEEP') {
      this.assertCanonicalDecisionSnapshot(request);
    }
    if (
      request.type === 'DECIDE_DEEP' &&
      (!Number.isInteger(request.rngBefore) ||
        request.rngBefore < 0 ||
        request.rngBefore > 0xffffffff)
    ) {
      throw new Error('rngBefore must be an unsigned 32-bit integer');
    }
    if (
      request.type === 'DECIDE_DEEP' &&
      (!Number.isFinite(request.deepEquity) || request.deepEquity <= 1)
    )
      throw Error('deepEquity must be finite and greater than one');
    if (request.type === 'COMMIT_DECISION_EFFECTS') {
      if (
        !horseDecisionEffectsAreValid(request.effects) ||
        !horsePlanBatchBindingIsValid(request.planBinding) ||
        request.planBinding.fastRequestId >= request.requestId ||
        request.planBinding.generation !== request.generation ||
        request.planBinding.fence !== request.fence
      ) {
        throw new Error('invalid decision effects: expected at most 16 bounded plan records');
      }
      if (!horsePlanAcceptanceIsValid(request.acceptance, request.planBinding))
        throw Error('invalid Horse plan acceptance');
    }
    if (
      request.type === 'RETIRE_DECISION_EFFECTS' &&
      (!horsePlanBatchBindingIsValid(request.planBinding) ||
        request.planBinding.fastRequestId >= request.requestId ||
        request.planBinding.generation !== request.generation ||
        request.planBinding.fence !== request.fence ||
        !['decision_finalized', 'caller_settled', 'commit_unconfirmed'].includes(request.reason))
    )
      throw Error('invalid Horse plan retirement');
    if (request.type === 'OBSERVE_EXECUTION') {
      const witness = request.witness;
      if (
        !witness ||
        witness.version !== 'horse-execution-witness-v4' ||
        witness.executionStatus === 'pending' ||
        witness.identity?.fence !== request.fence ||
        witness.identity?.generation !== request.generation ||
        horseJournalJson(witness).length > 65536
      )
        throw Error('invalid terminal Horse execution journal record');
    }
    if (request.type === 'DECIDE_DISCARD') {
      if (!Array.isArray(request.cards) || request.cards.length !== 3) {
        throw new Error('pineapple discard requires exactly three cards');
      }
      if (!Array.isArray(request.communityCards) || request.communityCards.length !== 3) {
        throw new Error('pineapple discard requires the exact three-card flop');
      }
      if (request.gameVariant !== 'pineapple') {
        throw new Error('pineapple discard requires the canonical pineapple variant');
      }
      const ranks = new Set(['2', '3', '4', '5', '6', '7', '8', '9', 'T', 'J', 'Q', 'K', 'A']);
      const suits = new Set(['clubs', 'diamonds', 'hearts', 'spades']);
      const known = [...request.cards, ...request.communityCards];
      if (
        known.some((card) => !card || !ranks.has(card.rank) || !suits.has(card.suit)) ||
        new Set(known.map((card) => `${card.rank}:${card.suit}`)).size !== known.length
      ) {
        throw new Error('pineapple discard requires six distinct physical cards');
      }
    }
    if (request.type === 'OBSERVE_DISCARD_EXECUTION') {
      validateHorseDiscardExecution(request.execution);
      if (
        request.execution.request.generation !== request.generation ||
        request.execution.request.fence !== request.fence ||
        horseJournalJson(request.execution).length > 65536
      )
        throw Error('invalid private Horse discard execution envelope');
    }
  }

  /** Runtime law at the structured-clone boundary; TypeScript cannot enforce it. */
  private assertCanonicalDecisionSnapshot(
    request: FastHorseDecisionRequest | DeepHorseDecisionRequest
  ): void {
    const gs = request.gameState;
    if (!/^phase5-v1:[0-9a-f]{64}$/.test(request.decisionKey)) {
      throw new Error('decisionKey must be a Phase 5 canonical state digest');
    }
    if (gs.stateSchemaVersion !== 1) throw new Error('horse state schema version 1 is required');
    if (gs.heroSeat !== request.player.seat || gs.currentPlayerSeat !== request.player.seat) {
      throw new Error('horse state hero/current seat does not match the decision player');
    }
    if (!Array.isArray(gs.players) || gs.players.length < 1) {
      throw new Error('horse state must include every public seat including hero');
    }
    const seats = new Set<number>();
    const userIds = new Set<string>();
    for (const seat of gs.players) {
      if (!Number.isSafeInteger(seat.seat) || seat.seat < 1 || seats.has(seat.seat)) {
        throw new Error('horse state public seats must be unique positive integers');
      }
      if (
        typeof seat.user_id !== 'string' ||
        seat.user_id.length === 0 ||
        userIds.has(seat.user_id)
      ) {
        throw new Error('horse state public user ids must be unique and non-empty');
      }
      seats.add(seat.seat);
      userIds.add(seat.user_id);
      if (
        !Number.isFinite(seat.stack) ||
        seat.stack < 0 ||
        !Number.isFinite(seat.bet) ||
        seat.bet < 0 ||
        !Number.isFinite(seat.totalInvested) ||
        seat.totalInvested < 0
      ) {
        throw new Error('horse state public chip values must be finite and non-negative');
      }
    }
    const publicHero = gs.players.find((seat) => seat.seat === gs.heroSeat);
    if (gs.dealtSeatIds !== undefined)
      validateDealtSeatCensus(gs.players, request.player.seat, gs.dealtSeatIds);
    // The posted blind seats (HorseGameStateV2.blindSeats). Absent on snapshots
    // that predate the field and null on a hand that posted none; otherwise
    // public seats, the small blind null only when it is dead.
    if (gs.blindSeats !== undefined && gs.blindSeats !== null) {
      const raw: unknown = gs.blindSeats;
      const blinds: Record<string, unknown> =
        raw && typeof raw === 'object' && !Array.isArray(raw) ? { ...raw } : {};
      const known = (seat: unknown) => Number.isSafeInteger(seat) && seats.has(seat as number);
      if (
        Object.keys(blinds).length !== 2 ||
        !Object.hasOwn(blinds, 'smallBlind') ||
        !known(blinds.bigBlind) ||
        !(
          blinds.smallBlind === null ||
          (known(blinds.smallBlind) && blinds.smallBlind !== blinds.bigBlind)
        )
      )
        throw new Error('horse state blind seats must be public seats');
    }
    if (
      (gs.chipUnit !== undefined || gs.asset !== undefined) &&
      (!['chips', 'diamonds'].includes(gs.asset ?? '') ||
        gs.chipUnit !== (gs.asset === 'diamonds' || gs.gameMode === 'tournament' ? 1 : 0.01))
    )
      throw new Error('horse state settlement chip rules are invalid');
    if (!publicHero || publicHero.user_id !== request.player.user_id) {
      throw new Error('horse state must include the same public hero identity');
    }
    if (
      !Number.isFinite(request.player.stack) ||
      request.player.stack < 0 ||
      !Number.isFinite(request.player.bet) ||
      request.player.bet < 0 ||
      !Number.isFinite(request.player.totalInvested) ||
      request.player.totalInvested < 0 ||
      Math.abs(publicHero.stack - request.player.stack) > 0.005 ||
      Math.abs(publicHero.bet - request.player.bet) > 0.005 ||
      Math.abs(publicHero.totalInvested - request.player.totalInvested) > 0.005 ||
      publicHero.is_folded !== request.player.is_folded ||
      publicHero.is_all_in !== request.player.is_all_in ||
      publicHero.is_sitting_out !== request.player.is_sitting_out
    ) {
      throw new Error('horse state public hero does not match the private decision player');
    }
    if (
      gs.players.some(
        (seat) =>
          !Array.isArray(seat.cards) ||
          seat.cards.length !== 0 ||
          (seat.knownDeadCards !== undefined &&
            (!Array.isArray(seat.knownDeadCards) || seat.knownDeadCards.length !== 0))
      )
    ) {
      throw new Error('horse state contains private seat cards');
    }
    if (!horsePolicyRegistration(gs.gameVariant))
      throw new Error('horse state gameVariant has no canonical policy owner');
    const expectedRules = horseVariantRulesFor(gs.gameVariant);
    const rules = gs.variantRules;
    if (
      !rules ||
      !Number.isSafeInteger(rules.holeCardsDealt) ||
      !['any', 'exactly_two', 'discard_to_two'].includes(rules.holeCardsUse) ||
      !['any', 'exactly_three'].includes(rules.boardCardsUse) ||
      !Number.isSafeInteger(rules.deckSize) ||
      typeof rules.splitLow8OrBetter !== 'boolean' ||
      rules.holeCardsDealt !== expectedRules.holeCardsDealt ||
      rules.holeCardsUse !== expectedRules.holeCardsUse ||
      rules.boardCardsUse !== expectedRules.boardCardsUse ||
      rules.deckSize !== expectedRules.deckSize ||
      rules.splitLow8OrBetter !== expectedRules.splitLow8OrBetter
    ) {
      throw new Error('horse state variant rules do not match gameVariant');
    }
    if (!Array.isArray(request.player.cards)) {
      throw new Error('horse state requires hero private cards');
    }
    if (gs.gameVariant === 'pineapple' && gs.stage === 'pineapple_discard') {
      throw new Error('horse fast decisions cannot run during the pineapple discard round');
    }
    // Crazy Pineapple deals three cards preflop, then returns to the ordinary
    // FLOP betting stage after every live seat has discarded to two. The
    // previous validator only recognized turn/river as post-discard streets,
    // so the first legal flop decision killed the process-wide worker. Bind
    // the two-card state to the controller's authoritative discard record;
    // accepting either card count generically would hide a real wiring fault.
    const pineapplePostDiscard =
      gs.gameVariant === 'pineapple' &&
      (gs.stage === 'flop' || gs.stage === 'turn' || gs.stage === 'river');
    const expectedHoleCards = pineapplePostDiscard ? 2 : expectedRules.holeCardsDealt;
    if (request.player.cards.length !== expectedHoleCards) {
      throw new Error('horse state hero card count does not match variant/street rules');
    }
    if (
      pineapplePostDiscard &&
      (!Array.isArray(gs.actionHistory) ||
        !gs.actionHistory.some(
          (action) =>
            action.userId === request.player.user_id &&
            action.action === 'discard' &&
            action.stage === 'pineapple_discard'
        ))
    ) {
      throw new Error('horse state pineapple post-discard cards lack authoritative discard proof');
    }
    const validRanks = new Set(['2', '3', '4', '5', '6', '7', '8', '9', 'T', 'J', 'Q', 'K', 'A']);
    const validSuits = new Set(['clubs', 'diamonds', 'hearts', 'spades']);
    const knownDead = request.player.knownDeadCards ?? [];
    if (
      !Array.isArray(knownDead) ||
      !Array.isArray(gs.communityCards) ||
      knownDead.length !== (pineapplePostDiscard ? 1 : 0)
    ) {
      throw new Error('horse state known discard or physical cards are invalid');
    }
    // Every currently registered betting policy is a community-board game.
    // Pineapple discard has its separate three-card request validator above;
    // unsupported draw/stud variants are refused by the registry before here.
    const publicBoardLength = { preflop: 0, flop: 3, turn: 4, river: 5 };
    if (
      !Object.hasOwn(publicBoardLength, gs.stage) ||
      gs.communityCards.length !== publicBoardLength[gs.stage as keyof typeof publicBoardLength]
    ) {
      throw new Error('horse state board does not match betting street');
    }
    const physicalKnown = [...request.player.cards, ...knownDead, ...gs.communityCards];
    if (
      physicalKnown.some(
        (card) => !card || !validRanks.has(card.rank) || !validSuits.has(card.suit)
      ) ||
      new Set(physicalKnown.map((card) => `${card.rank}:${card.suit}`)).size !==
        physicalKnown.length
    ) {
      throw new Error('horse state known discard or physical cards are invalid');
    }
    const boardPresent = (board: unknown) =>
      board !== undefined && (!Array.isArray(board) || board.length > 0);
    const secondBoard = boardPresent(gs.communityCards2);
    const thirdBoard = boardPresent(gs.communityCards3);
    if (gs.boardCount !== undefined && ![1, 2, 3].includes(gs.boardCount))
      throw new Error('joint_cards_invalid_board_count');
    if ((gs.boardCount ?? 1) > 1 || secondBoard || thirdBoard) {
      const boardCount = gs.boardCount ?? (thirdBoard ? 3 : 2);
      if ((boardCount < 3 && thirdBoard) || (boardCount < 2 && secondBoard))
        throw new Error('joint_cards_invalid_board_count');
      // A betting decision uses distinct bomb boards. Shared-prefix all-in
      // runouts have no remaining betting decision and belong to settlement.
      buildJointCardLayout({
        variant: gs.gameVariant,
        stage: gs.stage as JointCardLayoutInput['stage'],
        heroCards: request.player.cards,
        knownDeadCards: knownDead,
        dealtSeats: validateDealtSeatCensus(gs.players, request.player.seat, gs.dealtSeatIds)
          .length,
        boards: [
          gs.communityCards,
          gs.communityCards2!,
          ...(boardCount === 3 ? [gs.communityCards3!] : []),
        ],
        layout: 'independent',
      });
    }
    if (
      request.player.cards.some(
        (card) => !card || !validRanks.has(card.rank) || !validSuits.has(card.suit)
      ) ||
      new Set(request.player.cards.map((card) => `${card.rank}:${card.suit}`)).size !==
        request.player.cards.length
    ) {
      throw new Error('horse state hero cards are invalid');
    }
    const actions = gs.legalActions;
    const legalValues = new Set(['fold', 'check', 'call', 'bet', 'raise', 'all_in', 'discard']);
    if (
      !Array.isArray(actions) ||
      actions.length === 0 ||
      new Set(actions).size !== actions.length ||
      actions.some((action) => !legalValues.has(action))
    ) {
      throw new Error('horse state legalActions is invalid');
    }
    if (
      !Number.isFinite(gs.pot) ||
      gs.pot < 0 ||
      !Number.isFinite(gs.currentBet) ||
      gs.currentBet < 0 ||
      !Number.isFinite(gs.minRaise) ||
      gs.minRaise < 0 ||
      !Number.isFinite(gs.bigBlind) ||
      gs.bigBlind <= 0 ||
      !Number.isFinite(gs.toCall) ||
      (gs.toCall as number) < 0
    ) {
      throw new Error('horse state toCall must be finite and non-negative');
    }
    const expectedToCall = Math.round(Math.max(0, gs.currentBet - request.player.bet) * 100) / 100;
    if (Math.abs((gs.toCall as number) - expectedToCall) > 0.005) {
      throw new Error('horse state toCall does not match currentBet and hero bet');
    }
    if (
      !actions.includes('fold') ||
      ((gs.toCall as number) <= 0.005 && !actions.includes('check')) ||
      ((gs.toCall as number) <= 0.005 && actions.includes('call')) ||
      ((gs.toCall as number) > 0.005 && actions.includes('check')) ||
      (actions.includes('bet') && gs.currentBet > 0.005) ||
      (actions.includes('raise') && gs.currentBet <= 0.005)
    ) {
      throw new Error('horse state legalActions do not match the call state');
    }
    const sized = actions.includes('bet') || actions.includes('raise');
    const validBound = (value: number | null | undefined): boolean =>
      value === null || (typeof value === 'number' && Number.isFinite(value) && value >= 0);
    if (
      !validBound(gs.minRaiseTo) ||
      !validBound(gs.maxRaiseTo) ||
      (sized && (gs.minRaiseTo === null || gs.maxRaiseTo === null)) ||
      (!sized && (gs.minRaiseTo !== null || gs.maxRaiseTo !== null)) ||
      (typeof gs.minRaiseTo === 'number' &&
        typeof gs.maxRaiseTo === 'number' &&
        gs.maxRaiseTo < gs.minRaiseTo - 0.005)
    ) {
      throw new Error('horse state wager bounds are inconsistent with legalActions');
    }
    if (
      !['no_limit', 'pot_limit', 'fixed_limit'].includes(gs.bettingStructure ?? '') ||
      gs.bettingStructure !== bettingStructureFor(gs.gameVariant)
    ) {
      throw new Error('horse state bettingStructure is invalid');
    }
    if (
      (gs.bettingStructure === 'fixed_limit' &&
        (!Number.isFinite(gs.fixedBetSize) || (gs.fixedBetSize as number) <= 0)) ||
      (gs.bettingStructure !== 'fixed_limit' && gs.fixedBetSize !== null)
    ) {
      throw new Error('horse state fixedBetSize is inconsistent with bettingStructure');
    }
    if (
      typeof gs.wagersCapped !== 'boolean' ||
      (gs.commitmentCapRemaining !== null &&
        (!Number.isFinite(gs.commitmentCapRemaining) ||
          (gs.commitmentCapRemaining as number) < 0)) ||
      (typeof gs.commitmentCapRemaining === 'number' &&
        (gs.toCall as number) > gs.commitmentCapRemaining + 0.005 &&
        actions.includes('call'))
    ) {
      throw new Error('horse state commitment cap is inconsistent with legalActions');
    }
    if (!Array.isArray(gs.actionHistory) || !Array.isArray(gs.pots)) {
      throw new Error('horse state requires action history and live side pots');
    }
    if (
      gs.pots.some(
        (pot) =>
          !Number.isFinite(pot.amount) ||
          pot.amount < 0 ||
          !Array.isArray(pot.eligiblePlayers) ||
          pot.eligiblePlayers.length === 0 ||
          new Set(pot.eligiblePlayers).size !== pot.eligiblePlayers.length ||
          pot.eligiblePlayers.some(
            (userId) =>
              !userIds.has(userId) || gs.players.find((seat) => seat.user_id === userId)?.is_folded
          )
      )
    ) {
      throw new Error('horse state side-pot eligibility is invalid');
    }
    const potTotal = gs.pots.reduce((sum, pot) => sum + pot.amount, 0);
    if (Math.abs(potTotal - gs.pot) > 0.01) {
      throw new Error('horse state side pots do not conserve the live pot');
    }
    const expectedContestable = calculateContestablePot(
      gs.players,
      request.player.user_id,
      gs.toCall as number
    );
    if (
      !Number.isFinite(gs.contestablePot) ||
      (gs.contestablePot as number) < 0 ||
      (gs.contestablePot as number) > gs.pot + 0.005 ||
      Math.abs((gs.contestablePot as number) - expectedContestable) > 0.01
    ) {
      throw new Error('horse state contestable pot is invalid');
    }
    if (
      !gs.rakeConfig ||
      !Number.isFinite(gs.rakeConfig.percent) ||
      !Number.isFinite(gs.rakeConfig.cap) ||
      typeof gs.rakeConfig.noFlopNoDrop !== 'boolean'
    ) {
      throw new Error('horse state requires the exact rake config');
    }
    const diamondFees = gs.rakeConfig.diamondCashFees;
    if (diamondFees !== undefined) {
      if (
        gs.asset !== 'diamonds' ||
        gs.gameMode !== 'cash' ||
        gs.rakeConfig.percent !== 0 ||
        gs.rakeConfig.cap !== 0 ||
        typeof diamondFees !== 'object' ||
        !diamondFees ||
        diamondFees.variant !== gs.gameVariant ||
        typeof diamondFees.doubleBoard !== 'boolean' ||
        diamondFees.doubleBoard !==
          ((gs.communityCards2?.length ?? 0) > 0 || (gs.communityCards3?.length ?? 0) > 0) ||
        decodeDiamondCashFees(diamondFees.schedule).bigBlind !== gs.bigBlind
      ) {
        throw new Error('horse state Diamond fee envelope disagrees with the hand');
      }
    }
    if (gs.gameMode !== 'cash' && gs.gameMode !== 'tournament') {
      throw new Error('horse state gameMode must be explicit');
    }
    if (gs.gameMode === 'cash') {
      if (gs.format !== 'cash' || gs.tournament !== undefined) {
        throw new Error('cash horse state cannot carry tournament context');
      }
    } else {
      if (!['mtt', 'sng', 'spin', 'hu_sng'].includes(gs.format ?? '')) {
        throw new Error('tournament horse state format is invalid');
      }
      this.assertPhase6TournamentSnapshot(request);
    }
    if (request.type === 'DECIDE_FAST') {
      if (
        request.ownPublicHistoryState !== undefined &&
        !['pending', 'available', 'unavailable'].includes(request.ownPublicHistoryState)
      )
        throw Error('Invalid individual history state');
      if (request.ownPublicHistoryProvenance !== undefined) {
        const context = horseObserverReadContextFromRequest(request);
        if (
          !context ||
          !horseHistoryReadProvenanceIsValid(
            request.ownPublicHistoryProvenance,
            context,
            request.ownPublicHistoryState,
            request.decisionTimeMs
          ) ||
          (request.ownPublicHistoryProvenance.reason === 'packet_ready'
            ? request.ownPublicHistory === undefined
            : request.ownPublicHistory !== undefined)
        )
          throw Error('Individual history provenance does not bind original observer and state');
      }
      if (request.ownPublicHistory !== undefined) {
        const context = horseObserverReadContextFromRequest(request);
        if (
          !context ||
          !ownPublicHistoryIsValid(request.ownPublicHistory, context, request.decisionTimeMs)
        )
          throw Error('Individual public history does not bind original observer and cutoff');
      }
    }
    if (request.decisionKey !== buildHorseDecisionKey(request)) {
      throw new Error('decisionKey does not bind the canonical decision snapshot');
    }
  }

  /** Phase 6 law: a live tournament can be incomplete, but never implicit. */
  private assertPhase6TournamentSnapshot(
    request: FastHorseDecisionRequest | DeepHorseDecisionRequest
  ): void {
    const gs = request.gameState;
    const tournament = gs.tournament;
    if (!tournament || tournament.schemaVersion !== 1) {
      throw new Error('Phase 6 tournament context schema version 1 is required');
    }
    if (!horseTournamentProvenanceMatchesSnapshot(request)) {
      throw new Error('Phase 6 tournament provenance does not bind the current hand snapshot');
    }
    const status = tournament.contextStatus;
    if (!validHorseTournamentPayoutTerms(tournament)) {
      throw new Error('Phase 6 tournament payout capture is invalid');
    }
    if (!(TOURNAMENT_CONTEXT_STATUSES as readonly string[]).includes(status ?? '')) {
      throw new Error('Phase 6 tournament context status is invalid');
    }
    if (
      !Array.isArray(tournament.contextIssues) ||
      tournament.contextIssues.some((issue) => typeof issue !== 'string' || issue.length === 0) ||
      new Set(tournament.contextIssues).size !== tournament.contextIssues.length ||
      (status === 'complete' && tournament.contextIssues.length !== 0) ||
      (status !== 'complete' && !tournament.contextIssues.includes(TOURNAMENT_CONTEXT_INCOMPLETE))
    ) {
      throw new Error('Phase 6 tournament context issues do not match its status');
    }

    const nonNegative = (value: unknown): value is number =>
      typeof value === 'number' && Number.isFinite(value) && value >= 0;
    const positive = (value: unknown): value is number => nonNegative(value) && value > 0;
    const nullableNonNegative = (value: unknown): boolean => value === null || nonNegative(value);
    const nullablePositive = (value: unknown): boolean => value === null || positive(value);
    const requiredBooleans = [
      tournament.nearBubble,
      tournament.inMoney,
      tournament.registrationOpen,
      tournament.lateRegistrationOpen,
      tournament.registrationRequiresAuthorization,
      tournament.isPko,
      tournament.isBounty,
      tournament.isMysteryBounty,
      tournament.reentryAllowed,
      tournament.reentryOpen,
      tournament.rebuyAllowed,
      tournament.rebuyOpen,
      tournament.addOnAvailable,
      tournament.addOnPeriodOpen,
      tournament.onBreak,
      tournament.handForHand,
      tournament.handForHandExpected,
      tournament.mysteryTopLive,
      tournament.finalTable,
      tournament.satellite,
    ];
    if (requiredBooleans.some((value) => typeof value !== 'boolean')) {
      throw new Error('Phase 6 tournament context boolean state is incomplete');
    }
    const mysteryBountyStage = tournament.mysteryBountyStage ?? 'none';
    if (
      !['none', 'pending', 'active', 'complete'].includes(mysteryBountyStage) ||
      (tournament.isMysteryBounty === true && mysteryBountyStage === 'none') ||
      (tournament.isMysteryBounty === false && mysteryBountyStage !== 'none')
    ) {
      throw new Error('Phase 7 mystery bounty stage is invalid');
    }
    if (
      !nonNegative(tournament.entrants) ||
      !nonNegative(tournament.playersLeft) ||
      !nonNegative(tournament.spotsPaid) ||
      !nonNegative(tournament.avgStackChips) ||
      !nonNegative(tournament.medianStackChips) ||
      !Number.isSafeInteger(tournament.seatsPerTable) ||
      (tournament.seatsPerTable as number) < 2 ||
      (tournament.seatsPerTable as number) > 10 ||
      !Number.isSafeInteger(tournament.playersAtTable) ||
      // Tournament sit-outs are still dealt and post every forced contribution;
      // they count in orbit-cost M even though covering pressure excludes them.
      tournament.playersAtTable !== Math.max(2, gs.players.length) ||
      !Number.isSafeInteger(tournament.currentLevel) ||
      (tournament.currentLevel as number) < 0 ||
      !positive(tournament.currentSmallBlind) ||
      !positive(tournament.currentBigBlind) ||
      Math.abs((tournament.currentBigBlind as number) - gs.bigBlind) > 0.005 ||
      !nonNegative(tournament.currentAnte) ||
      !(TOURNAMENT_ANTE_TYPES as readonly string[]).includes(tournament.anteType ?? '') ||
      !nullablePositive(tournament.nextSmallBlind) ||
      !nullablePositive(tournament.nextBigBlind) ||
      !nullableNonNegative(tournament.nextAnte) ||
      !nullableNonNegative(tournament.levelDurationMin) ||
      !nullableNonNegative(tournament.levelElapsedMin) ||
      !nullableNonNegative(tournament.sourceAgeMs) ||
      !nullableNonNegative(tournament.maxReentries) ||
      !nullableNonNegative(tournament.maxRebuys) ||
      !nullableNonNegative(tournament.addOnCost) ||
      !nullableNonNegative(tournament.addOnChips) ||
      !nullableNonNegative(tournament.addOnLevels) ||
      !nullableNonNegative(tournament.nextBlindInMin) ||
      !positive(tournament.nextBlindMult)
    ) {
      throw new Error('Phase 6 tournament context numeric state is invalid');
    }
    if (
      (tournament.nextSmallBlind === null) !== (tournament.nextBigBlind === null) ||
      (typeof gs.ante === 'number' && Math.abs(tournament.currentAnte - gs.ante) > 0.005) ||
      tournament.anteType !==
        (gs.bigBlindAnte === true
          ? 'big_blind'
          : (gs.ante ?? 0) > 0 || (tournament.nextAnte ?? 0) > 0
            ? 'per_player'
            : 'none')
    ) {
      throw new Error('Phase 6 tournament blind and ante state is inconsistent');
    }
    if (
      status === 'complete' &&
      Number.isSafeInteger(gs.dealerSeat) &&
      (gs.dealerSeat as number) >= 1 &&
      (gs.dealerSeat as number) <= 10 &&
      gs.players.length > 2 &&
      !gs.players.some((seat) => seat.seat === gs.dealerSeat)
    ) {
      // The public hand is valid, but the occupied-button atlas cannot
      // represent this coordinate. Require the producer's labeled fallback.
      throw new Error('Phase 6 complete tournament context has dead_button_atlas_unsupported');
    }
    if (
      status === 'complete' &&
      (typeof tournament.tournamentId !== 'string' ||
        tournament.tournamentId.length === 0 ||
        !tournament.tournamentType ||
        !tournament.tournamentStatus ||
        !tournament.gameVariant ||
        tournament.entrants < tournament.playersLeft ||
        tournament.playersLeft <= 0 ||
        tournament.spotsPaid <= 0 ||
        tournament.avgStackChips <= 0 ||
        tournament.medianStackChips <= 0 ||
        (tournament.currentLevel as number) < 0 ||
        !Number.isSafeInteger(gs.dealerSeat) ||
        (gs.dealerSeat as number) < 1 ||
        (gs.dealerSeat as number) > 10 ||
        !gs.players.some((seat) => seat.seat === gs.dealerSeat) ||
        tournament.gameVariant !== gs.gameVariant ||
        !['mtt', 'sng', 'spin', 'hu_sng'].includes(gs.format ?? '') ||
        tournament.levelDurationMin === null ||
        tournament.levelElapsedMin === null ||
        !Array.isArray(tournament.stacks) ||
        tournament.stacks.length === 0 ||
        !Array.isArray(tournament.payoutPct) ||
        tournament.payoutPct.length === 0 ||
        (tournament.addOnAvailable === true &&
          (tournament.addOnCost === null ||
            tournament.addOnChips === null ||
            (tournament.addOnChips as number) <= 0)))
    ) {
      throw new Error('Phase 6 complete tournament context is missing required facts');
    }
    if (
      !Array.isArray(tournament.stacks) ||
      tournament.stacks.some((stack) => !positive(stack)) ||
      (tournament.stackByUser !== undefined &&
        (!tournament.stackByUser ||
          typeof tournament.stackByUser !== 'object' ||
          Array.isArray(tournament.stackByUser) ||
          Object.entries(tournament.stackByUser).some(
            ([userId, stack]) =>
              !gs.players.some((player) => player.user_id === userId) || !positive(stack)
          ))) ||
      !Array.isArray(tournament.payoutPct) ||
      tournament.payoutPct.some((share) => !positive(share)) ||
      !tournament.bountyByUser ||
      typeof tournament.bountyByUser !== 'object' ||
      Array.isArray(tournament.bountyByUser) ||
      Object.entries(tournament.bountyByUser).some(
        ([userId, bounty]) => userId.length === 0 || !nonNegative(bounty)
      ) ||
      !nonNegative(tournament.bountyFactor) ||
      !nonNegative(tournament.mysteryChestsLeft) ||
      !nonNegative(tournament.mysteryMeanCents) ||
      !nonNegative(tournament.mysteryTopCents) ||
      !nonNegative(tournament.meanBountyCents) ||
      !nonNegative(tournament.satelliteSeats) ||
      (tournament.prizePoolCents !== undefined && !nonNegative(tournament.prizePoolCents)) ||
      (tournament.bountyPoolCents !== undefined && !nonNegative(tournament.bountyPoolCents)) ||
      (tournament.buyInCents !== undefined && !nullableNonNegative(tournament.buyInCents)) ||
      (tournament.startingStackChips !== undefined &&
        !nullableNonNegative(tournament.startingStackChips)) ||
      (tournament.rebuyCostCents !== undefined &&
        !nullableNonNegative(tournament.rebuyCostCents)) ||
      (tournament.rebuyChips !== undefined && !nullableNonNegative(tournament.rebuyChips)) ||
      (tournament.rebuyPrizeContributionCents !== undefined &&
        !nullableNonNegative(tournament.rebuyPrizeContributionCents)) ||
      (tournament.rebuyBountyContributionCents !== undefined &&
        !nullableNonNegative(tournament.rebuyBountyContributionCents)) ||
      (tournament.reloadsUsed !== undefined &&
        tournament.reloadsUsed !== null &&
        (!Number.isSafeInteger(tournament.reloadsUsed) || tournament.reloadsUsed < 0)) ||
      (tournament.addOnTaken !== undefined &&
        tournament.addOnTaken !== null &&
        typeof tournament.addOnTaken !== 'boolean') ||
      (tournament.rebuyAffordable !== undefined &&
        tournament.rebuyAffordable !== null &&
        typeof tournament.rebuyAffordable !== 'boolean') ||
      (tournament.addOnAffordable !== undefined &&
        tournament.addOnAffordable !== null &&
        typeof tournament.addOnAffordable !== 'boolean')
    ) {
      throw new Error('Phase 6 tournament payout or bounty state is invalid');
    }

    const m = tournament.m;
    if (!m || m.schemaVersion !== 1) {
      throw new Error('Phase 6 tournament M schema version 1 is required');
    }
    const zones = ['dead', 'red', 'orange', 'yellow', 'green', 'blue'];
    if (!zones.includes(m.zone) || (m.previousZone !== null && !zones.includes(m.previousZone))) {
      throw new Error('Phase 6 tournament M zone is invalid');
    }
    const expectedM = buildTournamentMState({
      stackChips: request.player.stack,
      smallBlind: tournament.currentSmallBlind,
      bigBlind: tournament.currentBigBlind,
      ante: tournament.currentAnte,
      anteType: tournament.anteType,
      playersAtTable: tournament.playersAtTable,
      nextSmallBlind: tournament.nextSmallBlind,
      nextBigBlind: tournament.nextBigBlind,
      nextAnte: tournament.nextAnte,
      minutesToNextLevel: tournament.nextBlindInMin,
      opponentStacks: gs.players
        .filter((seat) => seat.user_id !== request.player.user_id && !seat.is_sitting_out)
        .map((seat) => ({ userId: seat.user_id, stackChips: seat.stack })),
      previousZone: m.previousZone,
    });
    const sameNumber = (left: unknown, right: unknown): boolean => {
      if (left === null || right === null) return left === right;
      return (
        typeof left === 'number' &&
        Number.isFinite(left) &&
        typeof right === 'number' &&
        Number.isFinite(right) &&
        Math.abs(left - right) <= 1e-8
      );
    };
    const numericKeys = [
      'orbitCostChips',
      'realM',
      'effectiveM',
      'projectedOrbitCostChips',
      'projectedM',
      'projectedEffectiveM',
      'projectedStackBB',
      'velocityMPerMinute',
      'coveringOpponentM',
    ] as const;
    const canonicalCovering = (
      value: typeof expectedM.coveringOpponents
    ): typeof expectedM.coveringOpponents =>
      [...value].sort(
        (left, right) =>
          left.stackChips - right.stackChips ||
          (left.userId < right.userId ? -1 : left.userId > right.userId ? 1 : 0)
      );
    const actualCovering = Array.isArray(m.coveringOpponents)
      ? canonicalCovering(m.coveringOpponents)
      : [];
    const expectedCovering = canonicalCovering(expectedM.coveringOpponents);
    const coveringMatches =
      Array.isArray(m.coveringOpponents) &&
      actualCovering.length === expectedCovering.length &&
      actualCovering.every((actual, index) => {
        const expected = expectedCovering[index];
        return (
          actual.userId === expected.userId &&
          sameNumber(actual.stackChips, expected.stackChips) &&
          sameNumber(actual.realM, expected.realM) &&
          sameNumber(actual.effectiveM, expected.effectiveM)
        );
      });
    if (
      numericKeys.some((key) => !sameNumber(m[key], expectedM[key])) ||
      m.zone !== expectedM.zone ||
      m.previousZone !== expectedM.previousZone ||
      !coveringMatches
    ) {
      throw new Error('Phase 6 tournament M state does not match the canonical snapshot');
    }
  }

  /**
   * One count per admitted authority holder, named by phase, variant and the
   * holder's state when the worker became ready (for example
   * `phase13_authority_worker_nlh_unselected`). Called after startServices has
   * armed telemetry, so the counts reach horse_brain_telemetry.
   */
  private noteAuthorityAdmissions(): void {
    this.deps.noteFeature(`phase8_authority_worker_${this.phase8Authority.currentState()}`);
    this.deps.noteFeature(`phase10_authority_worker_${this.phase10Authority.currentState()}`);
    for (const [variant, holder] of Object.entries(this.phase11Authority))
      this.deps.noteFeature(`phase11_authority_worker_${variant}_${holder.currentState()}`);
    for (const [variant, holder] of Object.entries(this.phase12Authority))
      this.deps.noteFeature(`phase12_authority_worker_${variant}_${holder.currentState()}`);
    for (const variant of HORSE_PHASE13_VARIANTS)
      this.deps.noteFeature(
        `phase13_authority_worker_${variant}_${this.phase13Authority[variant].currentState()}`
      );
    for (const domain of HORSE_PHASE14_DOMAINS)
      this.deps.noteFeature(
        `phase14_authority_worker_${domain}_${this.phase14Authority[domain].currentState()}`
      );
  }

  private admitPhase8GuardAuthority(): void {
    if (this.phase8GuardAuthorityAdmitted) return;
    this.phase8GuardAuthorityAdmitted = true;
    let admission: HorseAuthorityAdmission;
    try {
      admission = this.deps.admitPhase8GuardAuthority?.() ?? {
        status: 'refused',
        reason: 'unselected',
        transient: false,
      };
    } catch {
      admission = { status: 'refused', reason: 'unreadable_evidence', transient: true };
    }
    this.phase8GuardAuthority.apply(admission);
  }
  private phase8GuardAdmission(request: FastHorseDecisionRequest | DeepHorseDecisionRequest): {
    mode: Phase8Mode;
    receipt: HorseAuthorityReceipt;
    selected: boolean;
  } {
    this.admitPhase8GuardAuthority();
    const receipt = this.phase8GuardAuthority.receipt();
    const selected =
      PHASE8_GUARD_PROTECTED_RELEASE_SELECTION !== null ||
      ['usable', 'withdrawn', 'refresh_failed'].includes(receipt.state);
    return {
      receipt,
      selected,
      mode:
        !selected || request.opts?.phase8Postflop === 'off'
          ? 'off'
          : this.phase8GuardAuthority.verdict(receipt, Date.now()) === 'usable'
            ? 'candidate'
            : 'shadow',
    };
  }
  private bindPhase8GuardAuthority(decision: HorseDecision, receipt: HorseAuthorityReceipt): void {
    if (decision.tournamentCatastropheGuard)
      decision.tournamentCatastropheGuard.authority = receipt;
  }

  private admitPhase8Authority(): void {
    if (this.phase8AuthorityAdmitted) return;
    this.phase8AuthorityAdmitted = true;
    let admission: HorseAuthorityAdmission;
    try {
      admission = this.deps.admitPhase8Authority?.() ?? {
        status: 'refused',
        reason: 'unselected',
        transient: false,
      };
    } catch {
      admission = { status: 'refused', reason: 'unreadable_evidence', transient: true };
    }
    this.phase8Authority.apply(admission);
  }

  /** A tripped safety sentinel is an explicit local withdrawal. */
  private observePhase8Safety(): void {
    let reason: string | null = null;
    try {
      reason = this.deps.phase8SafetyDisabledReason?.() ?? null;
    } catch {
      reason = 'safety_unreadable';
    }
    if (reason && this.phase8Authority.currentState() === 'usable') {
      this.phase8Authority.withdraw(`safety_${reason}`);
      noteFire('phase8_authority_worker_withdrawn');
    }
  }

  /**
   * Worker-owned admission: candidate mode comes from this worker's usable
   * authority at the moment the request RUNS, never from the caller. A request
   * queued before a withdrawal therefore runs in shadow. The caller may only
   * turn Phase 8 off.
   */
  private phase8Admission(request: FastHorseDecisionRequest | DeepHorseDecisionRequest): {
    mode: Phase8Mode;
    receipt: HorseAuthorityReceipt;
  } {
    this.admitPhase8Authority();
    this.observePhase8Safety();
    const receipt = this.phase8Authority.receipt();
    if (request.opts?.phase8Postflop === 'off') return { mode: 'off', receipt };
    return {
      mode: this.phase8Authority.verdict(receipt, Date.now()) === 'usable' ? 'candidate' : 'shadow',
      receipt,
    };
  }

  private admitPhase10Authority(): void {
    if (this.phase10AuthorityAdmitted) return;
    this.phase10AuthorityAdmitted = true;
    let admission: HorseAuthorityAdmission;
    try {
      admission = this.deps.admitPhase10Authority?.() ?? {
        status: 'refused',
        reason: 'unselected',
        transient: false,
      };
    } catch {
      admission = { status: 'refused', reason: 'unreadable_evidence', transient: true };
    }
    this.phase10Authority.apply(admission);
  }

  /**
   * P10.3 worker-owned PLO4 admission, the Phase 8 law: candidate mode comes
   * from this worker's usable Phase 10 authority when the request RUNS, never
   * from the caller, and only for a cash decision; a tournament decision stays
   * shadow so Phase 7 keeps its objective. The caller may only turn it off.
   */
  private phase10Admission(request: FastHorseDecisionRequest | DeepHorseDecisionRequest): {
    mode: Plo4LiveMode;
    receipt: HorseAuthorityReceipt;
  } {
    this.admitPhase10Authority();
    const receipt = this.phase10Authority.receipt();
    return {
      mode: horsePhase10AdmittedMode({
        callerMode: request.opts?.phase10Plo4,
        gameMode: request.gameState.gameMode,
        verdict: this.phase10Authority.verdict(receipt, Date.now()),
      }),
      receipt,
    };
  }

  /** Bind the Phase 10 admission receipt to the returned PLO4 receipt. */
  private bindPhase10Authority(decision: HorseDecision, receipt: HorseAuthorityReceipt): void {
    if (decision.plo4Policy) decision.plo4Policy.authority = receipt;
  }

  private admitPhase11Authority(): void {
    if (this.phase11AuthorityAdmitted) return;
    this.phase11AuthorityAdmitted = true;
    for (const variant of HORSE_PHASE11_VARIANTS) {
      let admission: HorseAuthorityAdmission;
      try {
        admission = this.deps.admitPhase11Authority?.(variant) ?? {
          status: 'refused',
          reason: 'unselected',
          transient: false,
        };
      } catch {
        admission = { status: 'refused', reason: 'unreadable_evidence', transient: true };
      }
      const holder = this.phase11Authority[variant];
      holder.apply(admission);
    }
  }

  /**
   * P11.3 worker-owned PLO5/PLO6/PLO8 admission, the Phase 8 law: candidate
   * mode comes from this worker's usable authority for the decision's own
   * pack when the request RUNS, never from the caller, and only for a cash
   * decision; a tournament decision stays shadow so Phase 7 keeps its
   * objective. The caller may only turn the packs off. A decision of any
   * other variant carries no Phase 11 receipt and binds none.
   */
  private phase11Admission(request: FastHorseDecisionRequest | DeepHorseDecisionRequest): {
    mode: OmahaVariantMode;
    receipt: HorseAuthorityReceipt | null;
  } {
    this.admitPhase11Authority();
    const variant = request.gameState.gameVariant;
    const holder = isOmahaPolicyVariant(variant) ? this.phase11Authority[variant] : null;
    const receipt = holder ? holder.receipt() : null;
    return {
      mode: horsePhase11AdmittedMode({
        callerMode: request.opts?.phase11Omaha,
        gameMode: request.gameState.gameMode,
        variant,
        packVariant: isOmahaPolicyVariant(variant) ? variant : null,
        verdict: holder && receipt ? holder.verdict(receipt, Date.now()) : 'missing_receipt',
      }),
      receipt,
    };
  }

  /** Bind the Phase 11 admission receipt to the returned pack receipt. */
  private bindPhase11Authority(
    decision: HorseDecision,
    receipt: HorseAuthorityReceipt | null
  ): void {
    if (decision.omahaVariantPolicy && receipt) decision.omahaVariantPolicy.authority = receipt;
  }

  /** Every pack's current receipt, for the main scheduler's gates. */
  private phase11AuthorityReceipts(): Readonly<Record<OmahaPolicyVariant, HorseAuthorityReceipt>> {
    return Object.freeze({
      plo5: this.phase11Authority.plo5.receipt(),
      plo6: this.phase11Authority.plo6.receipt(),
      plo8: this.phase11Authority.plo8.receipt(),
    });
  }

  private admitPhase12Authority(): void {
    if (this.phase12AuthorityAdmitted) return;
    this.phase12AuthorityAdmitted = true;
    for (const variant of HORSE_PHASE12_VARIANTS) {
      let admission: HorseAuthorityAdmission;
      try {
        admission = this.deps.admitPhase12Authority?.(variant) ?? {
          status: 'refused',
          reason: 'unselected',
          transient: false,
        };
      } catch {
        admission = { status: 'refused', reason: 'unreadable_evidence', transient: true };
      }
      const holder = this.phase12Authority[variant];
      holder.apply(admission);
    }
  }

  /**
   * P12.3 worker-owned Short Deck/Pineapple/FLH/FLO8 admission, the Phase 8
   * law as P11.3 applies it: candidate mode comes from this worker's usable
   * authority for the decision's own pack when the request RUNS, never from
   * the caller, and only for a cash decision; a tournament decision stays
   * shadow so Phase 7 keeps its objective. The caller may only turn the packs
   * off. A decision of any other variant carries no Phase 12 receipt and binds
   * none.
   */
  private phase12Admission(request: FastHorseDecisionRequest | DeepHorseDecisionRequest): {
    mode: RemainingVariantMode;
    receipt: HorseAuthorityReceipt | null;
  } {
    this.admitPhase12Authority();
    const variant = request.gameState.gameVariant;
    const holder = isRemainingPolicyVariant(variant) ? this.phase12Authority[variant] : null;
    const receipt = holder ? holder.receipt() : null;
    return {
      mode: horsePhase12AdmittedMode({
        callerMode: request.opts?.phase12Remaining,
        gameMode: request.gameState.gameMode,
        variant,
        packVariant: isRemainingPolicyVariant(variant) ? variant : null,
        verdict: holder && receipt ? holder.verdict(receipt, Date.now()) : 'missing_receipt',
      }),
      receipt,
    };
  }

  /** Bind the Phase 12 admission receipt to the returned pack receipt. */
  private bindPhase12Authority(
    decision: HorseDecision,
    receipt: HorseAuthorityReceipt | null
  ): void {
    if (decision.remainingVariantPolicy && receipt)
      decision.remainingVariantPolicy.authority = receipt;
  }

  /** Every Phase 12 pack's current receipt, for the main scheduler's gates. */
  private phase12AuthorityReceipts(): Readonly<
    Record<RemainingPolicyVariant, HorseAuthorityReceipt>
  > {
    return Object.freeze({
      short_deck: this.phase12Authority.short_deck.receipt(),
      pineapple: this.phase12Authority.pineapple.receipt(),
      flh: this.phase12Authority.flh.receipt(),
      flo8: this.phase12Authority.flo8.receipt(),
    });
  }

  private admitPhase13Authority(): void {
    if (this.phase13AuthorityAdmitted) return;
    this.phase13AuthorityAdmitted = true;
    for (const variant of HORSE_PHASE13_VARIANTS) {
      let admission: HorseAuthorityAdmission;
      try {
        admission = this.deps.admitPhase13Authority?.(variant) ?? {
          status: 'refused',
          reason: 'unselected',
          transient: false,
        };
      } catch {
        admission = { status: 'refused', reason: 'unreadable_evidence', transient: true };
      }
      const holder = this.phase13Authority[variant];
      holder.apply(admission);
    }
  }

  /**
   * P13.3 worker-owned joint admission, the Phase 8 law as Phases 11 and 12
   * apply it: candidate mode comes from this worker's usable Phase 13
   * authority for the decision's own variant when the request RUNS, never from
   * the caller, and only for a cash decision; unselected or any other verdict
   * is shadow, and a tournament decision stays shadow so Phase 7 keeps its
   * objective. A Diamond decision stays shadow as well: no Phase 13 qualified
   * domain covers it (audit 2026-10-06). So does a hand whose board count the
   * authority did not admit (its completion cell did not clear the floor). The
   * caller may only turn the joint owner off.
   */
  private phase13Admission(request: FastHorseDecisionRequest | DeepHorseDecisionRequest): {
    mode: JointPolicyMode;
    receipt: HorseAuthorityReceipt | null;
  } {
    this.admitPhase13Authority();
    const variant = request.gameState.gameVariant;
    const holder = isJointVariant(variant) ? this.phase13Authority[variant] : null;
    const receipt = holder ? holder.receipt() : null;
    return {
      mode: horsePhase13AdmittedMode({
        callerMode: request.opts?.phase13Joint,
        gameMode: request.gameState.gameMode,
        variant,
        asset: request.gameState.asset,
        boardCount: request.gameState.boardCount,
        packVariant: isJointVariant(variant) ? variant : null,
        verdict: holder && receipt ? holder.verdict(receipt, Date.now()) : 'missing_receipt',
        authority: holder ? holder.current() : null,
      }),
      receipt,
    };
  }

  /** Bind the Phase 13 admission receipt to the returned joint receipt. */
  private bindPhase13Authority(
    decision: HorseDecision,
    receipt: HorseAuthorityReceipt | null
  ): void {
    if (decision.jointPolicy && receipt) decision.jointPolicy.authority = receipt;
  }

  /** Every joint variant's current receipt, for the main scheduler's gates. */
  private phase13AuthorityReceipts(): Readonly<Record<JointVariant, HorseAuthorityReceipt>> {
    return Object.freeze(
      Object.fromEntries(
        HORSE_PHASE13_VARIANTS.map((variant) => [variant, this.phase13Authority[variant].receipt()])
      ) as Record<JointVariant, HorseAuthorityReceipt>
    );
  }

  private admitPhase14Authority(): void {
    if (this.phase14AuthorityAdmitted) return;
    this.phase14AuthorityAdmitted = true;
    for (const domain of HORSE_PHASE14_DOMAINS) {
      let attachment: CorrectiveKernelAttachmentAdmission;
      try {
        attachment = this.deps.admitPhase14Attachment?.(domain) ?? {
          admission: { status: 'refused', reason: 'unselected', transient: false },
          catalog: null,
        };
      } catch {
        attachment = {
          admission: { status: 'refused', reason: 'unreadable_evidence', transient: true },
          catalog: null,
        };
      }
      this.phase14Authority[domain].apply(attachment.admission);
      if (attachment.admission.status === 'admitted' && attachment.catalog)
        this.phase14Catalogs.set(domain, attachment.catalog);
    }
  }
  private captureOriginalReadFrame(request: FastHorseDecisionRequest): HorseDecisionReadFrame {
    const planContext = horsePlanBatchBindingFromRequest(request).planContext;
    const handKey = horsePlanHandKey(request.gameState.actionHistory, planContext),
      gs = request.gameState;
    return encodeHorseDecisionReads(
      (this.deps.snapshotDecisionReads ?? HorseMind.snapshotDecisionReads.bind(HorseMind))(
        gs.players,
        handKey,
        {
          variant: gs.gameVariant ?? 'nlh',
          mode: gs.gameMode === 'tournament' || gs.tournament ? 'tournament' : 'cash',
          size:
            (gs.dealtSeatIds?.length ?? gs.players.length) <= 2
              ? 'hu'
              : (gs.dealtSeatIds?.length ?? gs.players.length) <= 5
                ? 'short'
                : 'full',
        }
      ),
      gs.players,
      handKey,
      planContext
    );
  }
  private phase14Admission(
    request: FastHorseDecisionRequest | DeepHorseDecisionRequest,
    original: () => { snapshot: FastHorseDecisionRequest; readFrame: unknown }
  ): {
    evaluator: CorrectiveKernelEvaluator | null;
    receipt: HorseAuthorityReceipt | null;
    /** Admitted domain, decision outside the kernel: the first refusing check. */
    refusal: string | null;
  } {
    this.admitPhase14Authority();
    const d = correctiveDecisionDomain(request.gameState),
      domain = d ? correctiveDomainKey(d) : null;
    const holder = domain ? this.phase14Authority[domain] : null,
      catalog = domain ? (this.phase14Catalogs.get(domain) ?? null) : null;
    const receipt = holder?.receipt() ?? null;
    const baselineUsable = () => {
      const variant = request.gameState.gameVariant;
      const requirement = (
        selected: boolean,
        callerMode: unknown,
        baselineHolder: HorseQualifiedAuthorityHolder | null
      ) => ({
        selected,
        callerMode,
        verdict: baselineHolder
          ? baselineHolder.verdict(baselineHolder.receipt(), Date.now())
          : ('unselected' as const),
      });
      return correctiveBaselineCompositionIsUsable([
        requirement(
          d?.mode === 'tournament' && PHASE8_PROTECTED_RELEASE_SELECTION !== null,
          request.opts?.phase8Postflop,
          this.phase8Authority
        ),
        requirement(
          variant === 'plo4' && PHASE10_PROTECTED_RELEASE_SELECTION !== null,
          request.opts?.phase10Plo4,
          this.phase10Authority
        ),
        requirement(
          !!variant &&
            PHASE11_PROTECTED_RELEASE_SELECTIONS[
              variant as keyof typeof PHASE11_PROTECTED_RELEASE_SELECTIONS
            ] != null,
          request.opts?.phase11Omaha,
          isOmahaPolicyVariant(variant) ? this.phase11Authority[variant] : null
        ),
        requirement(
          !!variant &&
            PHASE12_PROTECTED_RELEASE_SELECTIONS[
              variant as keyof typeof PHASE12_PROTECTED_RELEASE_SELECTIONS
            ] != null,
          request.opts?.phase12Remaining,
          isRemainingPolicyVariant(variant) ? this.phase12Authority[variant] : null
        ),
        requirement(
          !!variant &&
            PHASE13_PROTECTED_RELEASE_SELECTIONS[
              variant as keyof typeof PHASE13_PROTECTED_RELEASE_SELECTIONS
            ] != null,
          request.opts?.phase13Joint,
          isJointVariant(variant) ? this.phase13Authority[variant] : null
        ),
      ]);
    };
    const candidate = () =>
      !!holder &&
      !!receipt &&
      horsePhase14CorrectiveMode({
        callerMode: request.opts?.phase14,
        domain,
        packDomain: domain,
        verdict: holder.verdict(receipt, Date.now()),
        catalog,
      }).mode === 'candidate';
    // Unselected decisions do not allocate or inspect a corrective snapshot.
    // The shared fields are identical for FAST and DEEP; normalize only type.
    const snapshotRefusal = () =>
      functionalKernelSnapshotRefusal({ ...request, type: 'DECIDE_FAST' }, catalog);
    const stillUsable = () => candidate() && snapshotRefusal() === null && baselineUsable();
    // The first evaluation keeps WHY an admitted domain's decision is outside
    // the kernel, as evidence (2026-11-13): the same three checks in the same
    // order as stillUsable, each run at most once here.
    let refusal: string | null = null;
    let usable = false;
    if (candidate()) {
      refusal = snapshotRefusal();
      if (refusal === null) {
        usable = baselineUsable();
        if (!usable) refusal = 'baseline_unusable';
      }
    }
    return {
      receipt,
      refusal,
      evaluator: usable
        ? createCorrectiveKernelEvaluator({
            catalog,
            original,
            stillUsable,
            draw: this.deps.correctiveDraw ?? fastRandom,
          })
        : null,
    };
  }
  private bindPhase14Authority(
    decision: HorseDecision,
    receipt: HorseAuthorityReceipt | null
  ): void {
    if (decision.correctivePolicy && receipt) {
      decision.correctivePolicy.authority = receipt;
      const correctiveDomain = CORRECTIVE_DOMAINS.find(
        (d) => correctiveDomainKey(d) === decision.correctivePolicy!.domain
      );
      if (!correctiveDomain) throw Error('corrective authority domain unavailable');
      const variant = correctiveDomain.variant,
        baselineAuthorities: NonNullable<
          NonNullable<HorseDecision['correctivePolicy']>['baselineAuthorities']
        > = {};
      if (correctiveDomain.mode === 'tournament' && PHASE8_GUARD_PROTECTED_RELEASE_SELECTION)
        baselineAuthorities.phase8_guard = this.phase8GuardAuthority.receipt();
      if (
        correctiveDomain.mode === 'tournament' &&
        PHASE8_PROTECTED_RELEASE_SELECTION &&
        !PHASE8_GUARD_PROTECTED_RELEASE_SELECTION
      )
        baselineAuthorities.phase8 = this.phase8Authority.receipt();
      if (variant === 'plo4' && PHASE10_PROTECTED_RELEASE_SELECTION)
        baselineAuthorities.phase10 = this.phase10Authority.receipt();
      if (isOmahaPolicyVariant(variant) && PHASE11_PROTECTED_RELEASE_SELECTIONS[variant])
        baselineAuthorities.phase11 = this.phase11Authority[variant].receipt();
      if (isRemainingPolicyVariant(variant) && PHASE12_PROTECTED_RELEASE_SELECTIONS[variant])
        baselineAuthorities.phase12 = this.phase12Authority[variant].receipt();
      if (isJointVariant(variant) && PHASE13_PROTECTED_RELEASE_SELECTIONS[variant])
        baselineAuthorities.phase13 = this.phase13Authority[variant].receipt();
      decision.correctivePolicy.baselineAuthorities = baselineAuthorities;
    }
  }
  private phase14AuthorityReceipts(
    request: FastHorseDecisionRequest | DeepHorseDecisionRequest
  ): Readonly<Record<string, HorseAuthorityReceipt>> {
    const d = correctiveDecisionDomain(request.gameState),
      domain = d ? correctiveDomainKey(d) : null;
    const holder = domain ? this.phase14Authority[domain] : undefined;
    return Object.freeze(domain && holder ? { [domain]: holder.receipt() } : {});
  }

  /** Bind the admission receipt to the returned Phase 8 ledger. */
  private bindPhase8Authority(decision: HorseDecision, receipt: HorseAuthorityReceipt): void {
    if (decision.tournamentPostflop) decision.tournamentPostflop.authority = receipt;
    // A decision that tripped the sentinel withdraws authority now; its own
    // receipt generation is then stale at the main scheduler's recheck.
    this.observePhase8Safety();
  }

  /** One decision at one governor scale; that scale is the one journaled beside it. */
  private atGovernorScale<T>(fn: () => T): { value: T; scale: number } {
    if (this.deps.atGovernorScale) return this.deps.atGovernorScale(fn);
    const scale = this.deps.governorScale();
    return { value: fn(), scale };
  }

  /**
   * PER-HORSE UPGRADE EVIDENCE (2026-11-14). The one fold: the FAST execution
   * runs inside a fire scope, and when it has returned (the decision is made
   * and sent) the counters it fired are recorded against this request's Horse,
   * variant and lane. Measurement only: the scope is read after executeFast
   * returns, and nothing in executeFast can see it.
   *
   * Counted: every FAST decision whose execution returned, the brain-exception
   * fallback included. Not counted: an execution that threw (no decision), the
   * style-shadow re-decision (it runs with the counters suspended, so its
   * fires never reach the scope), DEEP second looks (executeDeep is outside
   * the scope; its fires are collected and counted under second_look_) and
   * discards.
   *
   * UPGRADE 04 USE RECEIPT (2026-11-21): upgrade04_reservoir_used_seen, once for a
   * FAST execution that read an Omaha reservoir (HorseEval
   * omahaReservoirReadsTotal moved across it; the style-shadow re-decision
   * inside it included). Fired inside the scope so the fold sees it, after
   * executeFast has returned, so nothing the decision computed can see it. The
   * reservoir build counter stays a separate build receipt.
   */
  private executeFastWithUpgradeEvidence(request: FastHorseDecisionRequest): HorseLifecycleOutcome {
    const reservoirReadsBefore = omahaReservoirReadsTotal();
    const scoped = withDecisionFireScope(() => {
      const outcome = this.executeFast(request);
      if (omahaReservoirReadsTotal() !== reservoirReadsBefore)
        noteFire('upgrade04_reservoir_used_seen');
      return outcome;
    });
    // The decision has been answered (FAST_RESULT is sent inside executeFast). A fold that threw
    // here would reach execute()'s catch, mark the lifecycle `exception` and send an ERROR for an
    // answered request, so it is contained: counted, reported once per process, never rethrown.
    try {
      noteHorseUpgradeDecision(
        request.player.user_id,
        request.gameState.gameVariant,
        request.gameState.gameMode === 'tournament' ? 'tournament' : 'cash',
        scoped.fired
      );
    } catch (error) {
      this.deps.noteFeature('per_horse_evidence_fold_failed_seen');
      if (!upgradeEvidenceFoldFailureReported) {
        upgradeEvidenceFoldFailureReported = true;
        reportError(error, 'HorseDecisionWorker.upgrade_evidence_fold_failed');
      }
    }
    // FORMAT SPLIT FOR THE holdem_* RECEIPTS (2026-11-18, telemetry only): one count per FAST decision in which any
    // holdem_* receipt fired, by cash or tournament, so a hold'em option's reach can be stated per format without
    // multiplying every key. Reads the decision's own fire scope after the answer was sent. Contained like the fold
    // above: the request is already answered, so a throw here must never become an ERROR for it.
    try {
      // One format for the whole block (styleReceiptFormat: gameMode or the tournament object, else Lightning speed,
      // else cash), so a decision is never counted as cash in one series and as a tournament in another.
      const receiptFormat = styleReceiptFormat(request.gameState);
      const holdemTournament = receiptFormat === 'tournament';
      if (firedAnyHoldemReceipt(scoped.fired)) {
        this.deps.noteFeature(
          holdemTournament ? 'holdem_option_decision_tournament' : 'holdem_option_decision_cash'
        );
        // 2026-11-19: the Lightning share, parallel (the same decision stays in _cash, so its history holds).
        if (receiptFormat === 'lightning')
          this.deps.noteFeature('holdem_option_decision_lightning');
      }
      // 2026-11-19 RECEIPTS BY FORMAT (receiptBasesByFormat): telemetry only, after the answer was sent.
      const formatCode = styleReceiptFormatCode(receiptFormat);
      for (const base of receiptBasesByFormat(scoped.fired, receiptFormat))
        this.deps.noteFeature(`fmt_${formatCode}_${base}_seen`);
    } catch (error) {
      try {
        this.deps.noteFeature('receipt_format_split_failed_seen');
      } catch {
        /* the counter sink itself failed: nothing more to do for an answered request */
      }
      if (!receiptFormatSplitFailureReported) {
        receiptFormatSplitFailureReported = true;
        reportError(error, 'HorseDecisionWorker.receipt_format_split_failed');
      }
    }
    return scoped.value;
  }

  private executeFast(request: FastHorseDecisionRequest): HorseLifecycleOutcome {
    // OPPONENT HUD (2026-11-20, lane OPPONENT-HUD): this decision's lifetime opponent profiles, from its own request
    // (journaled with it); absent installs nothing, so every read answers as before.
    installDecisionHud(request.opponentHud);
    installDecisionRecord(request.opponentRecord);
    installOmahaTurn4bHudProviders();
    try {
      let rangeCapture: HorseRangeConsumptionCapture | undefined;
      let planReadCapture: HorsePlanReadCapture | undefined;
      let deepDiveCapture: HorseDeepDiveCapture | undefined;
      try {
        if (this.deps.journalDecision && (this.deps.journalEnabled?.() ?? true)) {
          rangeCapture = new HorseRangeConsumptionCapture(request);
          planReadCapture = new HorsePlanReadCapture(request);
          deepDiveCapture = new HorseDeepDiveCapture(request);
        }
      } catch {
        /* diagnostic capture cannot change admission or selection */
      }
      if (
        request.durableOpponentDonorProfiles !== undefined ||
        request.durableOpponentProfiles !== undefined
      )
        this.deps.noteFeature('horse_observer_unscoped_profiles_refused');
      const observerReceipt = this.observerReads.receipt(request);
      if (request.ownPublicHistory)
        this.deps.noteFeature(
          ownPublicHistoryLoaded(observerReceipt)
            ? 'horse_observer_history_loaded'
            : 'horse_observer_history_refused'
        );
      if (observerReceipt)
        this.deps.noteFeature(`horse_observer_reads_${observerReceipt.disposition}`);
      const planBinding = horsePlanBatchBindingFromRequest(request);
      const planContext = planBinding.planContext;
      const canonicalRng = this.deps.saveRng();
      const rngBefore = this.requestRngSeed(
        { ...request, decisionKey: validatedHorsePolicySamplingKey(request) },
        'fast'
      );
      this.deps.restoreRng(rngBefore);
      const startedAt = this.deps.now();
      // A SLOW RE-DECISION IS A GC PAUSE (2026-12-02): the live rate of major collections inside the acted decide
      // (a profile a thrown decide left open is stopped here, so none is ever left collecting)
      if (this.openDecideGc) this.stopGcProfile(this.openDecideGc);
      const decideGc = (this.openDecideGc = this.startGcProfile());
      const fastStage = request.gameState.stage;
      if (
        (fastStage === 'flop' || fastStage === 'turn' || fastStage === 'river') &&
        Array.isArray(request.gameState.communityCards) &&
        request.gameState.communityCards.length >= 3
      ) {
        // A prewarm is posted for a table; a decision's fence is
        // table:hand:seat:lease:token. Keyed by the whole fence (until
        // 2026-11-13) this check could never match: 4,502 prewarms and no hit on
        // release 08c27924. Both sides now key by the table.
        const prewarmKey = `${streetPrewarmTable(request.fence)}|${fastStage}|${request.gameState.communityCards
          .slice(0, 5)
          .map((c) => `${c.rank}${c.suit}`)
          .join('')}`;
        if (this.prewarmedStreets.has(prewarmKey)) {
          noteHorseStreetPrewarm(
            request.gameState.gameVariant,
            request.gameState.gameMode === 'tournament' ? 'tournament' : 'cash',
            `hit_${fastStage}`
          );
        }
      }
      const phase8 = this.phase8Admission(request);
      const phase8Guard = this.phase8GuardAdmission(request);
      const phase10 = this.phase10Admission(request);
      const features = this.featureAdmission(request);
      const phase11 = this.phase11Admission(request);
      const phase12 = this.phase12Admission(request);
      const phase13 = this.phase13Admission(request);
      let correctiveOriginalFrame: HorseDecisionReadFrame | null = null;
      const phase14 = this.phase14Admission(request, () => ({
        snapshot: request,
        readFrame:
          correctiveOriginalFrame ??
          (() => {
            throw Error('original corrective frame unavailable');
          })(),
      }));
      // STYLE READ LIVE SWITCH (2026-11-13): read once per decision on the monotonic clock (L2), journaled with the
      // replay state (M3); every option off gives {} and the decision options are what they were.
      const styleStates = this.styleSwitch.refresh(performance.now());
      const styleOpts = styleSwitchDecisionOpts(styleStates, request.player.user_id, true);
      const styleBrainOpts = styleSwitchBrainOpts(styleOpts);
      // EVERY DECISION UPGRADE HAS A LIVE SWITCH (2026-11-14): the registered non-style options that have a row, read
      // once per decision on the same clock and journaled with the replay state. No row gives {}: the option key is
      // not passed and the code default decides, exactly as before. The same for every Horse (no Horse id is read).
      const optionStatesRead = this.optionSwitch.refresh(performance.now());
      // THE TRIAL'S VERDICTS RUN WITH THE ACTED DECISION'S OPTIONS (2026-12-03): this builder is the fast look's option
      // literal below field for field (kept a literal there: its order is pinned by HorseOmahaStrategyPrecedence);
      // only the option set, telemetry and observation differ.
      const decideOptsFor = (
        optionOpts: Readonly<Record<string, boolean>>,
        telemetry: boolean,
        observeMind: boolean
      ) =>
        // the fast look's literal below, in its order: request, features, style, switched set, worker-owned keys
        Object.assign(
          { ...request.opts, ...features.flags },
          { multiwayRiverBluffCheckRaise: features.flags.multiwayRiverBluffCheckRaise },
          styleBrainOpts,
          optionOpts,
          {
            v53PloTourneyIcm: this.tournamentFlagOn(request),
            phase8Postflop: phase8Guard.selected ? phase8Guard.mode : phase8.mode,
            phase8PolicyFamily: phase8Guard.selected
              ? ('catastrophe_guard_v1' as const)
              : ('continuation_v2' as const),
            phase10Plo4: phase10.mode,
            phase11Omaha: phase11.mode,
            phase12Remaining: phase12.mode,
            phase13Joint: phase13.mode,
            phase14Corrective: phase14.evaluator ?? undefined,
            decisionTimeMs: request.decisionTimeMs,
            telemetry,
            observeMind,
            mindObservationHand: horseMindHandFromDecision(request),
            mindPlanContext: planContext,
          }
        );
      // THE TRIAL (2026-12-03, HorseOptionTrial.ts): null with no trial row (every decision today), and then nothing
      // below differs from a build without it. ON arm: the verdicts with the option off and on are computed first, from
      // this decision's own seed, the change is screened, and only a change that passes is applied (the switched states
      // then carry the option `on`, so the journaled replay state is the state the decision ran with).
      const trialDecision = this.trialDecisionOf(request, optionStatesRead);
      let trialPre: { before: HorseDecision | null; after: HorseDecision | null } | null = null;
      let trialApplied = false;
      if (trialDecision?.arm === 'on') {
        const before = this.trialVerdict(
          request,
          decideOptsFor(optionSwitchDecisionOpts(optionStatesRead), false, false),
          trialDecision
        );
        const after =
          before === undefined
            ? undefined
            : this.trialVerdict(
                request,
                decideOptsFor(
                  optionSwitchDecisionOpts(
                    optionTrialOnStates(optionStatesRead, trialDecision.trial.option)
                  ),
                  false,
                  false
                ),
                trialDecision
              );
        trialPre = { before: before ?? null, after: after ?? null };
        if (before && after) {
          const trialToCall =
            typeof request.gameState.toCall === 'number' &&
            Number.isFinite(request.gameState.toCall)
              ? Math.max(0, request.gameState.toCall)
              : Math.max(
                  0,
                  Number(request.gameState.currentBet ?? 0) - Number(request.player.bet ?? 0)
                );
          const why = optionTrialScreen(
            trialDecision.trial,
            before,
            after,
            Number(request.player.stack),
            optionTrialSideOf(request.player, request.gameState),
            trialToCall
          );
          if (why) this.deps.optionTrial?.trip(trialDecision.trial, why);
          else trialApplied = true;
        }
      }
      const optionStates: OptionSwitchStates = trialApplied
        ? optionTrialOnStates(optionStatesRead, trialDecision!.trial.option)
        : optionStatesRead;
      const optionBrainOpts = optionSwitchDecisionOpts(optionStates);
      // the decision's own observation counts with the state this decision journals (process switch, see above)
      HorseMind.applyFixedLimitBetsAreNeverProbesOption(optionBrainOpts);
      HorseMind.applyStyleShiftReleaseIsNoiseAwareOption(optionBrainOpts);
      // The V31 loader has no decision: it follows the value this read gives the v3 serving option (FLOP-5 D6).
      noteGtoV31CellContractV3ServingSwitch(optionBrainOpts.gtoV31CellContractV3Serving);
      // P15-A step 4: the worker-owned state this decision reads besides its
      // request and read frame, journaled beside it for exact replay. Capture
      // only; the decision below reads the same values it always has.
      const replayState = horseDecisionReplayState(
        {
          phase8Postflop: phase8Guard.selected ? phase8Guard.mode : phase8.mode,
          ...(phase8Guard.selected ? { phase8CatastropheGuard: phase8Guard.mode } : {}),
          phase10Plo4: phase10.mode,
          phase11Omaha: phase11.mode,
          phase12Remaining: phase12.mode,
          phase13Joint: phase13.mode,
        },
        liveHorsePhase8Safety.disabledReason,
        currentHorseDecisionRuntime(),
        horseCorrectiveReplayState(request.gameState, request.opts?.phase14, phase14.evaluator),
        styleStates,
        optionStates
      );
      let phase14ObservationPrepared = false;
      // Evidence only: an admitted domain's decision that the kernel's declared
      // family refuses, by the first refusing check (closed reason strings from
      // kernelEligibility.ts and kernelTournamentEligibility.ts).
      if (phase14.refusal) this.deps.noteFeature(`phase14_kernel_refused_${phase14.refusal}_seen`);
      if (phase14.evaluator) {
        // Evidence only: how often a live decision is inside the corrective
        // kernel's declared family at all. Applications are counted at commit
        // (phase14_selection_*, phase14_execution_*); without this, zero of
        // those cannot be told from zero eligible spots.
        this.deps.noteFeature('phase14_kernel_eligible_seen');
        try {
          (this.deps.prepareOriginalReads ?? HorseLogic.prepareOriginalReads.bind(HorseLogic))(
            request.player,
            request.gameState,
            {
              ...request.opts,
              ...features.flags,
              multiwayRiverBluffCheckRaise: features.flags.multiwayRiverBluffCheckRaise,
              // the options ON for this Horse read as the decision will (no shadow list here)
              ...styleSwitchBrainOpts(
                styleSwitchDecisionOpts(styleStates, request.player.user_id, false)
              ),
              ...optionBrainOpts,
              observeMind: true,
              mindObservationHand: horseMindHandFromDecision(request),
            }
          );
          phase14ObservationPrepared = true;
          correctiveOriginalFrame = this.captureOriginalReadFrame(request);
        } catch {
          this.deps.noteFeature('phase14_original_reads_unavailable');
        } finally {
          HorseMind.setDecisionScope(null);
        }
      }
      let captured: CapturedHorseMindDecision<ReturnType<typeof HorseLogic.decide>>;
      let rngAfter: number;
      let governorScale: number;
      const styleActive = Object.keys(styleBrainOpts).length > 0;
      if (styleActive) {
        clearStyleShadowEngaged();
        takeStyleReadMs();
      }
      // R1 (2026-11-15): the applied-option registry is per decision; a decision that applies nothing leaves it empty.
      clearStyleOptionsApplied();
      let styleApplied: StyleActionReceiptOption[] = [];
      let styleEngaged: StyleShadowEngagement[] = [];
      let styleLiveEngaged: StyleShadowEngagement[] = [];
      let fastOpts: Parameters<HorseDecisionWorkerDependencies['decide']>[4] | undefined;
      const player = deepFreeze(request.player);
      const gameState = deepFreeze(request.gameState);
      try {
        this.deps.noteFeature('phase5_canonical_state');
        const run = this.atGovernorScale(() =>
          this.deps.captureDecisionEffects(() =>
            this.deps.decide(
              player,
              gameState,
              request.style,
              request.mods,
              (fastOpts = {
                ...request.opts,
                ...features.flags,
                multiwayRiverBluffCheckRaise: features.flags.multiwayRiverBluffCheckRaise,
                ...styleBrainOpts,
                ...optionBrainOpts,
                v53PloTourneyIcm: this.tournamentFlagOn(request),
                phase8Postflop: phase8Guard.selected ? phase8Guard.mode : phase8.mode,
                phase8PolicyFamily: phase8Guard.selected
                  ? 'catastrophe_guard_v1'
                  : 'continuation_v2',
                phase10Plo4: phase10.mode,
                phase11Omaha: phase11.mode,
                phase12Remaining: phase12.mode,
                phase13Joint: phase13.mode,
                phase14Corrective: phase14.evaluator ?? undefined,
                decisionTimeMs: request.decisionTimeMs,
                telemetry: true,
                observeMind: !phase14ObservationPrepared,
                mindObservationHand: horseMindHandFromDecision(request),
                mindPlanContext: planContext,
              }),
              rangeCapture,
              planReadCapture,
              deepDiveCapture
            )
          )
        );
        captured = run.value;
        governorScale = run.scale;
        rngAfter = this.deps.saveRng();
      } finally {
        this.deps.restoreRng(canonicalRng);
        styleApplied = takeStyleOptionsApplied();
        if (styleActive) {
          styleEngaged = takeStyleShadowEngaged();
          styleLiveEngaged = takeStyleLiveEngaged();
          // LATENCY (2026-11-13): the style read's own time in this decision, against the 0.25 ms budget. Counted only
          // when a consumer read a style (M2 note: a decision where none ran would dilute the over-budget share).
          const styleMs = takeStyleReadMs();
          if (styleMs > 0) {
            this.deps.noteDecision('style_read', styleMs);
            this.deps.noteFeature('style_read_timed_seen');
            if (styleMs > STYLE_READ_BUDGET_MS)
              this.deps.noteFeature('style_read_over_budget_seen');
          }
        }
      }
      // One telemetry-on brain evaluation finished: the denominator of the
      // brain-stage clamps it may have counted. Deep second looks record no
      // watchcounter and are not counted (BrainTelemetry opportunity reasons).
      noteHorseTelemetryOpportunity(
        request.gameState.gameVariant,
        request.gameState.gameMode === 'tournament' ? 'tournament' : 'cash',
        'decision_evaluated'
      );
      if (
        !captured.value.policyFallback &&
        horseHybridDecisionMatches(request.gameState.gameMode, request.style, request.mods)
      ) {
        if (request.gameState.gameMode === 'cash')
          this.deps.noteFeature('hybrid_v1_cash_grinder_decided');
        else this.deps.noteFeature('hybrid_v1_tournament_tricky_decided');
      }
      this.bindPhase8Authority(captured.value, phase8.receipt);
      this.bindPhase8GuardAuthority(captured.value, phase8Guard.receipt);
      this.bindPhase10Authority(captured.value, phase10.receipt);
      if (features.receipt) captured.value.featureAuthority = features.receipt;
      this.bindPhase11Authority(captured.value, phase11.receipt);
      this.bindPhase12Authority(captured.value, phase12.receipt);
      this.bindPhase13Authority(captured.value, phase13.receipt);
      this.bindPhase14Authority(captured.value, phase14.receipt);
      // R1 ACTION-CHANGE RECEIPT (2026-11-15): before the decision is journaled and sent. Hand Analysis B1: the same
      // three skip rules as the shadow re-decision (never with work queued behind this one, never once this decision
      // has spent the shadow budget, only at the committed governor scale); every skip is receipted. Like the shadow,
      // the receipt is a work-budget observation, so exact replay does not compare it (HorseDecisionReplay.stableReceipt).
      let receiptScaleMoved = true;
      if (
        styleApplied.length > 0 &&
        fastOpts &&
        captured.value.policyFallback !== 'brain_exception'
      ) {
        try {
          receiptScaleMoved = this.deps.governorScale() !== governorScale;
        } catch {
          /* an unreadable scale is a moved scale: skip */
        }
      }
      if (
        styleApplied.length === 0 ||
        !fastOpts ||
        captured.value.policyFallback === 'brain_exception'
      ) {
        /* nothing applied: no receipt */
      } else if (this.pendingRequestIds.size > 1)
        this.deps.noteFeature('style_action_receipt_skipped_backlog_seen');
      else if (!(Math.max(0, this.deps.now() - startedAt) <= STYLE_SHADOW_REDECIDE_BUDGET_MS))
        this.deps.noteFeature('style_action_receipt_skipped_budget_seen');
      else if (receiptScaleMoved) this.deps.noteFeature('style_action_receipt_skipped_scale_seen');
      else
        this.styleActionReceipt(
          request,
          player,
          gameState,
          fastOpts,
          styleApplied,
          captured.value,
          rngBefore,
          governorScale
        );
      // OPTION SHADOW (2026-11-18): an option in shadow passed nothing to the brain above, so the acted decision is the
      // release default's. ONE of the options in shadow is re-decided flipped, never acted on; the same skip rules as
      // the action receipt plus a per-minute budget. No option in shadow: nothing runs and nothing is counted.
      // ON_SHADOW (2026-11-19): an option in on_shadow passed true above (exactly as on) and takes its turn here with
      // the shadow options; its re-decision passes false.
      // SHADOW STAGE (2026-11-20, HorseOptionShadowStage): a staged option (PLO4/PLO5 cash, hold'em) is left out of a decision
      // outside its games and streets. When the pick is a staged option NOTHING of its re-decision runs here: it is
      // handed over after the answer is sent (below) and runs on a later turn of an idle worker, so the time from
      // request to response is that of no row. An option that is not staged takes exactly the path it had.
      // PEOPLE FIRST (2026-11-21, HorseOptionShadow): the per-minute budget never refuses a decision with a person
      // dealt in; the Horse-only decisions of that minute are dropped instead. Every skip also counts its
      // person-present subset (option_shadow_skipped_<reason>_person_seen). The latency guards hold for everyone.
      // A staged pick reads no seat here (its person split is taken after the answer, runOptionShadowStage).
      const stageTable = this.deps.optionShadowStage ?? OPTION_SHADOW_STAGE;
      const shadowOptions = optionShadowStageInScope(
        optionSwitchShadowOptions(optionStates),
        player,
        gameState,
        stageTable
      );
      const shadowPick =
        shadowOptions.length > 0 ? optionShadowPick(shadowOptions, request.decisionKey) : null;
      const stagedPick = optionShadowStaged(shadowPick, stageTable);
      let shadowPerson: boolean | undefined;
      const shadowPersonDealt = (): boolean => {
        if (shadowPerson === undefined) {
          try {
            shadowPerson = optionShadowPersonPresence(
              gameState as unknown as Parameters<typeof optionShadowPersonPresence>[0],
              request.player.user_id
            ).personDealt;
          } catch {
            shadowPerson = false;
          }
        }
        return shadowPerson;
      };
      const shadowSkipped = (reason: string): void => {
        this.deps.noteFeature(`option_shadow_skipped_${reason}_seen`);
        if (shadowPersonDealt())
          this.deps.noteFeature(`option_shadow_skipped_${reason}_person_seen`);
      };
      if (
        stagedPick ||
        shadowOptions.length === 0 ||
        !fastOpts ||
        captured.value.policyFallback === 'brain_exception'
      ) {
        /* nothing in shadow, or a staged pick (after the answer): no receipt here */
      } else if (this.pendingRequestIds.size > 1) shadowSkipped('backlog');
      else if (!(Math.max(0, this.deps.now() - startedAt) <= STYLE_SHADOW_REDECIDE_BUDGET_MS))
        shadowSkipped('budget');
      else {
        let shadowScaleMoved = true;
        try {
          shadowScaleMoved = this.deps.governorScale() !== governorScale;
        } catch {
          /* an unreadable scale is a moved scale: skip */
        }
        // HOLD'EM SHADOW (2026-11-24): an inline (before the answer) re-decision in a hold'em game runs under the
        // stage's latency breaker, so a slow option holds at most one live decision per worker
        const holdem = optionShadowStageIsHoldem(optionShadowStageGameOf(player, gameState));
        const breakerOff = holdem && this.optionShadowStageGuard.disabled(shadowPick!);
        const admitted =
          shadowScaleMoved || breakerOff
            ? null
            : this.optionShadowBudget.admit(this.deps.now(), shadowPersonDealt());
        if (shadowScaleMoved) shadowSkipped('scale');
        else if (breakerOff) shadowSkipped('stage_disabled');
        else if (admitted === null) shadowSkipped('rate');
        else {
          if (admitted === 'person_over')
            this.deps.noteFeature('option_shadow_rate_person_over_seen');
          const pick = shadowPick!;
          for (let i = 1; i < shadowOptions.length; i++)
            this.deps.noteFeature('option_shadow_rotated_out_seen');
          const timed = this.optionShadowReceipt(
            request,
            player,
            gameState,
            fastOpts,
            pick,
            optionStates[pick],
            captured.value,
            rngBefore,
            governorScale
          );
          if (holdem && timed !== null && this.optionShadowStageGuard.note(pick, timed.wallMs))
            this.deps.noteFeature('option_shadow_inline_self_disabled_seen');
        }
      }
      // THE TRIAL, OFF ARM (2026-12-03): the acted decision above is exactly a build without the trial; the option's
      // verdict (on, from the same seed) is computed here, after it, and never acted on. Both arms then name before,
      // after and applied in one receipt that rides the reply (action kinds only).
      let trialReceipt: OptionTrialReceipt | undefined;
      if (trialDecision) {
        try {
          if (trialDecision.arm === 'off') {
            const after =
              captured.value.policyFallback === 'brain_exception'
                ? undefined
                : this.trialVerdict(
                    request,
                    decideOptsFor(
                      optionSwitchDecisionOpts(
                        optionTrialOnStates(optionStates, trialDecision.trial.option)
                      ),
                      false,
                      false
                    ),
                    trialDecision
                  );
            trialReceipt = optionTrialReceiptOf(
              trialDecision,
              captured.value,
              after ?? null,
              false
            );
          } else
            trialReceipt = optionTrialReceiptOf(
              trialDecision,
              trialPre?.before ?? null,
              trialApplied ? captured.value : (trialPre?.after ?? null),
              trialApplied
            );
          for (const key of optionTrialCounterKeys(trialReceipt)) this.deps.noteFeature(key);
        } catch {
          trialReceipt = undefined;
          this.deps.noteFeature('option_trial_receipt_failed_seen');
        }
      }
      if (!horseDecisionEffectsAreValid(captured.effects)) {
        throw new Error('Horse decision captured invalid plan effects');
      }
      const effects = horseReferenceWagerWasRetained(captured.value) ? captured.effects : [];
      if (
        !horseDecisionEffectsMatchRequest(effects, {
          userId: request.player.user_id,
          history: request.gameState.actionHistory,
          street: request.gameState.stage,
          brainFallback: captured.value.policyFallback === 'brain_exception',
          planContext,
        })
      )
        throw Error('Horse decision captured mismatched plan effects');
      if (captured.effects.length > 0 && effects.length === 0) {
        this.deps.noteFeature('phase15_reference_plans_retired');
      }
      let readFrame: HorseDecisionReadFrame | null = correctiveOriginalFrame;
      try {
        if (!readFrame) {
          const handKey = horsePlanHandKey(request.gameState.actionHistory, planContext);
          readFrame = encodeHorseDecisionReads(
            (this.deps.snapshotDecisionReads ?? HorseMind.snapshotDecisionReads.bind(HorseMind))(
              request.gameState.players,
              handKey,
              {
                variant: request.gameState.gameVariant ?? 'nlh',
                mode:
                  request.gameState.gameMode === 'tournament' || request.gameState.tournament
                    ? 'tournament'
                    : 'cash',
                size:
                  (request.gameState.dealtSeatIds?.length ?? request.gameState.players.length) <= 2
                    ? 'hu'
                    : (request.gameState.dealtSeatIds?.length ??
                          request.gameState.players.length) <= 5
                      ? 'short'
                      : 'full',
              }
            ),
            request.gameState.players,
            handKey,
            planContext
          );
        }
      } catch {
        // Missing replay evidence must not discard an already computed fast
        // decision. A later second look will explicitly retain that decision.
        this.deps.noteFeature('phase15_second_look_reads_unavailable');
      }
      if (captured.value.tournamentUtility?.evidence) {
        captured.value = {
          ...captured.value,
          tournamentUtility: {
            ...captured.value.tournamentUtility,
            readFrameSha256: readFrame?.sha256 ?? null,
          },
        };
      }
      // P10.1: the PLO4 input binding names the same original read frame.
      if (captured.value.plo4Policy?.inputs) {
        captured.value = {
          ...captured.value,
          plo4Policy: { ...captured.value.plo4Policy, readFrameSha256: readFrame?.sha256 ?? null },
        };
      }
      const at = startedAt;
      for (const [key, entry] of this.secondLookReads) {
        if (at - entry.at > HorseDecisionWorkerRuntime.SECOND_LOOK_READ_TTL_MS)
          this.secondLookReads.delete(key);
      }
      const readKey = this.readViewKey(request, rngBefore);
      const ambiguous = this.secondLookReads.has(readKey);
      this.secondLookReads.delete(readKey);
      while (this.secondLookReads.size >= HorseDecisionWorkerRuntime.MAX_SECOND_LOOK_READS) {
        this.secondLookReads.delete(this.secondLookReads.keys().next().value!);
      }
      const stagedLook: StagedLook | null =
        stagedPick && fastOpts && captured.value.policyFallback !== 'brain_exception'
          ? {
              option: shadowPick!,
              fast: { action: captured.value.action, amount: captured.value.amount },
            }
          : null;
      this.secondLookReads.set(readKey, {
        at,
        frame: ambiguous ? null : readFrame,
        snapshot: request,
        observerReads: this.observerReads.receipt(request),
        staged: stagedLook,
      });
      const computeMs = Math.max(0, this.deps.now() - startedAt);
      this.deps.noteDecision(request.gameState.gameVariant || 'nlh', computeMs);
      this.noteDecideGc(decideGc);
      try {
        const ruleReceipts = decisionRuleReceiptsSoFar();
        const tournamentDecision = horseTournamentDecisionRecord(
          request.gameState,
          request.player,
          decisionTournamentNoteSoFar(),
          ruleReceipts
        );
        if (this.deps.journalEnabled?.() ?? true)
          this.deps.journalDecision?.(request, {
            snapshot: request.savedProfilePresence
              ? {
                  ...request,
                  savedProfilePresence: verifiedSavedPresence(
                    request,
                    request.savedProfilePresence
                  ),
                }
              : request,
            observerReads: this.observerReads.receipt(request),
            readFrame,
            rangeConsumption: rangeCapture?.finish(readFrame?.sha256 ?? null),
            planReads: planReadCapture?.finish(readFrame?.sha256 ?? null),
            deepDive: deepDiveCapture?.finish(captured.value, readFrame?.sha256 ?? null),
            planContext,
            planBinding,
            decision: captured.value,
            effects,
            rngBefore,
            rngAfter,
            computeMs,
            governorScale,
            readiness: this.deps.workerReadiness(),
            runtimePins: 'incomplete',
            replayState,
            lifecycleVersion: 1,
            // RULE RECEIPTS (2026-11-15): each receipted rule that changed this decision, with the action it was
            // given and the action it left, in order (BrainTelemetry.noteDecisionRuleReceipt). This record's fence
            // names the table and hand, so every such firing can be opened at the hand. Absent when no receipted
            // rule changed the decision: every other record is byte for byte what it was.
            ...(ruleReceipts ? { ruleReceipts } : {}),
            // THE TOURNAMENT DECISION RECORD (lead-14 MTTBET 2026-12-04): on a tournament decision only, which roll, rule
            // or option decided it, the payout state and bubble factor the engine used, and a pointer to the payout
            // ladder (HorseTournamentDecisionRecord). A cash decision's record is byte for byte what it was.
            ...(tournamentDecision ? { tournamentDecision } : {}),
            // SHADOW STAGE (2026-11-20): staged receipts of EARLIER decisions of this worker ride here (each names
            // its own decision by decisionKey, requestId and decisionTimeMs). No new record kind: an engine of any
            // release reads this record as the decision record it is. Absent when there is none.
            ...(this.stagedOptionShadowReceipts.length > 0
              ? { stagedOptionShadowReceipts: this.stagedOptionShadowReceipts.splice(0) }
              : {}),
          });
      } catch {
        this.deps.noteFeature('phase15_journal_capture_unavailable');
      }
      // PER-HAND OPTION RECEIPTS (2026-11-25): the listed options that changed this decision, action kinds only
      // (HorseHandOptionReceipts). Read from the receipts the decision already recorded: synchronous, pure, total.
      // Undefined when none, and the reply below then carries no such key.
      const optionReceipts = handOptionReceiptsOf(decisionRuleReceiptsSoFar());
      // Reserve before promising issuance. The synchronous lane cannot run a
      // commit until send returns; a failed send relinquishes only this reservation.
      const planIssueDisposition = this.issuePlanBatch(
        planBinding,
        effects,
        startedAt,
        captured.value,
        request
      );
      try {
        this.send({
          type: 'FAST_RESULT',
          observerHistoryAckDigest: this.observerReads.historyAcknowledgement(request),
          requestId: request.requestId,
          planBinding,
          planIssueDisposition,
          generation: request.generation,
          fence: request.fence,
          decision: captured.value,
          rngBefore,
          rngAfter,
          computeMs,
          governorScale,
          phase8Authority: this.phase8Authority.receipt(),
          phase8GuardAuthority: this.phase8GuardAuthority.receipt(),
          phase10Authority: this.phase10Authority.receipt(),
          featureAuthority: this.featureAuthority.receipt(),
          phase11Authority: this.phase11AuthorityReceipts(),
          phase12Authority: this.phase12AuthorityReceipts(),
          phase13Authority: this.phase13AuthorityReceipts(),
          phase14Authority: this.phase14AuthorityReceipts(request),
          phase14OriginalBinding: correctiveOriginalFrame
            ? {
                inputDigest: evidenceDigest(request),
                readFrameDigest: evidenceDigest(correctiveOriginalFrame),
              }
            : undefined,
          // Retain intent only when the reference wager survived every later
          // policy owner. The client separately binds its hand, horse and street.
          effects,
          ...(optionReceipts ? { optionReceipts } : {}),
          // THE TRIAL (2026-12-03): absent with no trial, so every other reply is byte for byte what it was
          ...(trialReceipt ? { trialReceipt } : {}),
        });
      } catch (error) {
        const key = JSON.stringify([planBinding.generation, planBinding.fence]);
        const entry = this.issuedPlanBatches.get(key);
        if (
          planIssueDisposition !== 'reissue_unavailable' &&
          entry?.bindingKey === horsePlanBatchBindingKey(planBinding)
        )
          this.issuedPlanBatches.delete(key);
        throw error;
      }
      this.deps.noteFeature(`phase15_plan_issue_${planIssueDisposition}`);
      // OPPONENT RECORD LONG WINDOW (2026-12-01): the window this hand's runtime settings name (absent at the default:
      // nothing). The first time a long window is named the worker starts writing and loads the long layer, after the
      // answer and off the decision path (loadOwnRecordLongLayer).
      try {
        const w = opponentRecordWindowOf(request.opts ?? {});
        if (w) {
          this.ownRecordWindow = w;
          if (this.ownRecordLoad === 'idle') void this.loadOwnRecordLongLayer(w);
        }
      } catch {
        this.deps.noteFeature('own_record_window_read_failed_seen');
      }
      // SHADOW STAGE (2026-11-20): the answer is sent. A staged pick is handed over here, in constant time and without
      // reading the table's seats; execute() schedules it once this job has ended (scheduleOptionShadowStage).
      if (stagedPick && fastOpts && captured.value.policyFallback !== 'brain_exception') {
        // RARE-SPOT ADMISSION (2026-12-01): after the answer, the decision's in-scope staged options that declare an
        // `eligible` check are asked whether they could act on this answer; an eligible one takes the pick (rotation
        // among the eligible only). Nothing of this runs before the answer, and with no such option nothing runs.
        let option = shadowPick!;
        let eligible = false;
        try {
          const able = optionShadowStageEligibleOf(
            shadowOptions,
            player,
            gameState,
            captured.value,
            stageTable
          );
          if (able.length > 0) {
            option = optionShadowPick(able, request.decisionKey) ?? option;
            eligible = true;
            if (stagedLook) stagedLook.option = option;
          }
        } catch {
          this.deps.noteFeature('option_shadow_stage_eligible_failed_seen');
        }
        this.optionShadowStageDeferred = {
          request,
          player,
          gameState,
          base: fastOpts,
          option,
          state: optionStates[option],
          actual: { action: captured.value.action, amount: captured.value.amount },
          rngBefore,
          governorScale,
          actedMs: computeMs,
          table: stageTable,
          lane: this.laneJobs,
          ...(eligible
            ? {
                eligible: true,
                frame: ambiguous ? null : readFrame,
                planContext,
                handedAt: this.deps.now(),
              }
            : {}),
          look: stagedLook,
        };
      }
      // LIVE ENGAGEMENT RECEIPTS (2026-11-15): an option that is ON and applied its adjustment in this decision is
      // counted by format, once per engaged option per decision. Telemetry only: nothing re-decides because of an ON
      // option (the live counterfactual is Hold'em Strategy's R1), and the shadow below is unchanged.
      const styleFormat =
        styleLiveEngaged.length > 0 ? styleReceiptFormat(request.gameState) : 'cash';
      // style_engaged_<opt>_<c|t|l>_seen: 7 options x 3 formats = 21 keys
      for (const e of styleLiveEngaged)
        this.deps.noteFeature(
          `style_engaged_${styleShadowOptionCode(e.option)}_${styleReceiptFormatCode(styleFormat)}_seen`
        );
      // SHADOW (2026-11-13): after the committed result is sent, before this turn of the loop ends (so Horse memory
      // is exactly what the decision read). M2: at most ONE re-decision per decision, never with work queued behind
      // this one, never when the committed decision already took longer than the budget, and only at the committed
      // governor scale; every skip is receipted.
      if (styleEngaged.length > 0 && fastOpts) {
        let scaleMoved = true;
        try {
          scaleMoved = this.deps.governorScale() !== governorScale;
        } catch {
          /* an unreadable scale is a moved scale: skip */
        }
        if (this.pendingRequestIds.size > 1)
          this.deps.noteFeature('style_shadow_skipped_backlog_seen');
        else if (!(computeMs <= STYLE_SHADOW_REDECIDE_BUDGET_MS))
          this.deps.noteFeature('style_shadow_skipped_budget_seen');
        else if (scaleMoved) this.deps.noteFeature('style_shadow_skipped_scale_seen');
        else {
          const pick = styleShadowPick(styleEngaged, request.decisionKey)!;
          for (let i = 1; i < styleEngaged.length; i++)
            this.deps.noteFeature('style_shadow_rotated_out_seen');
          this.styleShadowRedecide(
            request,
            player,
            gameState,
            fastOpts,
            pick,
            captured.value,
            rngBefore,
            governorScale,
            (styleOpts.styleCanaryOptions ?? []).includes(pick.option)
          );
        }
      }
      return captured.value.policyFallback === 'brain_exception' ? 'exception' : 'success';
    } finally {
      clearDecisionRecord();
      clearDecisionHud();
    }
  }

  /**
   * R1 STYLE ACTION-CHANGE RECEIPT (2026-11-15). The decision applied at least one ON style option (or a
   * tight-player response). ONE of them, picked from the decision key, is taken out and the same request is decided
   * again: from the same RNG position, at the committed governor scale, with the counters suspended, the once-per-
   * decision read receipts suppressed, observation off, no shadow list, and the Horse-memory effects captured and
   * discarded. The committed decision is not changed except for the journal field styleActionReceipt; the RNG and the
   * per-decision registries are restored after. Deterministic (no clock, no queue state), so the runtime replay
   * re-derives the same receipt. Counted once per FAST decision: <option>_changed_action_seen when the final action
   * or amount differs.
   */
  private styleActionReceipt(
    request: FastHorseDecisionRequest,
    player: FastHorseDecisionRequest['player'],
    gameState: FastHorseDecisionRequest['gameState'],
    base: NonNullable<Parameters<HorseDecisionWorkerDependencies['decide']>[4]>,
    applied: readonly StyleActionReceiptOption[],
    committed: HorseDecision,
    rngBefore: number,
    committedScale: number
  ): void {
    const option = styleActionReceiptPick(applied, request.decisionKey);
    if (!option) return;
    const saved = this.deps.saveRng();
    let without: HorseDecision | null = null;
    try {
      this.deps.restoreRng(rngBefore);
      const opts = {
        ...base,
        [option]: false,
        styleShadow: [],
        telemetry: false,
        observeMind: false,
      } as typeof base;
      const run = this.atGovernorScale(() =>
        withIcmTableSharedCacheReadOnly(() =>
          withBrainTelemetrySuspended(() =>
            withOncePerDecisionReceiptsSuppressed(
              () =>
                this.deps.captureDecisionEffects(() =>
                  this.deps.decide(player, gameState, request.style, request.mods, opts)
                ).value
            )
          )
        )
      );
      without = run.scale === committedScale ? run.value : null;
    } catch {
      without = null;
    } finally {
      this.deps.restoreRng(saved);
      // the re-decision's own registry entries belong to no decision
      clearStyleOptionsApplied();
      clearStyleShadowEngaged();
      takeStyleReadMs();
    }
    const receipt = styleActionReceiptOf(option, applied, committed, without);
    committed.styleActionReceipt = receipt;
    // PICKED (2026-11-18, NLH-CASH I3): the re-decision answered at the committed scale, so this decision is in the
    // option's denominator: <option>_changed_action_seen / <option>_receipt_picked_seen is its change rate (a
    // decision applies several options and only one is re-decided, so the changed count alone is not a rate).
    if (receipt.without !== null) {
      switch (option) {
        case 'styleValueBettorNotManiac':
          this.deps.noteFeature('style_value_bettor_not_maniac_receipt_picked_seen');
          break;
        case 'styleBigBetHonesty':
          this.deps.noteFeature('style_big_bet_honesty_receipt_picked_seen');
          break;
        case 'styleRaiseRespect':
          this.deps.noteFeature('style_raise_respect_receipt_picked_seen');
          break;
        case 'styleTightReRaiserRespect':
          this.deps.noteFeature('style_tight_reraiser_respect_receipt_picked_seen');
          break;
        case 'styleFoldRatePreRepair':
          this.deps.noteFeature('style_fold_rate_pre_repair_receipt_picked_seen');
          break;
        case 'styleValueExtraction':
          this.deps.noteFeature('style_value_extraction_receipt_picked_seen');
          break;
        case 'styleFoldBluff':
          this.deps.noteFeature('style_fold_bluff_receipt_picked_seen');
          break;
        case 'styleTightPlayerExploit':
          this.deps.noteFeature('style_tight_player_exploit_receipt_picked_seen');
          break;
        case 'styleStealTightBlinds':
          this.deps.noteFeature('style_steal_tight_blinds_receipt_picked_seen');
          break;
      }
    }
    if (!receipt.changed) return;
    switch (option) {
      case 'styleValueBettorNotManiac':
        this.deps.noteFeature('style_value_bettor_not_maniac_changed_action_seen');
        break;
      case 'styleBigBetHonesty':
        this.deps.noteFeature('style_big_bet_honesty_changed_action_seen');
        break;
      case 'styleRaiseRespect':
        this.deps.noteFeature('style_raise_respect_changed_action_seen');
        break;
      case 'styleTightReRaiserRespect':
        this.deps.noteFeature('style_tight_reraiser_respect_changed_action_seen');
        break;
      case 'styleFoldRatePreRepair':
        this.deps.noteFeature('style_fold_rate_pre_repair_changed_action_seen');
        break;
      case 'styleValueExtraction':
        this.deps.noteFeature('style_value_extraction_changed_action_seen');
        break;
      case 'styleFoldBluff':
        this.deps.noteFeature('style_fold_bluff_changed_action_seen');
        break;
      case 'styleTightPlayerExploit':
        this.deps.noteFeature('style_tight_player_exploit_changed_action_seen');
        break;
      case 'styleStealTightBlinds':
        this.deps.noteFeature('style_steal_tight_blinds_changed_action_seen');
        break;
    }
  }

  /**
   * OPTION SHADOW RECEIPT (2026-11-18, HorseOptionShadow). The style action-receipt re-decision (styleActionReceipt
   * above) with ONE option in shadow flipped instead of an applied style option taken out: same RNG position,
   * committed governor scale, counters suspended, once-per-decision receipts suppressed, observation off, no style
   * shadow list, Horse-memory effects captured and discarded; the RNG and per-decision registries restored after.
   * The committed decision is not changed except for the journal field optionShadowReceipt. Counted
   * option_shadow_<option>_<changed|same>_seen (+ _person_seen when a person was dealt in).
   */
  /** THE TRIAL (2026-12-03): the trial this decision is in, or null. Never throws. */
  private trialDecisionOf(
    request: FastHorseDecisionRequest | DeepHorseDecisionRequest,
    states: OptionSwitchStates
  ): OptionTrialDecision | null {
    const holder = this.deps.optionTrial;
    if (!holder) return null;
    try {
      return optionTrialDecisionOf(holder.current(performance.now()), states, request);
    } catch {
      return null;
    }
  }

  /**
   * THE TRIAL'S VERDICT (2026-12-03): one re-decision with `opts`, from this decision's own seed (rngBefore), by the
   * option shadow's method: committed governor scale, counters suspended, once-per-decision receipts suppressed,
   * observation off, no style shadow list, Horse-memory effects captured and discarded, the RNG and the per-decision
   * registries restored after. Undefined when it threw; a verdict over OPTION_TRIAL_HARD_MS trips the trial in this
   * worker (the decision is still answered).
   */
  private trialVerdict(
    request: FastHorseDecisionRequest,
    opts: Readonly<Record<string, unknown>>,
    trial: OptionTrialDecision
  ): HorseDecision | undefined {
    const saved = this.deps.saveRng();
    const t0 = performance.now();
    let out: HorseDecision | undefined;
    try {
      this.deps.restoreRng(
        this.requestRngSeed(
          { ...request, decisionKey: validatedHorsePolicySamplingKey(request) },
          'fast'
        )
      );
      const player = deepFreeze(request.player);
      const gameState = deepFreeze(request.gameState);
      const run = this.atGovernorScale(() =>
        withBrainTelemetrySuspended(() =>
          withOncePerDecisionReceiptsSuppressed(
            () =>
              this.deps.captureDecisionEffects(() =>
                this.deps.decide(player, gameState, request.style, request.mods, {
                  ...(opts as NonNullable<
                    Parameters<HorseDecisionWorkerDependencies['decide']>[4]
                  >),
                  styleShadow: [],
                  telemetry: false,
                  observeMind: false,
                })
              ).value
          )
        )
      );
      out = run.value;
    } catch {
      out = undefined;
      this.deps.noteFeature('option_trial_verdict_failed_seen');
    } finally {
      this.deps.restoreRng(saved);
      clearStyleOptionsApplied();
      clearStyleShadowEngaged();
      takeStyleReadMs();
      const ms = performance.now() - t0;
      this.deps.noteDecision('option_trial_verdict', ms);
      if (!(ms <= OPTION_TRIAL_HARD_MS)) this.deps.optionTrial?.trip(trial.trial, 'slow');
    }
    return out;
  }

  /**
   * THE TRIAL'S DEEP VERDICT: screens ON-arm DEEP second-look trial decisions on the same frozen readView
   * and rngBefore before acting, tripping and falling back to OFF on undeclared/stackoff changes.
   */
  private deepTrialVerdict(
    request: DeepHorseDecisionRequest,
    readView: ReturnType<typeof decodeHorseDecisionReads>,
    opts: NonNullable<Parameters<HorseDecisionWorkerDependencies['decide']>[4]>,
    trial: OptionTrialDecision
  ): HorseDecision | undefined {
    const saved = this.deps.saveRng();
    const t0 = performance.now();
    let out: HorseDecision | undefined;
    let trippedSlow = false;
    try {
      this.deps.restoreRng(request.rngBefore);
      const player = deepFreeze(request.player);
      const gameState = deepFreeze(request.gameState);
      const run = this.atGovernorScale(() =>
        withBrainTelemetrySuspended(() =>
          withOncePerDecisionReceiptsSuppressed(() =>
            HorseMind.runInSandbox(
              readView,
              () =>
                this.deps.captureDecisionEffects(() =>
                  this.deps.decide(player, gameState, request.style, request.mods, {
                    ...opts,
                    styleShadow: [],
                    telemetry: false,
                    observeMind: false,
                  })
                ).value
            )
          )
        )
      );
      out = run.value;
    } catch {
      out = undefined;
      this.deps.noteFeature('option_trial_verdict_failed_seen');
    } finally {
      this.deps.restoreRng(saved);
      clearStyleOptionsApplied();
      clearStyleShadowEngaged();
      takeStyleReadMs();
      const ms = performance.now() - t0;
      this.deps.noteDecision('option_trial_verdict', ms);
      if (!(ms <= OPTION_TRIAL_HARD_MS * Math.max(1, request.deepEquity))) {
        this.deps.optionTrial?.trip(trial.trial, 'slow');
        trippedSlow = true;
      }
    }
    return trippedSlow ? undefined : out;
  }

  private optionShadowReceipt(
    request: FastHorseDecisionRequest,
    player: FastHorseDecisionRequest['player'],
    gameState: FastHorseDecisionRequest['gameState'],
    base: NonNullable<Parameters<HorseDecisionWorkerDependencies['decide']>[4]>,
    option: string,
    state: OptionSwitchValue | undefined,
    committed: HorseDecision,
    rngBefore: number,
    committedScale: number,
    stage: OptionShadowStageTable | null = null,
    sink: ((receipt: OptionShadowReceipt) => void) | null = null
  ): { wallMs: number; threadCpuMs: number; majorGcMs: number } | null {
    const flippedTo = optionSwitchShadowFlip(
      option,
      base as Readonly<Record<string, unknown>>,
      state
    );
    if (flippedTo === null) return null;
    const saved = this.deps.saveRng();
    // SHADOW STAGE BREAKER (2026-11-23): a staged re-decision is also timed on this thread's CPU (read only when
    // staged, so the inline option shadow is unchanged)
    const c0 = stage ? this.readThreadCpuMs() : Number.NaN;
    // A SLOW RE-DECISION IS A GC PAUSE (2026-12-02): a staged re-decision's major collections are not the option's
    const gc = stage ? this.startGcProfile() : null;
    let majorGcMs = Number.NaN;
    const t0 = performance.now();
    let redecideMs = 0;
    let threadCpuMs = Number.NaN;
    let would: HorseDecision | null = null;
    try {
      this.deps.restoreRng(rngBefore);
      const opts = {
        ...base,
        // SHADOW STAGE: a staged option flipped to true takes its companions true as well (none otherwise)
        ...(stage
          ? optionShadowStageCompanions(
              option,
              flippedTo,
              base as Readonly<Record<string, unknown>>,
              stage
            )
          : {}),
        [option]: flippedTo,
        styleShadow: [],
        telemetry: false,
        observeMind: false,
      } as typeof base;
      const run = this.atGovernorScale(() =>
        withIcmTableSharedCacheReadOnly(() =>
          withBrainTelemetrySuspended(() =>
            withOncePerDecisionReceiptsSuppressed(
              () =>
                this.deps.captureDecisionEffects(() =>
                  this.deps.decide(player, gameState, request.style, request.mods, opts)
                ).value
            )
          )
        )
      );
      if (run.scale === committedScale) would = run.value;
      else this.deps.noteFeature('option_shadow_scale_mismatch_seen');
    } catch {
      would = null;
      this.deps.noteFeature('option_shadow_redecide_failed_seen');
    } finally {
      this.deps.restoreRng(saved);
      // the re-decision's own registry entries belong to no decision
      clearStyleOptionsApplied();
      clearStyleShadowEngaged();
      takeStyleReadMs();
      redecideMs = performance.now() - t0;
      if (stage) threadCpuMs = this.readThreadCpuMs() - c0;
      if (gc) majorGcMs = this.stopGcProfile(gc).majorGcMs;
      this.deps.noteDecision('option_shadow_redecide', redecideMs);
    }
    try {
      const presence = optionShadowPersonPresence(
        gameState as unknown as Parameters<typeof optionShadowPersonPresence>[0],
        request.player.user_id
      );
      const receipt = optionShadowReceiptOf({
        option,
        flippedTo,
        actual: committed,
        would,
        street: gameState.stage,
        variant: gameState.gameVariant || 'nlh',
        format: gameState.gameMode === 'tournament' || gameState.tournament ? 'tournament' : 'cash',
        ...presence,
      });
      // a staged re-decision runs after the answer: its receipt goes to its own journal record, not the decision's
      if (sink) sink(receipt);
      else committed.optionShadowReceipt = receipt;
      for (const key of optionShadowCounterKeys(receipt)) this.deps.noteFeature(key);
    } catch {
      this.deps.noteFeature('option_shadow_unencodable_seen');
    }
    return { wallMs: redecideMs, threadCpuMs, majorGcMs };
  }

  /** A started GC profile, or null (absent dependency, no profiler, or it threw). Never throws. */
  private startGcProfile(): HorseDecisionGcProfile | null {
    try {
      return this.deps.gcProfile?.() ?? null;
    } catch {
      return null;
    }
  }

  /** Stops a GC profile. Never throws: NaN readings when it cannot. */
  private stopGcProfile(p: HorseDecisionGcProfile): { majorGcMs: number; allocatedBytes: number } {
    try {
      return p.stop();
    } catch {
      return { majorGcMs: Number.NaN, allocatedBytes: Number.NaN };
    }
  }

  /** The acted decide's major collections: decide_major_gc_seen when one ran inside it (the live rate's numerator;
   *  its denominator is decide_gc_profiled_seen). Telemetry only. */
  private noteDecideGc(p: HorseDecisionGcProfile | null): void {
    if (this.openDecideGc === p) this.openDecideGc = null;
    if (!p) return;
    const { majorGcMs } = this.stopGcProfile(p);
    if (!Number.isFinite(majorGcMs)) return;
    this.deps.noteFeature('decide_gc_profiled_seen');
    if (majorGcMs > 0) this.deps.noteFeature('decide_major_gc_seen');
  }

  /** This thread's CPU time in ms, NaN when the dependency is absent or cannot read it (never throws). */
  private readThreadCpuMs(): number {
    try {
      const ms = this.deps.threadCpuMs?.();
      return typeof ms === 'number' ? ms : Number.NaN;
    } catch {
      return Number.NaN;
    }
  }

  /** Whether a person was dealt into a staged decision's hand (after the answer; unreadable seats: Horse-only). */
  private stagedPersonDealt(task: OptionShadowStageDeferred): boolean {
    try {
      return optionShadowPersonPresence(
        task.gameState as unknown as Parameters<typeof optionShadowPersonPresence>[0],
        task.request.player.user_id
      ).personDealt;
    } catch {
      return false;
    }
  }

  /**
   * SHADOW STAGE BACKLOG PERSON SPLIT (2026-12-01, PLO-OWNER lead-12 lane aces2): a staged pick dropped because work
   * was waiting is counted with its person-present subset, shared (option_shadow_skipped_backlog_person_seen) and per
   * option (option_shadow_<option>_stage_skipped_backlog_person_seen). Runs after the answer; telemetry only.
   */
  private noteStagedBacklogSkip(task: OptionShadowStageDeferred): void {
    const person = this.stagedPersonDealt(task);
    this.deps.noteFeature('option_shadow_skipped_backlog_seen');
    if (person) this.deps.noteFeature('option_shadow_skipped_backlog_person_seen');
    for (const key of optionShadowStageOptionSkipKeys(task.option, 'backlog', person))
      this.deps.noteFeature(key);
  }

  /**
   * OPPONENT RECORD LONG WINDOW (2026-12-01, lane INFRA): the durable record's writer. Rows wait in a bounded queue
   * (OWN_RECORD_QUEUE_MAX, oldest dropped and counted) and leave in batches of up to OWN_RECORD_APPEND_MAX when 50 are
   * waiting or a minute has passed, one batch in flight at a time, off the decision path. A failed batch is dropped
   * and counted (a hand lost here only shortens the long layer by that hand).
   */
  private enqueueOwnRecordRows(rows: readonly OwnRecordRow[]): void {
    this.ownRecordQueue.push(...rows);
    while (this.ownRecordQueue.length > OWN_RECORD_QUEUE_MAX) {
      this.ownRecordQueue.shift();
      this.deps.noteFeature('own_record_write_dropped_seen');
    }
    const now = Date.now();
    if (this.ownRecordQueue.length >= 50 || now - this.ownRecordLastFlushMs >= 60_000)
      this.flushOwnRecordRows();
  }

  private flushOwnRecordRows(): void {
    if (this.ownRecordFlushing || this.ownRecordQueue.length === 0) return;
    this.ownRecordFlushing = true;
    this.ownRecordLastFlushMs = Date.now();
    const batch = this.ownRecordQueue.splice(0, OWN_RECORD_APPEND_MAX);
    const append = this.deps.appendOwnRecordRows ?? appendOwnRecordRows;
    void Promise.resolve()
      .then(() => append(batch))
      .then(
        (stored) => {
          if (stored === null) this.deps.noteFeature('own_record_write_failed_seen');
          else this.deps.noteFeature('own_record_write_batch_seen');
        },
        () => this.deps.noteFeature('own_record_write_failed_seen')
      )
      .finally(() => {
        this.ownRecordFlushing = false;
        if (this.ownRecordQueue.length >= OWN_RECORD_APPEND_MAX) this.flushOwnRecordRows();
      })
      .catch(() => this.deps.noteFeature('own_record_write_failed_seen'));
  }

  /**
   * OPPONENT RECORD LONG WINDOW (2026-12-01, lane INFRA): loads the long layer once per worker: every stored hand
   * accepted after (now - window) and up to the boot read's start, read in pages off the decision path, then applied
   * on the worker's lane in slices of OWN_RECORD_BUILD_SLICE hands (a request waits behind at most one slice) and
   * committed in one step. Until then, and on any failure, the records read as before (no layer).
   */
  private async loadOwnRecordLongLayer(w: {
    longDays: number;
    halfLifeDays: number;
  }): Promise<void> {
    this.ownRecordLoad = 'loading';
    try {
      const now = (this.deps.wallClockMs ?? Date.now)();
      const throughMs =
        (this.deps.ownRecordThroughMs ?? exploitHydrationSinceMs)() ?? now - 72 * 3600_000;
      const fromMs = now - w.longDays * 86_400_000;
      const read = this.deps.readOwnRecordPage ?? readOwnRecordPage;
      const rows: OwnRecordRow[] = [];
      let after: { atMs: number; key: string } | null = null;
      for (let page = 0; page < OWN_RECORD_MAX_PAGES; page++) {
        const got = await read(fromMs, throughMs, after);
        if (got === null) {
          this.ownRecordLoad = 'failed';
          this.deps.noteFeature('own_record_long_layer_failed_seen');
          return;
        }
        rows.push(...got);
        if (got.length < OWN_RECORD_PAGE_ROWS) break;
        const last = got[got.length - 1]!;
        after = { atMs: last.at_ms, key: last.hand_key };
      }
      const { omaha, holdem, refused } = ownRecordStoredHandsOf(rows);
      for (let i = 0; i < refused; i++) this.deps.noteFeature('own_record_row_refused_seen');
      const window = { longDays: w.longDays, halfLifeDays: w.halfLifeDays, throughMs, nowMs: now };
      let ob: ReturnType<typeof omahaBetReadLongBuilder> = null;
      let hb: ReturnType<typeof holdemBetReadLongBuilder> | null = null;
      const step = (fn: () => void): void => {
        this.operation = this.operation
          .then(async () => {
            try {
              await this.turnEventLoop();
            } catch {
              /* a failed yield must never stall or reject the only lane */
            }
          })
          .then(() => {
            try {
              fn();
            } catch {
              this.ownRecordLoad = 'failed';
              this.deps.noteFeature('own_record_long_layer_failed_seen');
            }
          });
      };
      const t0 = { ms: 0 };
      step(() => {
        ob = omahaBetReadLongBuilder(window);
        hb = holdemBetReadLongBuilder(window);
      });
      for (let i = 0; i < Math.max(omaha.length, holdem.length); i += OWN_RECORD_BUILD_SLICE)
        step(() => {
          const s0 = performance.now();
          ob?.add(omaha.slice(i, i + OWN_RECORD_BUILD_SLICE));
          hb?.add(holdem.slice(i, i + OWN_RECORD_BUILD_SLICE));
          const ms = performance.now() - s0;
          t0.ms += ms;
          this.deps.noteDecision('own_record_long_layer_slice', ms);
        });
      step(() => {
        if (this.ownRecordLoad !== 'loading') return;
        ob?.commit();
        hb?.commit();
        this.ownRecordLoad = 'loaded';
        this.deps.noteFeature('own_record_long_layer_loaded_seen');
        this.deps.noteDecision('own_record_long_layer_build', t0.ms);
      });
    } catch {
      this.ownRecordLoad = 'failed';
      this.deps.noteFeature('own_record_long_layer_failed_seen');
    }
  }

  /**
   * SHADOW STAGE (2026-11-20): called when a job has ended. The staged pick its decision handed over is dropped at
   * once if any work is waiting; otherwise it is put on the lane behind one event-loop turn, so a request that
   * arrived meanwhile is seen first.
   */
  private scheduleOptionShadowStage(): void {
    const task = this.optionShadowStageDeferred;
    this.optionShadowStageDeferred = null;
    // RARE-SPOT ADMISSION (2026-12-01): an eligible pick is counted once when handed over (after the answer)
    if (task?.eligible) this.noteEligible(task, '');
    if (!task && this.optionShadowStageHeld.length === 0) return;
    if (this.stopped || !this.accepting) {
      if (task) this.noteStagedBacklogSkip(task);
      for (const held of this.optionShadowStageHeld.splice(0))
        this.noteEligibleSkip(held, 'stopped');
      return;
    }
    if (this.pendingRequestIds.size > 0) {
      // PER-OPTION STAGE COUNTERS (2026-11-27): the same skip under the option it concerns. BACKLOG PERSON SPLIT
      // (2026-12-01): the answer is already sent, so the seats are read here and a person-present skip is counted
      // as such (before, every backlog skip was counted Horse-only, so _person_ read 0 by construction).
      // RARE-SPOT ADMISSION (2026-12-01): an eligible pick is held for the next idle moment instead.
      if (task) {
        if (task.eligible) this.holdEligible(task);
        else this.noteStagedBacklogSkip(task);
      }
      return;
    }
    // idle: this job's pick first (it still reads the live view its decision read), then the held picks, oldest
    // first (at most OPTION_SHADOW_STAGE_ELIGIBLE_HELD). Each one starts only if no request is waiting by then (a
    // request that arrives holds the rest again), so a request waits behind at most the one re-decision running.
    const runs: OptionShadowStageDeferred[] = task ? [task] : [];
    runs.push(...this.optionShadowStageHeld.splice(0));
    for (const next of runs)
      this.operation = this.operation
        .then(async () => {
          try {
            await this.turnEventLoop();
          } catch {
            /* a failed yield must never stall or reject the only lane */
          }
        })
        .then(() => {
          try {
            this.runOptionShadowStage(next);
          } catch {
            this.deps.noteFeature('option_shadow_redecide_failed_seen');
          }
        });
  }

  /** RARE-SPOT ADMISSION (2026-12-01): option_shadow_<option>_eligible_<what>_seen (+ _person_seen), after the answer. */
  private noteEligible(task: OptionShadowStageDeferred, what: string, person?: boolean): void {
    const p = person ?? this.stagedPersonDealt(task);
    for (const key of optionShadowStageEligibleKeys(task.option, what, p))
      this.deps.noteFeature(key);
  }

  /** An eligible pick not re-decided: counted as an eligible skip and under the stage's own per-option skip name. */
  private noteEligibleSkip(
    task: OptionShadowStageDeferred,
    reason: string,
    person?: boolean
  ): void {
    const p = person ?? this.stagedPersonDealt(task);
    this.noteEligible(task, `skipped_${reason}`, p);
    for (const key of optionShadowStageOptionSkipKeys(task.option, reason, p))
      this.deps.noteFeature(key);
  }

  /** Holds an eligible pick for the next idle moment; past OPTION_SHADOW_STAGE_ELIGIBLE_HELD the oldest is dropped. */
  private holdEligible(task: OptionShadowStageDeferred): void {
    if (!task.held) {
      task.held = true;
      this.noteEligible(task, 'held');
    }
    this.optionShadowStageHeld.push(task);
    while (this.optionShadowStageHeld.length > OPTION_SHADOW_STAGE_ELIGIBLE_HELD)
      this.noteEligibleSkip(this.optionShadowStageHeld.shift()!, 'held_overflow');
  }

  /** ADMITTED SECOND LOOK: counted once, when the pick was re-decided and its second look answered. */
  private noteAdmittedSecondLook(look: StagedLook): void {
    if (look.counted || !look.admitted || !look.deep) return;
    look.counted = true;
    const from = look.fast.action;
    const to = look.deep.action;
    const a = Number.isFinite(look.fast.amount) ? (look.fast.amount as number) : null;
    const b = Number.isFinite(look.deep.amount) ? (look.deep.amount as number) : null;
    const sized = from === to && (a === null || b === null ? a !== b : Math.abs(a - b) > 0.005);
    const what = from !== to ? `moved_${from}_to_${to}` : sized ? 'moved_size' : 'same';
    const key = `option_shadow_${look.option}_admitted_second_look_${what}`;
    this.deps.noteFeature(`${key}_seen`);
    if (look.person) this.deps.noteFeature(`${key}_person_seen`);
  }

  /**
   * SHADOW STAGE (2026-11-20): the staged re-decision, after its decision was answered. It starts only on an idle
   * worker on which no job has started since that decision (so the Horse memory and registries are what the decision
   * left), then takes the stage's gates in order: acted-time budget, governor scale, latency breaker, Horse-only
   * cap, the shared per-minute budget. Every skip is counted. The receipt rides in the next journaled decision record.
   */
  private runOptionShadowStage(task: OptionShadowStageDeferred): void {
    if (task.eligible) {
      // RARE-SPOT ADMISSION (2026-12-01): an eligible pick that meets waiting work is held again, never run in front
      // of it; one re-decided after other jobs ran reads its decision's frozen read frame (below)
      if (this.stopped || !this.accepting) {
        this.noteEligibleSkip(task, 'stopped');
        return;
      }
      if (this.pendingRequestIds.size > 0) {
        this.holdEligible(task);
        return;
      }
      if (
        !(
          Math.max(0, this.deps.now() - (task.handedAt ?? this.deps.now())) <=
          OPTION_SHADOW_STAGE_ELIGIBLE_HELD_TTL_MS
        )
      ) {
        this.noteEligibleSkip(task, 'held_expired');
        return;
      }
    } else if (
      this.stopped ||
      !this.accepting ||
      this.pendingRequestIds.size > 0 ||
      this.laneJobs !== task.lane
    ) {
      this.noteStagedBacklogSkip(task);
      return;
    }
    const viaFrame = this.laneJobs !== task.lane;
    // PEOPLE FIRST (2026-11-21): after the answer, so reading the seats here costs the decision nothing
    let personDealt = false;
    try {
      personDealt = optionShadowPersonPresence(
        task.gameState as unknown as Parameters<typeof optionShadowPersonPresence>[0],
        task.request.player.user_id
      ).personDealt;
    } catch {
      /* unreadable seats: counted as Horse-only */
    }
    const skipped = (reason: string): void => {
      this.deps.noteFeature(`option_shadow_skipped_${reason}_seen`);
      if (personDealt) this.deps.noteFeature(`option_shadow_skipped_${reason}_person_seen`);
      // PER-OPTION STAGE COUNTERS (2026-11-27): the same skip under the option it concerns
      for (const key of optionShadowStageOptionSkipKeys(task.option, reason, personDealt))
        this.deps.noteFeature(key);
      // RARE-SPOT ADMISSION (2026-12-01): and as an eligible skip
      if (task.eligible) this.noteEligible(task, `skipped_${reason}`, personDealt);
    };
    // HOLD'EM SHADOW (2026-11-24): the decision's stage game, after the answer (it reads what the scope read)
    let game: ReturnType<typeof optionShadowStageGameOf> = null;
    try {
      game = optionShadowStageGameOf(task.player, task.gameState);
    } catch {
      game = null;
    }
    if (!(task.actedMs <= OPTION_SHADOW_STAGE_ACTED_BUDGET_MS)) {
      skipped('budget');
      return;
    }
    let scaleMoved = true;
    try {
      scaleMoved = this.deps.governorScale() !== task.governorScale;
    } catch {
      /* an unreadable scale is a moved scale: skip */
    }
    let admitted: 'within' | 'person_over' | null = null;
    if (scaleMoved) skipped('scale');
    else if (this.optionShadowStageGuard.disabled(task.option)) skipped('stage_disabled');
    else if (task.eligible) {
      // RARE-SPOT ADMISSION (2026-12-01): ahead of the Horse-only cap and the shared budget (it spends neither),
      // under its own hard ceiling per worker per clock minute
      if (this.optionShadowStageGuard.admitEligible(this.deps.now())) admitted = 'within';
      else skipped('eligible_ceiling');
    } else if (!personDealt && !this.optionShadowStageGuard.admitHorseOnly(this.deps.now())) {
      this.deps.noteFeature('option_shadow_skipped_stage_horse_only_seen');
      for (const key of optionShadowStageOptionSkipKeys(task.option, 'horse_only', false))
        this.deps.noteFeature(key);
    } else if ((admitted = this.optionShadowBudget.admit(this.deps.now(), personDealt)) === null)
      skipped('rate');
    if (admitted !== null) {
      if (admitted === 'person_over') this.deps.noteFeature('option_shadow_rate_person_over_seen');
      // Re-enter the exact observer read view and HUD packet used by the acted decision so
      // deferred staged re-decisions never drift against ambient HorseMind state.
      installDecisionHud(task.request.opponentHud);
      installDecisionRecord(task.request.opponentRecord);
      installOmahaTurn4bHudProviders();
      try {
        // RARE-SPOT ADMISSION (2026-12-01): a held eligible pick re-decided after other jobs ran reads its decision's
        // own frozen read frame (the second look's original reads, as executeDeep does), never the live memory
        let frameView: ReturnType<typeof decodeHorseDecisionReads> | null = null;
        if (viaFrame) {
          try {
            frameView =
              task.frame && task.planContext !== undefined
                ? decodeHorseDecisionReads(
                    task.frame,
                    task.request.gameState.players,
                    horsePlanHandKey(task.request.gameState.actionHistory, task.planContext),
                    task.planContext
                  )
                : null;
          } catch {
            frameView = null;
          }
          if (!frameView) {
            this.noteEligibleSkip(task, 'held_reads_unavailable', personDealt);
            return;
          }
        }
        const readView = frameView;
        const within = <T>(fn: () => T): T =>
          readView
            ? HorseMind.runInSandbox(readView, fn)
            : this.observerReads.runReadOnly(task.request, fn);
        const timed = within(() =>
          this.optionShadowReceipt(
            task.request,
            task.player,
            task.gameState,
            task.base,
            task.option,
            task.state,
            task.actual as HorseDecision,
            task.rngBefore,
            task.governorScale,
            task.table,
            (receipt) => {
              // HOLD'EM SHADOW (2026-11-24): in a hold'em game a changed receipt also counts what it would change
              if (optionShadowStageIsHoldem(game))
                for (const key of optionShadowStageDirectionKeys(receipt))
                  this.deps.noteFeature(key);
              // PLO DIRECTION (2026-11-27): a changed PLO receipt counts its direction and its street x size cell; a
              // Lightning decision counts every one of its receipt's counters again under fmt_l_ (table = all minus
              // fmt_l_), so a read shows Lightning re-decisions apart
              else if (game === 4 || game === 5 || game === 'plo5_bomb_pot') {
                const ploKeys = optionShadowStagePloDirectionKeys(
                  receipt,
                  task.player,
                  task.gameState
                );
                for (const key of ploKeys) this.deps.noteFeature(key);
                if (optionShadowStageIsLightning(task.gameState))
                  for (const key of [...optionShadowCounterKeys(receipt), ...ploKeys])
                    this.deps.noteFeature(`fmt_l_${key}`);
              }
              // RARE-SPOT ADMISSION (2026-12-01): an eligible pick's verdict, under its own name
              if (task.eligible && receipt.changed) this.noteEligible(task, 'changed', personDealt);
              this.deps.onStagedOptionShadowReceipt?.(task.request, receipt);
              if (!(this.deps.journalEnabled?.() ?? true)) return;
              if (this.stagedOptionShadowReceipts.length >= STAGED_RECEIPTS_HELD) {
                this.stagedOptionShadowReceipts.shift();
                this.deps.noteFeature('option_shadow_stage_receipt_dropped_seen');
              }
              this.stagedOptionShadowReceipts.push({
                decisionKey: task.request.decisionKey,
                requestId: task.request.requestId,
                decisionTimeMs: task.request.decisionTimeMs,
                receipt,
              });
            }
          )
        );
        if (timed !== null) {
          if (task.eligible) {
            this.noteEligible(task, 'redecided', personDealt);
            if (viaFrame) this.noteEligible(task, 'redecided_from_frame', personDealt);
          }
          // ADMITTED SECOND LOOK (2026-12-01): this pick was re-decided; its second look may already have answered
          if (task.look) {
            task.look.admitted = true;
            task.look.person = personDealt;
            this.noteAdmittedSecondLook(task.look);
          }
          this.deps.noteDecision('option_shadow_stage_redecide', timed.wallMs);
          // HOLD'EM SHADOW (2026-11-24): the same wall time per stage game
          if (game !== null)
            this.deps.noteDecision(
              `option_shadow_stage_redecide_game_${optionShadowStageGameCode(game)}`,
              timed.wallMs
            );
          // SHADOW STAGE BREAKER (2026-11-23): the thread CPU it used, and a re-decision whose wall time alone would
          // have been slow but whose charged time is not (a pause it did not cause), are counted apart
          if (Number.isFinite(timed.threadCpuMs) && timed.threadCpuMs >= 0)
            this.deps.noteDecision('option_shadow_stage_redecide_cpu', timed.threadCpuMs);
          if (optionShadowStageWallOnlySlow(timed.wallMs, timed.threadCpuMs))
            this.deps.noteFeature('option_shadow_stage_wall_only_slow_seen');
          // A SLOW RE-DECISION IS A GC PAUSE (2026-12-02): the major collection time inside it, a re-decision with one,
          // and a re-decision slow only by it, counted apart (the watch flags an option whose rate of major collections
          // is above the acted decide's own, decide_major_gc_seen / decide_gc_profiled_seen: not excused then)
          if (Number.isFinite(timed.majorGcMs) && timed.majorGcMs >= 0) {
            this.deps.noteDecision('option_shadow_stage_redecide_major_gc', timed.majorGcMs);
            this.deps.noteFeature(`option_shadow_${task.option}_stage_gc_profiled_seen`);
            if (timed.majorGcMs > 0)
              this.deps.noteFeature(`option_shadow_${task.option}_stage_major_gc_seen`);
          }
          if (optionShadowStageGcOnlySlow(timed.wallMs, timed.threadCpuMs, timed.majorGcMs)) {
            this.deps.noteFeature('option_shadow_stage_gc_only_slow_seen');
            this.deps.noteFeature(`option_shadow_${task.option}_stage_gc_only_slow_seen`);
          }
          // PER-OPTION STAGE COUNTERS (2026-11-27): its time, a slow charge and a trip under the option itself
          this.deps.noteDecision(`option_shadow_stage_redecide_opt_${task.option}`, timed.wallMs);
          if (
            !(
              optionShadowStageChargedMs(timed.wallMs, timed.threadCpuMs, timed.majorGcMs) <=
              OPTION_SHADOW_STAGE_SLOW_MS
            )
          )
            this.deps.noteFeature(`option_shadow_${task.option}_stage_slow_seen`);
          if (
            this.optionShadowStageGuard.note(
              task.option,
              timed.wallMs,
              timed.threadCpuMs,
              timed.majorGcMs
            )
          ) {
            this.deps.noteFeature('option_shadow_stage_self_disabled_seen');
            this.deps.noteFeature(`option_shadow_${task.option}_stage_self_disabled_seen`);
          }
        }
      } finally {
        clearDecisionRecord();
        clearDecisionHud();
      }
    }
  }

  /**
   * STYLE READ SHADOW (2026-11-13). ONE re-decision (M2) for the picked engaged option, from the same RNG position
   * and frozen state with only that option on, at the committed governor scale (L3), its Horse-memory effects
   * captured and discarded, observation and telemetry off. The committed decision is already sent and is never
   * touched; the RNG is restored after. A changed action fires one AGGREGATE style_shadow.* counter (H1).
   */
  private styleShadowRedecide(
    request: FastHorseDecisionRequest,
    player: FastHorseDecisionRequest['player'],
    gameState: FastHorseDecisionRequest['gameState'],
    base: NonNullable<Parameters<HorseDecisionWorkerDependencies['decide']>[4]>,
    engaged: StyleShadowEngagement,
    committed: HorseDecision,
    rngBefore: number,
    committedScale: number,
    canary: boolean
  ): void {
    const saved = this.deps.saveRng();
    const t0 = performance.now();
    try {
      const baseShadow = (base as { styleShadow?: readonly string[] }).styleShadow ?? [];
      let would: HorseDecision;
      try {
        this.deps.restoreRng(rngBefore);
        const opts = {
          ...base,
          [engaged.option]: true,
          styleShadow: baseShadow.filter((o) => o !== engaged.option),
          telemetry: false,
          observeMind: false,
        } as typeof base;
        const run = this.atGovernorScale(() =>
          withBrainTelemetrySuspended(() =>
            withOncePerDecisionReceiptsSuppressed(
              () =>
                this.deps.captureDecisionEffects(() =>
                  this.deps.decide(player, gameState, request.style, request.mods, opts)
                ).value
            )
          )
        );
        clearStyleOptionsApplied();
        if (run.scale !== committedScale) {
          this.deps.noteFeature('style_shadow_scale_mismatch_seen');
          return;
        }
        would = run.value;
      } catch {
        this.deps.noteFeature('style_shadow_redecide_failed_seen');
        return;
      }
      if (would.action === committed.action && (would.amount ?? 0) === (committed.amount ?? 0)) {
        this.deps.noteFeature('style_shadow_unchanged_seen');
        return;
      }
      try {
        const receipt = styleShadowAggregateKey({
          option: engaged.option,
          format:
            gameState.gameMode === 'tournament' || gameState.tournament ? 'tournament' : 'cash',
          variant: gameState.gameVariant || 'nlh',
          street: gameState.stage,
          actualAction: committed.action,
          wouldBeAction: would.action,
          arm: canary ? 'canary' : 'shadow',
        });
        this.deps.noteFeature(receipt);
      } catch {
        this.deps.noteFeature('style_shadow_unencodable_seen');
      }
    } finally {
      this.deps.restoreRng(saved);
      const ms = performance.now() - t0;
      this.deps.noteDecision('style_shadow_redecide', ms);
      if (ms > STYLE_SHADOW_REDECIDE_BUDGET_MS)
        this.deps.noteFeature('style_shadow_redecide_over_budget_seen');
    }
  }

  private noteStagedSecondLookMove(
    staged: { option: string; fast: { action: string; amount?: number } },
    request: DeepHorseDecisionRequest,
    decision: { action: string; amount?: number | null }
  ): void {
    const from = staged.fast.action;
    const to = decision.action;
    const a = Number.isFinite(staged.fast.amount) ? (staged.fast.amount as number) : null;
    const b = Number.isFinite(decision.amount) ? (decision.amount as number) : null;
    const sized = from === to && (a === null || b === null ? a !== b : Math.abs(a - b) > 0.005);
    if (from === to && !sized) return;
    let person = false;
    try {
      person = optionShadowPersonPresence(
        request.gameState as unknown as Parameters<typeof optionShadowPersonPresence>[0],
        request.player.user_id
      ).personDealt;
    } catch {
      /* unreadable seats: Horse-only */
    }
    const key = `option_shadow_${staged.option}_second_look_moved_${from === to ? 'size' : `${from}_to_${to}`}`;
    this.deps.noteFeature(`${key}_seen`);
    if (person) this.deps.noteFeature(`${key}_person_seen`);
  }

  private executeDeep(request: DeepHorseDecisionRequest): HorseLifecycleOutcome {
    installDecisionHud((request as { opponentHud?: unknown }).opponentHud);
    installDecisionRecord((request as { opponentRecord?: unknown }).opponentRecord);
    installOmahaTurn4bHudProviders();
    try {
      let rangeCapture: HorseRangeConsumptionCapture | undefined;
      let planReadCapture: HorsePlanReadCapture | undefined;
      let deepDiveCapture: HorseDeepDiveCapture | undefined;
      try {
        if (this.deps.journalDecision && (this.deps.journalEnabled?.() ?? true)) {
          rangeCapture = new HorseRangeConsumptionCapture(request);
          planReadCapture = new HorsePlanReadCapture(request);
          deepDiveCapture = new HorseDeepDiveCapture(request);
        }
      } catch {
        /* diagnostic capture cannot change admission or selection */
      }
      const planContext = horsePlanContextFromDecision(request);
      if (!Number.isFinite(request.deepEquity) || request.deepEquity <= 1) {
        throw new Error('deepEquity must be finite and greater than one');
      }

      const startedAt = this.deps.now();
      const readKey = this.readViewKey(request, request.rngBefore);
      const retained = this.secondLookReads.get(readKey);
      this.secondLookReads.delete(readKey);
      if (
        !retained?.frame ||
        startedAt - retained.at > HorseDecisionWorkerRuntime.SECOND_LOOK_READ_TTL_MS
      ) {
        this.deps.noteFeature('phase15_second_look_reads_unavailable');
        this.send({
          type: 'ERROR',
          requestId: request.requestId,
          generation: request.generation,
          fence: request.fence,
          message: 'second look original opponent reads unavailable',
          recoverable: true,
        });
        return 'refused';
      }
      let readView;
      try {
        readView = decodeHorseDecisionReads(
          retained.frame,
          request.gameState.players,
          horsePlanHandKey(request.gameState.actionHistory, planContext),
          planContext
        );
      } catch {
        this.deps.noteFeature('phase15_second_look_reads_unavailable');
        this.send({
          type: 'ERROR',
          requestId: request.requestId,
          generation: request.generation,
          fence: request.fence,
          message: 'Horse decision read frame is invalid',
          recoverable: true,
        });
        return 'refused';
      }
      // Deep work admits authority afresh when it runs: a withdrawal while it
      // waited behind think time turns it back to shadow.
      const phase8 = this.phase8Admission(request);
      const phase8Guard = this.phase8GuardAdmission(request);
      const phase10 = this.phase10Admission(request);
      const features = this.featureAdmission(request);
      const phase11 = this.phase11Admission(request);
      const phase12 = this.phase12Admission(request);
      const phase13 = this.phase13Admission(request);
      const phase14 = this.phase14Admission(request, () => ({
        snapshot: retained.snapshot,
        readFrame: retained.frame,
      }));
      // Evidence only: a DEEP second look that reached the admitted kernel. Kept
      // apart from the FAST count, which may have counted the same turn.
      if (phase14.evaluator) this.deps.noteFeature('phase14_kernel_eligible_deep_seen');
      // M3: the second look journals the switch state it ran with. It REFRESHES rather than reading the last
      // state (review 06968005 M1): a second look can run up to 60 s after the fast look that last refreshed, so
      // without this an option could act up to 180 s after deliveries stopped instead of the stated 120 s.
      const deepStyleStates = this.styleSwitch.refresh(performance.now());
      // the second look refreshes and journals the switched non-style options too (same 120 s bound)
      const deepOptionStatesRead = this.optionSwitch.refresh(performance.now());
      // THE TRIAL (2026-12-03): the second look of an ON-arm hand screens the ON change before applying it,
      // exactly as the fast look does; an undeclared or stackoff change trips the trial and falls back to OFF.
      const deepTrial = this.trialDecisionOf(request, deepOptionStatesRead);
      let deepTrialApplied = false;
      if (deepTrial?.arm === 'on') {
        const deepOptsWith = (
          deepTrialOptionOpts: ReturnType<typeof optionSwitchDecisionOpts>
        ): NonNullable<Parameters<HorseDecisionWorkerDependencies['decide']>[4]> => ({
          ...request.opts,
          ...features.flags,
          multiwayRiverBluffCheckRaise: features.flags.multiwayRiverBluffCheckRaise,
          ...styleSwitchBrainOpts(
            styleSwitchDecisionOpts(deepStyleStates, request.player.user_id, false)
          ),
          ...deepTrialOptionOpts,
          v53PloTourneyIcm: this.tournamentFlagOn(request),
          phase8Postflop: phase8Guard.selected ? phase8Guard.mode : phase8.mode,
          phase8PolicyFamily: phase8Guard.selected ? 'catastrophe_guard_v1' : 'continuation_v2',
          phase10Plo4: phase10.mode,
          phase11Omaha: phase11.mode,
          phase12Remaining: phase12.mode,
          phase13Joint: phase13.mode,
          phase14Corrective: phase14.evaluator ?? undefined,
          decisionTimeMs: request.decisionTimeMs,
          telemetry: false,
          deepEquity: request.deepEquity,
          observeMind: false,
          mindPlanContext: planContext,
        });
        const before = this.deepTrialVerdict(
          request,
          readView,
          deepOptsWith(optionSwitchDecisionOpts(Object.freeze({ ...deepOptionStatesRead }))),
          deepTrial
        );
        const after =
          before === undefined
            ? undefined
            : this.deepTrialVerdict(
                request,
                readView,
                deepOptsWith(
                  optionSwitchDecisionOpts(
                    optionTrialOnStates(deepOptionStatesRead, deepTrial.trial.option)
                  )
                ),
                deepTrial
              );
        if (before && after) {
          const trialToCall =
            typeof request.gameState.toCall === 'number' &&
            Number.isFinite(request.gameState.toCall)
              ? Math.max(0, request.gameState.toCall)
              : Math.max(
                  0,
                  Number(request.gameState.currentBet ?? 0) - Number(request.player.bet ?? 0)
                );
          const why = optionTrialScreen(
            deepTrial.trial,
            before,
            after,
            Number(request.player.stack),
            optionTrialSideOf(request.player, request.gameState),
            trialToCall
          );
          if (why) this.deps.optionTrial?.trip(deepTrial.trial, why);
          else deepTrialApplied = true;
        }
      }
      const deepOptionStates = deepTrialApplied
        ? optionTrialOnStates(deepOptionStatesRead, deepTrial!.trial.option)
        : deepOptionStatesRead;
      const replayState = horseDecisionReplayState(
        {
          phase8Postflop: phase8Guard.selected ? phase8Guard.mode : phase8.mode,
          ...(phase8Guard.selected ? { phase8CatastropheGuard: phase8Guard.mode } : {}),
          phase10Plo4: phase10.mode,
          phase11Omaha: phase11.mode,
          phase12Remaining: phase12.mode,
          phase13Joint: phase13.mode,
        },
        liveHorsePhase8Safety.disabledReason,
        currentHorseDecisionRuntime(),
        horseCorrectiveReplayState(request.gameState, request.opts?.phase14, phase14.evaluator),
        deepStyleStates,
        deepOptionStates
      );
      // The latest worker stream is canonical. The second look borrows the fast
      // decision's starting point, then restores the canonical stream even if
      // a future HorseLogic version throws outside its own safety net.
      const canonicalRng = this.deps.saveRng();
      this.deps.restoreRng(request.rngBefore);
      let decision;
      let rngAfter: number | null = null;
      let governorScale!: number;
      const secondLook: {
        fired: ReadonlySet<string> | null;
        ruleReceipts: readonly DecisionRuleReceipt[] | null;
        tournamentNote: DecisionTournamentNote | undefined;
      } = { fired: null, ruleReceipts: null, tournamentNote: undefined };
      try {
        const player = deepFreeze(request.player);
        const gameState = deepFreeze(request.gameState);
        // R1 (2026-11-15, audit C 7): the read-time style receipts are not telemetry-gated; the FAST look already
        // counted them, so here they are suppressed.
        // SECOND-LOOK RECEIPTS (2026-11-16): the second look decides with telemetry on INSIDE a capture, so no
        // receipt is counted under its own name here (the FAST look is that count); the keys it fired are
        // collected and counted once each under second_look_<key>_seen after the decision is made.
        const run = this.atGovernorScale(() =>
          withOncePerDecisionReceiptsSuppressed(() => {
            const captured = withSecondLookFireCapture(() =>
              HorseMind.runInSandbox(
                readView,
                () =>
                  this.deps.captureDecisionEffects(() =>
                    this.deps.decide(
                      player,
                      gameState,
                      request.style,
                      request.mods,
                      {
                        ...request.opts,
                        ...features.flags,
                        multiwayRiverBluffCheckRaise: features.flags.multiwayRiverBluffCheckRaise,
                        // STYLE READ LIVE SWITCH: the second look runs the options ON; shadow is evaluated on the fast look
                        ...styleSwitchBrainOpts(
                          styleSwitchDecisionOpts(deepStyleStates, request.player.user_id, false)
                        ),
                        ...optionSwitchDecisionOpts(deepOptionStates),
                        v53PloTourneyIcm: this.tournamentFlagOn(request),
                        phase8Postflop: phase8Guard.selected ? phase8Guard.mode : phase8.mode,
                        phase8PolicyFamily: phase8Guard.selected
                          ? 'catastrophe_guard_v1'
                          : 'continuation_v2',
                        phase10Plo4: phase10.mode,
                        phase11Omaha: phase11.mode,
                        phase12Remaining: phase12.mode,
                        phase13Joint: phase13.mode,
                        phase14Corrective: phase14.evaluator ?? undefined,
                        decisionTimeMs: request.decisionTimeMs,
                        telemetry: true,
                        deepEquity: request.deepEquity,
                        observeMind: false,
                        mindPlanContext: planContext,
                      },
                      rangeCapture,
                      planReadCapture,
                      deepDiveCapture
                    )
                  ).value
              )
            );
            secondLook.fired = captured.fired;
            secondLook.ruleReceipts = captured.ruleReceipts;
            secondLook.tournamentNote = captured.tournamentNote;
            return captured.value;
          })
        );
        decision = run.value;
        governorScale = run.scale;
        rngAfter = this.deps.saveRng();
      } finally {
        this.deps.restoreRng(canonicalRng);
      }
      this.bindPhase8Authority(decision, phase8.receipt);
      this.bindPhase8GuardAuthority(decision, phase8Guard.receipt);
      this.bindPhase10Authority(decision, phase10.receipt);
      if (features.receipt) decision.featureAuthority = features.receipt;
      this.bindPhase11Authority(decision, phase11.receipt);
      this.bindPhase12Authority(decision, phase12.receipt);
      this.bindPhase13Authority(decision, phase13.receipt);
      this.bindPhase14Authority(decision, phase14.receipt);
      const computeMs = Math.max(0, this.deps.now() - startedAt);
      this.deps.noteDecision(`deep:${request.gameState.gameVariant || 'nlh'}`, computeMs);
      this.deps.noteFeature('v44_second_look');
      // Measurement only, after the decision is made; a failure here must not lose the second look.
      try {
        if (secondLook.fired) noteSecondLookFires(secondLook.fired);
      } catch {
        this.deps.noteFeature('second_look_receipt_fold_failed_seen');
      }
      if (decision.tournamentUtility?.evidence) {
        decision = {
          ...decision,
          tournamentUtility: {
            ...decision.tournamentUtility,
            readFrameSha256: retained.frame.sha256,
          },
        };
      }
      if (decision.plo4Policy?.inputs) {
        decision = {
          ...decision,
          plo4Policy: { ...decision.plo4Policy, readFrameSha256: retained.frame.sha256 },
        };
      }
      try {
        // THE TOURNAMENT DECISION RECORD, second look (lead-15 HARDEN15): the second look's own sources, receipted
        // rules, payout state, bubble factor and ladder pointer, built exactly as the FAST record is. A cash second
        // look's record is byte for byte what it was. Measurement only: the second look is not live.
        const deepTournamentDecision = horseTournamentDecisionRecord(
          request.gameState,
          request.player,
          secondLook.tournamentNote,
          secondLook.ruleReceipts ?? undefined
        );
        if (this.deps.journalEnabled?.() ?? true)
          this.deps.journalDecision?.(request, {
            snapshot: request,
            readFrame: retained.frame,
            rangeConsumption: rangeCapture?.finish(retained.frame.sha256),
            planReads: planReadCapture?.finish(retained.frame.sha256),
            deepDive: deepDiveCapture?.finish(decision, retained.frame.sha256),
            observerReads: retained.observerReads ?? null,
            planContext,
            decision,
            // A second look borrows the uniquely retained FAST observation and
            // stream. It never issues the sandbox's captured reference plans.
            effects: [],
            planBinding: null,
            originalFastBinding: {
              inputDigest: evidenceDigest(retained.snapshot),
              readFrameDigest: evidenceDigest(retained.frame),
            },
            replayState,
            rngBefore: request.rngBefore,
            rngAfter,
            computeMs,
            governorScale,
            readiness: this.deps.workerReadiness(),
            runtimePins: 'incomplete',
            lifecycleVersion: 1,
            ...(secondLook.ruleReceipts && secondLook.ruleReceipts.length > 0
              ? {
                  ruleReceipts: secondLook.ruleReceipts.map((r) => ({
                    receipt: r.receipt,
                    before: r.before === null ? null : { ...r.before },
                    after: { ...r.after },
                  })),
                }
              : {}),
            ...(deepTournamentDecision ? { tournamentDecision: deepTournamentDecision } : {}),
          });
      } catch {
        this.deps.noteFeature('phase15_journal_capture_unavailable');
      }
      // PER-HAND OPTION RECEIPTS (2026-11-25): the second look's own, for a table that executes its action.
      const deepOptionReceipts = handOptionReceiptsOf(secondLook.ruleReceipts);
      this.send({
        type: 'DEEP_RESULT',
        requestId: request.requestId,
        planContext,
        generation: request.generation,
        fence: request.fence,
        decision,
        computeMs,
        governorScale,
        phase8Authority: this.phase8Authority.receipt(),
        phase8GuardAuthority: this.phase8GuardAuthority.receipt(),
        phase10Authority: this.phase10Authority.receipt(),
        featureAuthority: this.featureAuthority.receipt(),
        phase11Authority: this.phase11AuthorityReceipts(),
        phase12Authority: this.phase12AuthorityReceipts(),
        phase13Authority: this.phase13AuthorityReceipts(),
        phase14Authority: this.phase14AuthorityReceipts(request),
        ...(deepOptionReceipts ? { optionReceipts: deepOptionReceipts } : {}),
      });
      // SHADOW STAGE SECOND-LOOK MOVE (2026-12-01, PLO-OWNER lead-12 lane aces2): the staged re-decision compares
      // against the FAST answer; when this second look answered differently, the table may act on this answer instead,
      // so the stage's same/changed verdict was taken against an answer that may not be the one acted. Counted after
      // the answer is sent, telemetry only: option_shadow_<option>_second_look_moved_<from>_to_<to>_seen (+ _person_).
      try {
        const staged = retained.staged;
        if (staged) {
          this.noteStagedSecondLookMove(staged, request, decision);
          // ADMITTED SECOND LOOK (2026-12-01): the second look's answer, counted once its pick is re-decided
          staged.deep = { action: decision.action, amount: decision.amount };
          this.noteAdmittedSecondLook(staged);
        }
      } catch {
        this.deps.noteFeature('option_shadow_second_look_compare_failed_seen');
      }
      return decision.policyFallback === 'brain_exception' ? 'exception' : 'success';
    } finally {
      clearDecisionRecord();
      clearDecisionHud();
    }
  }

  private executeObservation(received: ObserveCompletedHandRequest): void {
    // P14.2: an accepted roster crosses the worker boundary only when it is the
    // exact private transport for THIS hand. Anything else is dropped (the
    // explicit unknown) and counted; the hand is still observed and journaled.
    let request = received;
    if (Object.hasOwn(received, 'acceptedActorRoster')) {
      if (!acceptedRosterBindsToHand(received)) {
        const rest: ObserveCompletedHandRequest = { ...received };
        delete rest.acceptedActorRoster;
        request = rest;
        this.deps.noteFeature('phase14_accepted_roster_refused');
      }
    }
    if (request.terminalOnlySourceRelease !== undefined) {
      if (request.terminalOnlySourceRelease !== this.deps.sourceRelease?.())
        throw new Error('accepted_terminal_source_mismatch');
      this.deps.journalAcceptedHand?.(request);
      this.send({
        type: 'ACK',
        requestId: request.requestId,
        generation: request.generation,
        fence: request.fence,
        operation: 'OBSERVE_COMPLETED_HAND',
      });
      return;
    }
    // OPPONENT RECORD LONG WINDOW (2026-12-01): with a long window configured, the learners hand this hand's
    // increments to the durable record's writer (only a hand this worker owns, with a person dealt in, is written)
    const capture: OwnRecordRow[] | null = this.ownRecordWindow ? [] : null;
    ownRecordCapture = capture;
    let learned: number;
    let owned: boolean;
    // the bet-record learners run in whichever of the two learning paths meets the hand first (the private observers'
    // completion, or the long-term memory below); each learns a hand once, so the capture spans both
    try {
      learned = this.observerReads.complete(request, (hand) =>
        this.deps.observeCompletedHand(hand)
      );
      this.deps.noteFeature(
        learned ? 'horse_observer_completion_learned' : 'horse_observer_completion_unavailable'
      );
      owned = !this.deps.ownsCompletedHand || this.deps.ownsCompletedHand(request);
      if (this.deps.learnPersistedMemory) {
        try {
          // After the private observers, outside every sandbox: the long-term
          // memory HorseMindPersistence flushes (learnPersistedMemory).
          this.deps.learnPersistedMemory(request, owned);
        } catch {
          this.deps.noteFeature('horse_observer_persisted_memory_unavailable');
        }
      }
    } finally {
      ownRecordCapture = null;
    }
    if (capture && capture.length > 0 && owned && request.styleHasHuman === true)
      this.enqueueOwnRecordRows(capture);
    if (!owned) {
      this.send({
        type: 'ACK',
        requestId: request.requestId,
        generation: request.generation,
        fence: request.fence,
        operation: 'OBSERVE_COMPLETED_HAND',
      });
      return;
    }
    try {
      this.deps.journalAcceptedHand?.(request);
    } catch {
      this.deps.noteFeature('phase15_journal_capture_unavailable');
    }
    this.send({
      type: 'ACK',
      requestId: request.requestId,
      generation: request.generation,
      fence: request.fence,
      operation: 'OBSERVE_COMPLETED_HAND',
    });
  }

  private executeEffectCommit(request: CommitDecisionEffectsRequest): void {
    const key = JSON.stringify([request.generation, request.fence]);
    const issued = this.issuedPlanBatches.get(key);
    const refusal: HorsePlanRefusal | null = !issued
      ? 'issue_absent'
      : horsePlanBatchBindingKey(request.planBinding) !== issued.bindingKey
        ? 'binding_mismatch'
        : horseDecisionEffectsKey(request.effects) !== issued.effectsKey
          ? 'effects_mismatch'
          : issued.state === 'ambiguous'
            ? 'issue_ambiguous'
            : issued.state === 'failed'
              ? 'issue_failed'
              : issued.state === 'retired'
                ? 'issue_retired'
                : issued.state === 'no_effects'
                  ? 'no_effects'
                  : null;
    if (refusal || !issued) {
      this.refusePlan(request, refusal ?? 'issue_absent');
      return;
    }
    if (
      issued.state !== 'applied' &&
      issued.policy.candidates.some((a) => a.owner === 'features' && !this.planPolicyUsable(a))
    ) {
      issued.state = 'retired';
      this.refusePlan(request, 'issue_retired');
      return;
    }
    const alreadyApplied = issued.state === 'applied';
    if (issued.state !== 'applied') {
      try {
        // Apply the detached issued records, not the later caller's object.
        this.observerReads.runIssued(issued.request, () =>
          this.deps.applyDecisionEffects(issued.effects)
        );
        issued.state = 'applied';
        issued.at = this.deps.now();
      } catch (error) {
        // An unexpected throw can leave partial volatile writes. Never ACK or
        // retry this batch as applied; existing worker failure handling remains.
        issued.state = 'failed';
        issued.at = this.deps.now();
        this.deps.noteFeature('phase15_plan_apply_failed');
        this.recordPlanReceipt(issued, request.acceptance, 'failed');
        throw error;
      }
      // First terminal transition only: a duplicate COMMIT writes no receipt.
      this.recordPlanReceipt(issued, request.acceptance, 'applied');
    }
    this.send({
      type: 'ACK',
      requestId: request.requestId,
      generation: request.generation,
      fence: request.fence,
      operation: 'COMMIT_DECISION_EFFECTS',
      planDisposition: alreadyApplied ? 'already_applied_volatile' : 'applied_volatile',
    });
    this.deps.noteFeature(
      alreadyApplied ? 'phase15_plan_already_applied_volatile' : 'phase15_plan_applied_volatile'
    );
  }

  /** Durable accepted intent with the outcome of this synchronous step. It is
   * durable only when the private journal writer's fsynced ACK names it; the
   * enqueue here is neither intent nor application. Never throws into play. */
  private recordPlanReceipt(
    issued: {
      binding: HorsePlanBatchBinding;
      effects: HorseMindDecisionEffect[];
      finalAction: Readonly<{ action: string; amount: number | null }>;
      policy: HorsePlanPolicyGeneration;
      request: FastHorseDecisionRequest | null;
    },
    acceptance: HorsePlanAcceptance,
    disposition: HorsePlanReceiptDisposition
  ): void {
    try {
      const receipt = createHorsePlanEffectReceipt({
        binding: issued.binding,
        effects: issued.effects,
        issuedAction: issued.finalAction,
        acceptance,
        policy: issued.policy,
        sourceRelease: this.planSourceRelease(),
        workerEpoch: this.planEpoch,
        disposition,
      });
      this.deps.noteFeature(`phase15_plan_receipt_${disposition}`);
      if (
        !issued.request ||
        !(this.deps.journalEnabled?.() ?? true) ||
        !this.deps.journalPlanReceipt
      )
        this.deps.noteFeature('phase15_plan_receipt_unavailable');
      else this.deps.journalPlanReceipt(issued.request, receipt);
    } catch {
      this.deps.noteFeature('phase15_plan_receipt_unavailable');
    }
  }

  private planSourceReleaseValue: string | null | undefined;
  private planSourceRelease(): string | null {
    if (this.planSourceReleaseValue === undefined) {
      let value: string | null = null;
      try {
        value = this.deps.sourceRelease?.() ?? null;
      } catch {
        value = null;
      }
      this.planSourceReleaseValue =
        typeof value === 'string' && /^[0-9a-f]{40}$/.test(value) ? value : null;
    }
    return this.planSourceReleaseValue;
  }

  /**
   * Phase 15.1 fresh-process recovery: deterministic keyed replacement from
   * durable accepted receipts into the hand currently live at each table.
   * Refused receipts (failed, conflicting, other hand / table / street /
   * lease, older live turn, withdrawn policy) are never materialized. A
   * replaced batch is seeded as applied so a late duplicate COMMIT answers
   * already_applied_volatile and a conflicting one is refused. No receipt is
   * written: the recovered receipt is already the durable record.
   */
  recoverPlanReceipts(
    receipts: readonly unknown[],
    live: (tableId: string) => HorsePlanLiveHand | null
  ): HorsePlanRecovery {
    const recovery = reconstructHorsePlanEffects(receipts, {
      live,
      policyUsable: (authority) => this.planPolicyUsable(authority),
      observerContextRequired: true,
    });
    for (const outcome of recovery.outcomes)
      this.deps.noteFeature(`phase15_plan_recovery_${outcome}`);
    for (const receipt of recovery.replaced) this.seedRecoveredPlan(receipt);
    return recovery;
  }

  private seedRecoveredPlan(receipt: HorsePlanEffectReceipt): void {
    const key = horsePlanBatchIdentity(receipt.binding);
    const existing = this.issuedPlanBatches.get(key);
    if (existing) {
      // This epoch already owns the batch: only its exact applied twin is idempotent.
      if (existing.issuedBatchDigest !== receipt.issuedBatchDigest || existing.state !== 'applied')
        this.deps.noteFeature('phase15_plan_recovery_owned_conflict');
      return;
    }
    const effects = deepFreeze(structuredClone(receipt.effects)) as HorseMindDecisionEffect[];
    this.observerReads.runContext(receipt.binding.observerReadContext!, () =>
      this.deps.applyDecisionEffects(effects)
    );
    if (this.issuedPlanBatches.size >= HorseDecisionWorkerRuntime.MAX_ISSUED_PLAN_BATCHES) {
      const terminal = [...this.issuedPlanBatches].find(([, entry]) => entry.state !== 'issued');
      if (!terminal) return;
      this.issuedPlanBatches.delete(terminal[0]);
      this.deps.noteFeature('phase15_plan_terminal_evicted');
    }
    this.issuedPlanBatches.set(key, {
      at: this.deps.now(),
      binding: deepFreeze(structuredClone(receipt.binding)) as HorsePlanBatchBinding,
      bindingKey: horsePlanBatchBindingKey(receipt.binding)!,
      effects,
      effectsKey: horseDecisionEffectsKey(effects)!,
      state: 'applied',
      issuedBatchDigest: receipt.issuedBatchDigest,
      finalAction: receipt.issuedAction,
      policy: receipt.policy,
      request: null,
    });
  }

  /** A recorded candidate stays usable only under this worker's exact holder. */
  private planPolicyUsable(authority: HorsePlanPolicyAuthority): boolean {
    const variant = authority.variant ?? '';
    const pack = (holders: Readonly<Record<string, HorseQualifiedAuthorityHolder>>) =>
      Object.hasOwn(holders, variant) ? holders[variant] : undefined;
    const holder =
      authority.owner === 'features'
        ? this.featureAuthority
        : authority.owner === 'phase8'
          ? this.phase8Authority
          : authority.owner === 'phase10'
            ? this.phase10Authority
            : authority.owner === 'phase11'
              ? pack(this.phase11Authority)
              : authority.owner === 'phase12'
                ? pack(this.phase12Authority)
                : pack(this.phase13Authority);
    if (!holder) return false;
    const current = holder.receipt();
    return (
      current.state === 'usable' &&
      current.epoch === authority.epoch &&
      current.generation === authority.generation &&
      current.authorityKey === authority.authorityKey
    );
  }

  private refusePlan(
    request: CommitDecisionEffectsRequest | RetireDecisionEffectsRequest,
    reason: HorsePlanRefusal
  ): void {
    this.deps.noteFeature(`phase15_plan_refused_${reason}`);
    this.send({
      type: 'ERROR',
      requestId: request.requestId,
      generation: request.generation,
      fence: request.fence,
      message: `Horse plan batch refused: ${reason}`,
      recoverable: true,
      planRefusal: reason,
    });
  }

  private executeEffectRetirement(request: RetireDecisionEffectsRequest): void {
    const entry = this.issuedPlanBatches.get(JSON.stringify([request.generation, request.fence]));
    if (entry && horsePlanBatchBindingKey(request.planBinding) !== entry.bindingKey) {
      this.refusePlan(request, 'binding_mismatch');
      return;
    }
    const disposition = !entry
      ? 'issue_absent'
      : entry.state === 'applied'
        ? 'already_applied_volatile'
        : entry.state === 'failed'
          ? 'issue_failed'
          : entry.state === 'retired'
            ? 'already_retired'
            : 'retired';
    if (entry && disposition === 'retired') {
      entry.state = 'retired';
      entry.at = this.deps.now();
    }
    this.deps.noteFeature(`phase15_plan_retirement_${disposition}`);
    this.send({
      type: 'ACK',
      requestId: request.requestId,
      generation: request.generation,
      fence: request.fence,
      operation: 'RETIRE_DECISION_EFFECTS',
      planDisposition: disposition,
    });
  }

  private executeDiscard(request: DecidePineappleDiscardRequest): void {
    let snapshot: DecidePineappleDiscardRequest | undefined;
    try {
      if ((this.deps.journalEnabled?.() ?? true) && this.deps.journalDiscard)
        snapshot = JSON.parse(horseJournalJson(request));
    } catch {
      this.deps.noteFeature('phase15_journal_discard_capture_unavailable');
    }
    const canonicalRng = this.deps.saveRng();
    const rngBefore = this.requestRngSeed(request, 'discard');
    this.deps.restoreRng(rngBefore);
    const startedAt = this.deps.now();
    let cardIndex: number;
    let rngAfter: number;
    let governorScale: number;
    try {
      const run = this.atGovernorScale(() =>
        this.deps.decideDiscard(request.cards, request.communityCards, request.gameVariant)
      );
      cardIndex = run.value;
      governorScale = run.scale;
      rngAfter = this.deps.saveRng();
    } finally {
      this.deps.restoreRng(canonicalRng);
    }
    if (!Number.isInteger(cardIndex) || cardIndex < 0 || cardIndex > 2) {
      throw new Error('pineapple discard worker returned an invalid card index');
    }
    const computeMs = Math.max(0, this.deps.now() - startedAt);
    if (snapshot) {
      try {
        this.deps.journalDiscard?.({
          version: 1,
          snapshot,
          cardIndex,
          rngBefore,
          rngAfter,
          computeMs,
          governorScale,
          runtimePins: 'incomplete',
          lifecycleVersion: 1,
        });
      } catch {
        this.deps.noteFeature('phase15_journal_discard_capture_unavailable');
      }
    }
    this.send({
      type: 'DISCARD_RESULT',
      requestId: request.requestId,
      generation: request.generation,
      fence: request.fence,
      cardIndex,
      computeMs,
      governorScale,
    });
  }

  /** Stable xorshift seed for one immutable canonical decision state. */
  private requestRngSeed(
    request: Pick<HorseDecisionJobRequest, 'generation' | 'fence'> & { decisionKey?: string },
    operation: 'fast' | 'discard'
  ): number {
    let hash = 0x811c9dc5;
    const material =
      operation === 'fast' && request.decisionKey
        ? `fast:${request.decisionKey}`
        : `${operation}:${request.generation}:${request.fence}`;
    for (let index = 0; index < material.length; index++) {
      hash ^= material.charCodeAt(index);
      hash = Math.imul(hash, 0x01000193);
    }
    // Final avalanche prevents similar canonical state suffixes from producing
    // correlated first draws while remaining identical across worker restarts.
    hash ^= hash >>> 16;
    hash = Math.imul(hash, 0x7feb352d);
    hash ^= hash >>> 15;
    hash = Math.imul(hash, 0x846ca68b);
    hash ^= hash >>> 16;
    return hash >>> 0 || 1;
  }

  private executeStatus(request: HorseDecisionStatusRequest): void {
    let isolateMemory: IsolateMemorySample | null = null;
    try {
      const sample = this.deps.isolateMemory?.();
      if (isolateMemoryIsValid(sample)) isolateMemory = sample;
    } catch {
      /* diagnostic unavailable must never fail a worker */
    }

    this.send({
      type: 'STATUS_RESULT',
      isolateMemory,
      requestId: request.requestId,
      generation: request.generation,
      fence: request.fence,
      ...this.deps.workerReadiness(),
      horseJournal: this.journalHealth(),
    });
  }

  private journalHealth(): HorseJournalHealth | null {
    try {
      return this.deps.journalHealth?.() ?? null;
    } catch {
      return null;
    }
  }

  private async shutdown(): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;
    this.observerReads.clear();
    this.secondLookReads.clear();
    this.issuedPlanBatches.clear();
    // Await boot first so a partially initialized writer is never abandoned.
    if (this.readyPromise) await this.readyPromise.catch(() => undefined);
    await this.deps.stopServices();
    this.send({ type: 'STOPPED' });
  }
}
