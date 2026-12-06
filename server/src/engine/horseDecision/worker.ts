import { createV31WorkerControl } from './v31ReloadControl.js';
import { createStyleSwitchWorkerInbox } from './styleSwitchDelivery.js';
import { createOptionTrialWorkerInbox } from './optionTrialDelivery.js';
import { OptionTrialHolder } from '../HorseOptionTrial.js';
import { StyleSwitchHolder } from '../HorseStyleSwitch.js';
import { OptionSwitchHolder } from '../HorseOptionSwitch.js';
import {
  loadGtoPostflopV31Once,
  requireGtoV31ServingBinding,
} from '../../services/GtoPostflopV31Loader.js';
import { gtoPostflopV31Count, gtoPostflopV31Dataset } from '../GtoPostflopV31.js';
import { sampleIsolateMemory } from '../../observability/isolateMemory.js';
/** Worker-thread entry point for the live HorseLogic decision lane. */

import { isMainThread, parentPort, workerData } from 'node:worker_threads';

import type { HorseDecisionWorkerRequest } from './protocol.js';
import {
  HorseDecisionWorkerRuntime,
  defaultHorseDecisionWorkerDependencies,
  startOwnedServices,
} from './workerRuntime.js';
import { lowerDecisionWorkerPriority } from './workerPriority.js';
import { horseDecisionShard } from './shard.js';
import { prespawnHorseDecisionJournalWriter } from '../../services/HorseDecisionJournal.js';

/** This worker's position among its decision-lane peers, from the
 * `workerData` client.ts's defaultWorkerFactory posts at creation; absent
 * (a caller that predates sharding, or a test harness) is shard 0 - the one
 * archive this journal has always used (see startHorseDecisionJournal). */
export function shardFromWorkerData(data: unknown): { index: number } | undefined {
  const shardIndex = (data as { shardIndex?: unknown } | null)?.shardIndex;
  return typeof shardIndex === 'number' && Number.isSafeInteger(shardIndex) && shardIndex >= 0
    ? { index: shardIndex }
    : undefined;
}

/** How many decision workers share the lane, from the same `workerData`
 * (2026-10-16); absent or invalid means this worker owns every hand. */
export function shardCountFromWorkerData(data: unknown): number | undefined {
  const shardCount = (data as { shardCount?: unknown } | null)?.shardCount;
  return typeof shardCount === 'number' && Number.isSafeInteger(shardCount) && shardCount >= 1
    ? shardCount
    : undefined;
}

/** Whether a completed hand belongs to this worker's tables (lane.ts routes by
 * the same hash), so it is journaled and learned here, or to another shard's,
 * so it is only learned (workerRuntime.ts executeObservation). */
export function completedHandOwnership(
  shard: { index: number } | undefined,
  count: number | undefined
): ((request: { fence: string }) => boolean) | undefined {
  if (!shard || count === undefined || count <= 1 || shard.index >= count) return undefined;
  return (request) => horseDecisionShard(request.fence, count) === shard.index;
}

if (!isMainThread && parentPort) {
  // Arm the V31 serving gate before anything else: an explicit V31 store
  // control message can arrive before runtime.start() reaches its own V31
  // step, and no load on a live worker may ever run ungated.
  requireGtoV31ServingBinding(process.env.GIT_COMMIT_SHA);
  const shard = shardFromWorkerData(workerData);
  // The journal writer thread is created FIRST. A thread inherits the
  // priority of the thread that creates it, and the next call lowers this
  // one to nice 10: a writer made after it would run at nice 10 as well and
  // starve behind the fleet (HorseDecisionJournal.ts, "the writer thread must
  // not be born nice"). Nothing else runs on this thread in between.
  prespawnHorseDecisionJournalWriter(shard);
  // Before any solver store loads: the main loop keeps the core whenever the
  // two of them want it (workerPriority.ts).
  const priority = lowerDecisionWorkerPriority();
  console.log(
    `[HorseDecisionWorker] thread priority ${priority.status}` +
      (priority.tid !== null ? ` tid ${priority.tid}` : '') +
      (priority.nice !== null ? ` nice ${priority.nice}` : '') +
      (priority.reason ? ` (${priority.reason})` : '')
  );
  const ownsCompletedHand = completedHandOwnership(shard, shardCountFromWorkerData(workerData));
  const deps = shard
    ? {
        ...defaultHorseDecisionWorkerDependencies,
        startServices: () => startOwnedServices(shard),
        ...(ownsCompletedHand ? { ownsCompletedHand } : {}),
      }
    : defaultHorseDecisionWorkerDependencies;
  const port = parentPort;
  // 2026-11-13 STYLE READ LIVE SWITCH: the main thread delivers the database configuration as STYLE_SWITCH_STATE
  // messages (styleSwitchDelivery.ts). Nothing delivered, unreadable, invalid or stale all read as off.
  const styleSwitchInbox = createStyleSwitchWorkerInbox();
  // 2026-12-03 THE TRIAL'S OWN DELIVERY (HorseOptionTrial.ts): nothing delivered, unreadable, invalid or stale = no trial.
  const optionTrialInbox = createOptionTrialWorkerInbox();
  const runtime = new HorseDecisionWorkerRuntime((message) => port.postMessage(message), {
    ...deps,
    styleSwitch: new StyleSwitchHolder(styleSwitchInbox.source, (feature) =>
      deps.noteFeature(feature)
    ),
    // 2026-11-14 EVERY DECISION UPGRADE HAS A LIVE SWITCH: the same inbox serves the registered non-style options.
    // Nothing delivered, unreadable, invalid or stale all leave every one of them at its release default.
    optionSwitch: new OptionSwitchHolder(styleSwitchInbox.optionSource, (feature) =>
      deps.noteFeature(feature)
    ),
    optionTrial: new OptionTrialHolder(optionTrialInbox.source, (feature) =>
      deps.noteFeature(feature)
    ),
    isolateMemory: () => sampleIsolateMemory(shard?.index ?? 0),
  });
  const control = createV31WorkerControl({
    load: loadGtoPostflopV31Once,
    snapshot: () => {
      const d = gtoPostflopV31Dataset();
      return {
        count: gtoPostflopV31Count(),
        dataset: d ? { id: d.id, checksum: d.checksum } : null,
      };
    },
    send: (ack) => port.postMessage(ack),
  });
  port.on('message', (message: HorseDecisionWorkerRequest) => {
    if (styleSwitchInbox.receive(message)) return;
    if (optionTrialInbox.receive(message)) return;
    if (!control(message)) runtime.receive(message);
  });
  void runtime.start();
}
