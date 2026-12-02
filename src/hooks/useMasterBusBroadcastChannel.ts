/**
 * Private Supabase Broadcast subscription owned by the MasterBus registry.
 *
 * Database Broadcast is independent of the Postgres Changes publication. It
 * is the scalable path for narrow server signals that do not need a row image.
 * The registry still owns cleanup and recovery, so a temporary channel error
 * cannot leave a mounted surface permanently stale.
 */

import type { RealtimeChannel } from '@supabase/supabase-js';
import { useEffect, useRef, useState } from 'react';
import { masterBus } from '../core/MasterBus';
import { supabase } from '../lib/supabase';
import { subscribeRealtime } from '../lib/subscribeRealtime';
import {
  isRealtimeTopicRefusal,
  isRealtimeTransportLoss,
  noteRealtimeTransportLoss,
  noteRealtimeTransportRecovered,
} from '../lib/realtimeTransportLoss';
import { reportError } from '../utils/errorReporter';
import { readLocalSession } from '../lib/authUtils';
import {
  claimDegradedToast,
  createDegradationGate,
  createResubscribeScheduler,
  noteChannelRecovered,
  showDegradedToast,
  type DegradationGate,
} from '../lib/realtimeDegradationPolicy';

interface UseMasterBusBroadcastChannelOptions {
  channelName: string | null | undefined;
  event: string;
  onPayload: (payload: unknown) => void;
  enabled?: boolean;
  /** Explicit recovery re-authenticates and replaces only this subscription. */
  restartKey?: number;
  private?: boolean;
  /** Called once per degradation episode (first failure until SUBSCRIBED). */
  onSubscriptionError?: (status: string, err?: Error) => void;
  onSubscriptionStatus?: (status: string) => void;
  /**
   * Player-facing error toast for a degraded channel, shown at most once per
   * channel per degradation episode (src/lib/realtimeDegradationPolicy.ts).
   * Pages must use this instead of toasting from onSubscriptionError.
   */
  degradedToast?: string;
}

/** One spelling per identity: signed in (as which account), or signed out. */
function identityKey(isAuthenticated: boolean, userId: string | null | undefined): string {
  return isAuthenticated ? `account:${userId ?? ''}` : 'signed-out';
}

interface BroadcastTopicSubscriber {
  event: string;
  isSupersededByEngine: () => boolean;
  isEngineRecord: boolean;
  onPayload: (payload: unknown) => void;
  onStatus: (status: string) => void;
  onError: (status: string, err?: Error) => void;
  isDegraded: () => boolean;
}

interface BroadcastTopicOwner {
  key: string;
  channelName: string;
  privateChannel: boolean;
  subscribers: Set<BroadcastTopicSubscriber>;
  boundEvents: Set<string>;
  channel: RealtimeChannel | null;
  lastStatus: string | null;
  subscribeEvent: (event: string) => void;
  restart: () => void;
  teardown: () => void;
}

// Multiplex concurrent useMasterBusBroadcastChannel mounts sharing one topic so
// a second consumer never hits channel_already_joined or removes the first
// consumer's MasterBus recovery factory on unmount.
const sharedBroadcastTopics = new Map<string, BroadcastTopicOwner>();

