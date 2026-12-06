import { fmt } from './format';

/**
 * A flag's `reason` in words (2026-10-22; extended 2026-12-05 for public-count review prompts).
 * Detectors write JSON into `reason` (or `details` on `anti_cheat_events`),
 * and the console printed it raw: `{"detector":"multi_account_ip_match_v1",...`
 * cut off mid-key, so a reviewer could not tell why anyone was flagged.
 *
 * Returns the sentence and the other accounts involved, so the row can link
 * straight to them. Anything that is not JSON (and not a `publicCounts.*` code)
 * is a sentence already and is shown as written.
 *
 * Operator rule: never names any simulated or automated account type; every
 * public-count signal is an account-agnostic statistical review prompt.
 */
export interface FlagReasonView {
  summary: string;
  otherIds: string[];
  handNumbers: number[];
}

const PUBLIC_COUNT_FAMILY_LABELS: Record<string, string> = {
  nlh: 'NLH',
  plo4: 'PLO4',
  plo5: 'PLO5',
};

const PUBLIC_COUNT_SIGNAL_LABELS: Record<string, string> = {
  'softPlay.threeBet': 'Soft Play On 3-Bet Rate',
  'softPlay.cbet': 'Soft Play On Continuation-Bet Rate',
  'foldAnomaly.foldTo3Bet': 'Unusual Fold Rate To Partner 3-Bets',
  'foldAnomaly.foldToCbet': 'Unusual Fold Rate To Partner Continuation Bets',
  showdownFlow: 'One-Directional Showdown Win Share',
  mutualSoftPlay: 'Mutual Soft Play Pattern',
  'uniformity.vpipByPosition': 'Position Uniformity Review (VPIP)',
  'uniformity.pfrByPosition': 'Position Uniformity Review (PFR)',
};

/**
 * Format a single `publicCounts.*` reason code into a Title Case operator label,
 * or return null when the code is unrecognized or a weight-0 `notJudged` note.
 */
export function describePublicCountCode(code: string | null | undefined): string | null {
  if (!code || typeof code !== 'string' || !code.startsWith('publicCounts.')) return null;
  if (code.startsWith('publicCounts.notJudged')) return null;

  const rest = code.slice('publicCounts.'.length);
  const dot = rest.indexOf('.');
  if (dot <= 0) return null;

  const rawFamily = rest.slice(0, dot);
  const familyLabel = PUBLIC_COUNT_FAMILY_LABELS[rawFamily] ?? rawFamily.toUpperCase();
  const tail = rest.slice(dot + 1).replace(/\.(a|b)$/, '');
  if (tail === 'notJudged' || tail.startsWith('notJudged.')) return null;
  const signalLabel = PUBLIC_COUNT_SIGNAL_LABELS[tail];
  if (!signalLabel) {
    return `${familyLabel} Public-Count Review`;
  }
  return `${signalLabel} (${familyLabel})`;
}

/**
 * Operator-facing Title Case label for flag / event types on `AntiCheatPage.tsx`.
 * Preserves existing raw types when no custom Title Case mapping applies, while
 * rendering `play_pattern` / `play_pattern_review` and detector event types cleanly
 * without naming any account category.
 */
export function formatIntegrityTypeLabel(type: string | null | undefined): string {
  if (!type) return 'System Event';
  switch (type) {
    case 'play_pattern':
    case 'play_pattern_review':
      return 'Position Uniformity Review';
    case 'collusion_suspicion':
      return 'Collusion Review';
    case 'multi_account_suspicion':
      return 'Multi-Account Review';
    default:
      return type;
  }
}

function summarizePublicCountReasons(reasons: unknown): string[] {
  if (!Array.isArray(reasons)) return [];
  const labels: string[] = [];
  const seen = new Set<string>();
  for (const entry of reasons) {
    const code =
      typeof entry === 'string'
        ? entry
        : entry && typeof entry === 'object'
          ? String((entry as { code?: unknown }).code ?? '')
          : '';
    const label = describePublicCountCode(code);
    if (label && !seen.has(label)) {
      seen.add(label);
      labels.push(label);
    }
  }
  return labels;
}

