import {
  LOBBY_DESKTOP_ROW_CLASS,
  LOBBY_GAME_ROW_TESTID,
  LOBBY_GAMES_CONTAINER_CLASS,
  LOBBY_LIGHTNING_ATTRIBUTE,
  LOBBY_LIGHTNING_ON,
} from '../../../src/components/lobby/lobbyLightningMarker';
import type { FixtureProof } from './productionFixture';

/**
 * lightningLobbyRowProof.ts - the pure half of lightningLobbyRows.ts: the one
 * Lightning row selector, built from the lobby's own constants, and the
 * decision on what an empty row list means. No Playwright runtime import, so
 * Vitest can pin it (tests/a-lightning-lobby-row-is-marked-in-one-place.law.test.tsx).
 */

export const LIGHTNING_ROW_MARKER = `[${LOBBY_LIGHTNING_ATTRIBUTE}="${LOBBY_LIGHTNING_ON}"]`;

/**
 * Both layouts are in the document; only the one this width shows counts
 * (run 40132784246 picked the hidden phone row at 1440px).
 */
export const LIGHTNING_LOBBY_ROW_SELECTOR = [
  `[data-testid="${LOBBY_GAME_ROW_TESTID}"][data-kind="cash"]${LIGHTNING_ROW_MARKER}:visible`,
  `.${LOBBY_GAMES_CONTAINER_CLASS} .${LOBBY_DESKTOP_ROW_CLASS}[data-kind="cash"]${LIGHTNING_ROW_MARKER}:visible`,
].join(', ');

export const LIGHTNING_FIXTURE_KIND = 'cash/lightning-mode/live';

/** Pure: what an empty Lightning row list means, given the two reads. */
export function proveLightningRowAbsence(input: {
  /** Cluster ids in `lightning` mode anywhere (null: the read failed). */
  lightningClusters: readonly string[] | null;
  lightningReadError?: string | null;
  /** Cluster ids the lobby's own `tables` read listed (null: not observed). */
  lobbyClusterIds: ReadonlySet<string> | null;
}): FixtureProof {
  const kind = LIGHTNING_FIXTURE_KIND;
  if (!input.lightningClusters)
    return {
      verdict: 'unproven',
      kind,
      detail: `cash_games could not be read (${input.lightningReadError || 'no answer'})`,
    };
  if (input.lightningClusters.length === 0)
    return {
      verdict: 'absent',
      kind,
      detail:
        'no cash game is in Lightning mode (since #12640 a Lightning pool runs only while a person is in it)',
      catalogueMatches: [],
    };
  const listed = input.lobbyClusterIds;
  if (!listed)
    return {
      verdict: 'unproven',
      kind,
      detail: `Lightning runs in ${input.lightningClusters.join(', ')} and the lobby's own tables read was not observed`,
    };
  const missed = input.lightningClusters.filter((id) => listed.has(id));
  if (missed.length > 0)
    return {
      verdict: 'missed',
      kind,
      detail: `the lobby's tables read lists Lightning game(s) ${missed.join(', ')} and no row is marked ${LIGHTNING_ROW_MARKER}`,
      missed,
    };
  return {
    verdict: 'unproven',
    kind,
    detail: `Lightning runs in ${input.lightningClusters.join(', ')}, which this lobby's tables read does not list`,
  };
}