function acquireBroadcastTopic(
  channelName: string,
  privateChannel: boolean,
  subscriber: BroadcastTopicSubscriber
): { owner: BroadcastTopicOwner; alreadyOwned: boolean } {
  const key = `${privateChannel ? 'priv' : 'pub'}:${channelName}`;
  const existing = sharedBroadcastTopics.get(key);
  if (existing) {
    existing.subscribers.add(subscriber);
    existing.subscribeEvent(subscriber.event);
    return { owner: existing, alreadyOwned: true };
  }

  let alive = true;
  let subscriptionGeneration = 0;
  let admission: AbortController | null = null;
  let refusalReported = false;
  const backoff = createResubscribeScheduler();
  let disarmAuthRetry: (() => void) | null = null;

  const owner: BroadcastTopicOwner = {
    key,
    channelName,
    privateChannel,
    subscribers: new Set(),
    boundEvents: new Set(),
    channel: null,
    lastStatus: null,
    subscribeEvent(event: string) {
      if (owner.boundEvents.has(event)) return;
      owner.boundEvents.add(event);
      const ch = owner.channel;
      if (!ch) return;
      const gen = subscriptionGeneration;
      ch.on('broadcast', { event }, (payload: unknown) => {
        if (!alive || gen !== subscriptionGeneration) return;
        for (const sub of owner.subscribers) {
          if (sub.event === event && !sub.isSupersededByEngine()) {
            sub.onPayload(payload);
          }
        }
      });
    },
    restart() {
      startSubscription();
    },
    teardown() {
      alive = false;
      backoff.cancel();
      admission?.abort();
      disarmAuthRetry?.();
      masterBus.removeChannelFactory(channelName);
      if (owner.channel) {
        masterBus.removeRegisteredChannel(channelName, owner.channel);
        owner.channel = null;
      }
      sharedBroadcastTopics.delete(key);
    },
  };

  const armAuthRetry = () => {
    if (disarmAuthRetry) return;
    const retry = () => {
      disarmAuthRetry?.();
      if (alive) startSubscription();
    };
    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((authEvent) => {
      if (authEvent === 'TOKEN_REFRESHED' || authEvent === 'SIGNED_IN') retry();
    });
    window.addEventListener('online', retry);
    disarmAuthRetry = () => {
      disarmAuthRetry = null;
      window.removeEventListener('online', retry);
      subscription.unsubscribe();
    };
  };

  const subscribeChannel = () => {
    if (!alive) return;
    const generation = ++subscriptionGeneration;
    admission?.abort();
    if (owner.channel) masterBus.removeRegisteredChannel(channelName, owner.channel);
    owner.channel = null;
    owner.lastStatus = null;
    admission = new AbortController();
    const signal = admission.signal;
    if (!alive || generation !== subscriptionGeneration) return;
    const channel = masterBus.getOrCreateChannel(channelName, {
      private: privateChannel,
    });
    owner.channel = channel;
    const state = (channel as any)?.state;
    if (state && state !== 'closed' && state !== 'errored') {
      masterBus.removeRegisteredChannel(channelName, channel);
      owner.channel = null;
      reportError(
        new Error(`Realtime channel ${channelName} was already ${state}; binding skipped`),
        'useMasterBusBroadcastChannel.channel_already_joined'
      );
      return;
    }

    const eventsToBind = new Set<string>(owner.boundEvents);
    for (const sub of owner.subscribers) eventsToBind.add(sub.event);
    owner.boundEvents = eventsToBind;
    for (const eventName of eventsToBind) {
      channel.on('broadcast', { event: eventName }, (payload: unknown) => {
        if (!alive || generation !== subscriptionGeneration) return;
        for (const sub of owner.subscribers) {
          if (sub.event === eventName && !sub.isSupersededByEngine()) {
            sub.onPayload(payload);
          }
        }
      });
    }

    const firstEvent = eventsToBind.values().next().value ?? 'broadcast';
    void subscribeRealtime(
      channel,
      (status: string, err?: Error) => {
        if (!alive || generation !== subscriptionGeneration) return;
        owner.lastStatus = status;
        if (status === 'SUBSCRIBED') {
          disarmAuthRetry?.();
          noteRealtimeTransportRecovered();
          refusalReported = false;
          backoff.noteSubscribed();
        }
        if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
          backoff.noteFailure(generation);
        }
        if (status === 'CHANNEL_ERROR') armAuthRetry();

        const activeSubs = [...owner.subscribers].filter((sub) => !sub.isSupersededByEngine());
        for (const sub of activeSubs) {
          try {
            if (status !== 'SUBSCRIBED' || !sub.isEngineRecord) sub.onStatus(status);
          } catch (callbackError) {
            reportError(callbackError, 'useMasterBusBroadcastChannel.onSubscriptionStatus_threw');
          }
        }
        if (status !== 'CHANNEL_ERROR' && status !== 'TIMED_OUT' && status !== 'CLOSED') {
          return;
        }
        if (activeSubs.length === 0 || activeSubs.every((sub) => sub.isDegraded())) return;

        if (isRealtimeTransportLoss(status, err)) {
          noteRealtimeTransportLoss(channelName, `useMasterBusBroadcastChannel.${firstEvent}`, err);
        } else if (!(isRealtimeTopicRefusal(err) && refusalReported)) {
          refusalReported = isRealtimeTopicRefusal(err);
          reportError(
            err ?? new Error(`Realtime ${status} on ${channelName}`),
            `useMasterBusBroadcastChannel.${status}.${firstEvent}`
          );
        }
        for (const sub of activeSubs) {
          try {
            sub.onError(status, err);
          } catch (callbackError) {
            reportError(callbackError, 'useMasterBusBroadcastChannel.onSubscriptionError_threw');
          }
        }
      },
      signal
    );
  };

  const startSubscription = () => {
    backoff.run(() => void subscribeChannel());
  };

  owner.subscribers.add(subscriber);
  owner.boundEvents.add(subscriber.event);
  sharedBroadcastTopics.set(key, owner);
  masterBus.registerChannelFactory(channelName, startSubscription);
  startSubscription();
  return { owner, alreadyOwned: false };
}