export function describeFlagReason(reason: string | null | undefined): FlagReasonView {
  const empty: FlagReasonView = { summary: 'No Reason Recorded', otherIds: [], handNumbers: [] };
  if (!reason || !reason.trim()) return empty;
  const trimmed = reason.trim();
  const directCode = describePublicCountCode(trimmed);
  if (directCode) {
    return { ...empty, summary: directCode };
  }
  let r: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ...empty, summary: reason };
    }
    r = parsed as Record<string, unknown>;
  } catch {
    return { ...empty, summary: reason };
  }

  const primaryId = typeof r.player_id === 'string' ? r.player_id : null;
  const rawOtherIds = Array.isArray(r.other_user_ids)
    ? (r.other_user_ids.filter((v) => typeof v === 'string') as string[])
    : Array.isArray(r.user_ids)
      ? (r.user_ids.filter((v) => typeof v === 'string' && v !== primaryId) as string[])
      : [];
  const otherIds = [...new Set(rawOtherIds)];
  const handNumbers = Array.isArray(r.hand_numbers)
    ? (r.hand_numbers.map(Number).filter((n) => Number.isFinite(n)) as number[])
    : [];
  const n = (key: string): number => {
    const v = Number(r[key]);
    return Number.isFinite(v) ? v : 0;
  };

  // Public-count review reasons (`reasons: [{ code: 'publicCounts....' }]` or `code: 'publicCounts....'`)
  const publicLabels = [
    ...summarizePublicCountReasons(r.reasons),
    ...(typeof r.code === 'string' && describePublicCountCode(r.code)
      ? [describePublicCountCode(r.code)!]
      : []),
  ];
  if (publicLabels.length > 0) {
    const analyzed = n('hands_analyzed');
    const parts = [...new Set(publicLabels)];
    if (analyzed > 0) {
      parts.push(`${fmt(analyzed)} Hands Reviewed`);
    }
    return { summary: parts.join(' \u00b7 '), otherIds, handNumbers };
  }
  if (r.flag_type === 'play_pattern' || r.event_type === 'play_pattern_review') {
    const analyzed = n('hands_analyzed');
    const summary =
      analyzed > 0
        ? `Position Uniformity Review \u00b7 ${fmt(analyzed)} Hands Reviewed`
        : 'Position Uniformity Review';
    return { summary, otherIds, handNumbers };
  }

  const evidence = Array.isArray(r.evidence)
    ? (r.evidence as unknown[]).map(String)
    : typeof r.evidence === 'string'
      ? [r.evidence]
      : [];
  const parts: string[] = [];
  const hands = n('shared_hands');
  const ips = n('shared_ips');
  if (evidence.includes('same_device')) parts.push('Same Device');
  if (evidence.includes('same_hands') && hands > 0) {
    parts.push(`${fmt(hands)} Hand${hands === 1 ? '' : 's'} Played Together`);
  }
  if (evidence.includes('same_table_same_ip')) parts.push('Same Table From The Same Address');
  if (
    evidence.includes('shared_household_ips') ||
    evidence.includes('multiple_shared_household_ips')
  ) {
    parts.push(`${fmt(Math.max(ips, 2))} Shared Home Addresses`);
  } else if (evidence.includes('shared_household_ip') && parts.length > 0) {
    parts.push('Same Home Address');
  }
  if (
    parts.length === 0 &&
    typeof r.detector === 'string' &&
    r.detector.startsWith('multi_account')
  ) {
    const count = n('account_count');
    parts.push(
      count > 1
        ? `Same IP Address As ${fmt(count - 1)} Other Account${count - 1 === 1 ? '' : 's'} (Retired Check)`
        : 'Same IP Address (Retired Check)'
    );
  }
  if (parts.length === 0) {
    const detector = typeof r.detector === 'string' ? r.detector.replace(/_/g, ' ') : 'Detector';
    parts.push(`Raised By ${detector}`);
  }
  return { summary: parts.join(' \u00b7 '), otherIds, handNumbers };
}

/**
 * Format an `anti_cheat_events.details` object for the Events tab on `AntiCheatPage.tsx`.
 */
export function describeAntiCheatEventDetails(
  eventType: string,
  details: Record<string, unknown> | null | undefined,
  primaryPlayerId?: string | null
): FlagReasonView {
  if (!details || typeof details !== 'object') {
    return {
      summary: eventType === 'play_pattern_review' ? 'Position Uniformity Review' : '-',
      otherIds: [],
      handNumbers: [],
    };
  }
  const publicLabels = summarizePublicCountReasons(details.reasons);
  const rawUsers = Array.isArray(details.user_ids)
    ? (details.user_ids.filter((u) => typeof u === 'string' && u !== primaryPlayerId) as string[])
    : [];
  const otherIds = [...new Set(rawUsers)];
  const analyzed = Number(details.hands_analyzed);

  if (
    publicLabels.length > 0 ||
    eventType === 'play_pattern_review' ||
    details.flag_type === 'play_pattern'
  ) {
    const parts = publicLabels.length > 0 ? [...publicLabels] : ['Position Uniformity Review'];
    if (Number.isFinite(analyzed) && analyzed > 0) {
      parts.push(`${fmt(analyzed)} Hands Reviewed`);
    }
    return { summary: parts.join(' \u00b7 '), otherIds, handNumbers: [] };
  }

  if (typeof details.reason === 'string' && details.reason.trim()) {
    return { summary: details.reason.trim(), otherIds, handNumbers: [] };
  }

  return {
    summary: JSON.stringify(details).substring(0, 80),
    otherIds,
    handNumbers: [],
  };
}
