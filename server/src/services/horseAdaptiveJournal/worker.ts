import { isMainThread, parentPort } from 'node:worker_threads';
import { setTimeout as wait } from 'node:timers/promises';
import { runJournalLoop } from './loop.js';
import {
  adaptiveRetirementPassGapMs,
  ADAPTIVE_RETIREMENT_PASS_GAP_COMPILED_MS,
} from './retirementPace.js';

if (isMainThread || !parentPort) throw new Error('Adaptive journal requires its isolated worker');
const port = parentPort;
const stop = new AbortController();
// horseAdaptiveJournal.minRetirementPassGapMs, delivered by the owner (HorseAdaptiveJournalWorker.ts) from the engine
// runtime settings store. Until a SETTINGS message arrives, and for any value outside the registered range, the
// compiled default serves: today's behaviour.
let retirementPassGapMs = ADAPTIVE_RETIREMENT_PASS_GAP_COMPILED_MS;
port.on('message', (m: unknown) => {
  if (!m || typeof m !== 'object' || !('type' in m)) return;
  if (m.type === 'STOP') stop.abort();
  else if (m.type === 'SETTINGS' && 'retirementPassGapMs' in m)
    retirementPassGapMs = adaptiveRetirementPassGapMs(m.retirementPassGapMs);
});
const heartbeat = setInterval(() => port.postMessage({ type: 'HEARTBEAT' }), 5000);
try {
  // Loading/parsing public batches and service transport stays in this
  // dedicated thread. No source payload or service credential crosses IPC.
  const { processAdaptiveJournalWork } = await import('../HorseAdaptiveJournalWork.js');
  const { processHorseCommittedPotAudit } = await import('../HorseCommittedPotAudit.js');
  const { processJournaledOpponentModels } = await import('../HorseJournaledOpponentModels.js');
  const { pruneAdaptiveJournal } = await import('../HorseAdaptiveJournalRetention.js');
  const { readLearningQueueHealth } = await import('../HorseLearningQueueHealth.js');
  const { processObservationCapture, pruneObservationCaptures } =
    await import('../HorseObservationCapture.js');
  const { discoverObservationRequests, pruneObservationDiscovery } =
    await import('../HorseObservationDiscovery.js');
  if (!stop.signal.aborted) {
    port.postMessage({ type: 'READY' });
    await runJournalLoop(stop.signal, {
      processWork: processAdaptiveJournalWork,
      processModels: processJournaledOpponentModels,
      processCommitments: processHorseCommittedPotAudit,
      processCapture: processObservationCapture,
      discover: discoverObservationRequests,
      prune: pruneAdaptiveJournal,
      pruneCaptures: pruneObservationCaptures,
      pruneDiscovery: pruneObservationDiscovery,
      readQueueHealth: async () => {
        const health = await readLearningQueueHealth();
        port.postMessage({ type: 'CAPTURE_HEALTH', value: { version: 1, ...health.capture } });
        return health.journal;
      },
      queueHealth: (health) =>
        port.postMessage({ type: 'QUEUE_HEALTH', value: { version: 1, ...health } }),
      retirementPassGapMs: () => retirementPassGapMs,
      now: Date.now,
      wait: async (ms, signal) => {
        await wait(ms, undefined, { signal });
      },
      started: () => port.postMessage({ type: 'CYCLE_STARTED' }),
      completed: (cycle) =>
        port.postMessage({
          type: 'CYCLE_COMPLETED',
          ...cycle,
          ...(cycle.discovery ? { discovery: { version: 1, ...cycle.discovery } } : {}),
        }),
    });
  }
  port.postMessage({ type: 'STOPPED' });
} catch {
  port.postMessage({ type: 'FAILED' });
  process.exitCode = 1;
} finally {
  clearInterval(heartbeat);
  port.close();
  // Imported service libraries may own handles. Work above has settled or
  // become explicitly unknown; exiting releases this isolated generation.
  process.exit(process.exitCode ?? 0);
}