export function useMasterBusBroadcastChannel({
  channelName,
  event,
  onPayload,
  enabled = true,
  restartKey = 0,
  private: privateChannel = true,
  onSubscriptionError,
  onSubscriptionStatus,
  degradedToast,
}: UseMasterBusBroadcastChannelOptions): void {
  const [engineReady, setEngineReady] = useState(false);
  // Network callbacks may share a React batch. Retire fallback authority at
  // READY itself, before the effect cleanup gets its turn.
  const engineReadyRef = useRef(false);
  const engineWasReady = useRef(false);
  const engineRecord =
    event === 'record_changed' &&
    privateChannel &&
    !!channelName &&
    /^(?:member-record:[0-9a-f-]{36}:[0-9a-f-]{36}|club-roster:[0-9a-f-]{36})$/.test(channelName);
  const callbackRef = useRef(onPayload);
  const consumerErrorRef = useRef(onSubscriptionError);
  const consumerStatusRef = useRef(onSubscriptionStatus);
  const degradedToastRef = useRef(degradedToast);
  degradedToastRef.current = degradedToast;
  /* One degradation episode per channel name for this mount, shared by the
     engine path and the Supabase fallback path below and kept across
     restartKey re-runs (src/lib/realtimeDegradationPolicy.ts). */
  const gateRef = useRef<{ channel: string | null | undefined; gate: DegradationGate } | null>(
    null
  );
  if (!gateRef.current || gateRef.current.channel !== channelName) {
    gateRef.current = { channel: channelName, gate: createDegradationGate() };
  }
  /* Both paths call these two refs. They apply the shared policy before the
     consumer sees anything: SUBSCRIBED closes the episode, and only the first
     failure of an episode reaches onSubscriptionError and the toast. */
  const statusCallbackRef = useRef<(status: string) => void>(() => {});
  statusCallbackRef.current = (status: string) => {
    if (status === 'SUBSCRIBED') {
      gateRef.current?.gate.recovered();
      if (channelName) noteChannelRecovered(channelName);
    }
    consumerStatusRef.current?.(status);
  };
  const errorCallbackRef = useRef<(status: string, err?: Error) => void>(() => {});
  errorCallbackRef.current = (...args: [status: string, err?: Error]) => {
    if (!gateRef.current?.gate.shouldNotify()) return;
    try {
      // Forward exactly what the path supplied (some report no error object).
      consumerErrorRef.current?.(...args);
    } finally {
      const message = degradedToastRef.current;
      if (message && channelName && claimDegradedToast(channelName)) {
        try {
          showDegradedToast(message, channelName);
        } catch (toastError) {
          reportError(toastError, 'useMasterBusBroadcastChannel.degradedToast_threw');
        }
      }
    }
  };

  useEffect(() => {
    callbackRef.current = onPayload;
  }, [onPayload]);
  useEffect(() => {
    consumerErrorRef.current = onSubscriptionError;
  }, [onSubscriptionError]);
  useEffect(() => {
    consumerStatusRef.current = onSubscriptionStatus;
  }, [onSubscriptionStatus]);

  useEffect(() => {
    engineReadyRef.current = false;
    setEngineReady(false);
    engineWasReady.current = false;
    if (!enabled || !channelName || !engineRecord) return;
    let alive = true;
    let generation = 0;
    let degraded = false;
    let remove = () => {};
    let identityAllowsBind = true;
    let engineChannelClient:
      | (typeof import('../services/PrivateRecordTransport'))['privateRecordTransport']
      | null = null;
    const bind = () => {
      const client = engineChannelClient;
      if (!client || !identityAllowsBind) return;
      remove();
      const scope = ++generation;
      degraded = false;
      statusCallbackRef.current?.('CONNECTING');
      const markUnavailable = () => {
        if (!alive || scope !== generation || degraded) return;
        degraded = true;
        errorCallbackRef.current?.('CHANNEL_ERROR');
      };
      remove = client.onPrivateRecord(channelName, (message) => {
        if (!alive || scope !== generation) return;
        if (message.type === 'PRIVATE_RECORD_STATUS') {
          engineReadyRef.current = message.ready === true;
          setEngineReady(message.ready === true);
          if (message.ready === true) {
            degraded = false;
            engineWasReady.current = true;
            statusCallbackRef.current?.('SUBSCRIBED');
          } else {
            const status = client.getStatus();
            // Initial socket/listener startup and identity idle are normal.
            // Explicit listener failure or actual transport loss is unavailable.
            if (
              engineWasReady.current ||
              message.phase === 'unavailable' ||
              ['reconnecting', 'failed', 'auth_failed', 'access_refused'].includes(status)
            )
              markUnavailable();
          }
        } else callbackRef.current({ payload: {} });
      });
      // Joining an already failed/reconnecting singleton need not change status.
      // An existing standby may have acknowledged READY synchronously above.
      // Its topic readiness takes authority over the primary's coarse status.
      if (
        !engineReadyRef.current &&
        ['reconnecting', 'failed', 'auth_failed', 'access_refused'].includes(client.getStatus())
      )
        markUnavailable();
    };
    /* The identity this binding was made for. Only a different account, or
       authentication turning on or off, retires it (2026-11-29). Every
       announcement used to tear the listener down and bind it again, so each
       tab return flickered every private record channel on every page from
       live to Connecting and back, and its page re-read behind it. The
       transport's own identity boundary (RealtimeChannelService) keeps a
       same-account subscription for exactly the same reason. */
    const storedAccount = readLocalSession({ allowExpired: true })?.userId ?? null;
    let boundIdentity: string | null = storedAccount ? identityKey(true, storedAccount) : null;
    const stopIdentity = masterBus.subscribe('AUTH_STATE_CHANGED', (change) => {
      const nextIdentity = identityKey(change.payload.isAuthenticated, change.payload.userId);
      if (nextIdentity === boundIdentity) return;
      boundIdentity = nextIdentity;
      identityAllowsBind = change.payload.isAuthenticated;
      const scope = ++generation;
      remove();
      engineReadyRef.current = false;
      setEngineReady(false);
      engineWasReady.current = false;
      statusCallbackRef.current?.('CONNECTING');
      // The canonical identity boundary synchronously retires the old socket's
      // intent. Rebind after that boundary, even A/B/A before React renders.
      if (change.payload.isAuthenticated)
        queueMicrotask(() => {
          if (alive && scope === generation) bind();
        });
    });
    void import('../services/PrivateRecordTransport')
      .then((module) => {
        if (!alive) return;
        engineChannelClient = module.privateRecordTransport;
        bind();
      })
      .catch((error) => {
        if (!alive) return;
        reportError(error, 'useMasterBusBroadcastChannel.private_record_load');
        errorCallbackRef.current?.('CHANNEL_ERROR');
      });
    return () => {
      alive = false;
      generation++;
      stopIdentity();
      remove();
    };
  }, [channelName, event, enabled, privateChannel, restartKey, engineRecord]);

  const prevRestartKeyRef = useRef(restartKey);

  useEffect(() => {
    if (!enabled || !channelName || engineReady) return;
    const isRestart = prevRestartKeyRef.current !== restartKey;
    prevRestartKeyRef.current = restartKey;

    const subscriber: BroadcastTopicSubscriber = {
      event,
      isSupersededByEngine: () => Boolean(engineRecord && engineReadyRef.current),
      isEngineRecord: engineRecord,
      onPayload: (payload) => callbackRef.current(payload),
      onStatus: (status) => statusCallbackRef.current?.(status),
      onError: (status, err) => errorCallbackRef.current?.(status, err),
      isDegraded: () => Boolean(gateRef.current?.gate.isDegraded()),
    };

    const { owner, alreadyOwned } = acquireBroadcastTopic(channelName, privateChannel, subscriber);

    if (alreadyOwned && isRestart) {
      owner.restart();
    } else if (alreadyOwned && owner.lastStatus === 'SUBSCRIBED' && !engineRecord) {
      try {
        statusCallbackRef.current?.('SUBSCRIBED');
      } catch (callbackError) {
        reportError(callbackError, 'useMasterBusBroadcastChannel.onSubscriptionStatus_threw');
      }
    }

    return () => {
      owner.subscribers.delete(subscriber);
      if (owner.subscribers.size === 0) {
        owner.teardown();
      }
    };
  }, [channelName, enabled, event, privateChannel, restartKey, engineReady, engineRecord]);
}

export default useMasterBusBroadcastChannel;
