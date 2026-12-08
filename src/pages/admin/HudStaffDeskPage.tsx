/**
 * SMARTER HUD DESK (2026-12-06, wave 3 lane B): platform staff run the Smarter HUD rollout.
 *
 * The beta list (who has the HUD during the gradual introduction), the HUD Removed list (who has lost it, and
 * why), a player search with Add To Beta / Remove From Beta and Remove HUD / Restore HUD, and the latest
 * Report A HUD Problem messages from the table.
 *
 * PlatformStaffGuard closes the route; every database door checks staff again (fn_is_platform_admin) and
 * writes each change to an audit table. A removed player is treated by the engine exactly like a player with
 * no HUD access. #SmarterDesign (.claude/skills/smarter-design/SKILL.md): one mast, chrome readouts, cases,
 * ledger rows and chrome keys; mobile first.
 */
import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import ArenaWorkspaceHeader from '../../components/lobby/ArenaWorkspaceHeader';
import { ArenaReadings, ArenaState } from '../../components/ops/ArenaOps';
import { useOptionalToast } from '../../components/common/Toast';
import '../../components/lobby/ArenaWorkspace.css';
import '../../components/ops/ArenaOps.css';
import './HudStaffDeskPage.css';
import {
  fetchHudStaffOverview,
  fetchHudReportImage,
  fetchHudStaffReports,
  findHudStaffPlayers,
  HUD_FIND_MIN_CHARS,
  hudCountLabel,
  hudReportContextLine,
  HUD_REVOKE_REASON_MAX_CHARS,
  HUD_REVOKE_REASON_MIN_CHARS,
  setHudStaffBeta,
  setHudStaffRevoked,
  type HudStaffBetaRow,
  type HudStaffPlayer,
  type HudStaffReport,
  type HudStaffRevokedRow,
} from '../../services/playerHud/hudRolloutService';

type Load<T> =
  | { phase: 'loading' }
  | { phase: 'ready'; value: T }
  | { phase: 'failed'; message: string };

const when = (iso: string | null): string => {
  if (!iso) return '';
  const at = new Date(iso);
  return Number.isNaN(at.getTime())
    ? ''
    : at.toLocaleString('en-US', {
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
      });
};

function ReportScreenshot({ reportId }: { reportId: string }) {
  const [image, setImage] = useState<Load<string> | null>(null);
  const read = async () => {
    setImage({ phase: 'loading' });
    const result = await fetchHudReportImage(reportId);
    setImage(
      result.ok
        ? { phase: 'ready', value: result.value }
        : { phase: 'failed', message: result.message }
    );
  };
  return (
    <div>
      {image?.phase === 'ready' && (
        <img
          className="hud-desk__screenshot"
          alt="Screenshot Attached To This HUD Report"
          src={image.value}
          onError={() =>
            setImage({ phase: 'failed', message: 'This Screenshot Could Not Be Displayed' })
          }
        />
      )}
      {image?.phase === 'failed' && <p role="alert">{image.message}</p>}
      <button
        type="button"
        disabled={image?.phase === 'loading'}
        onClick={() => (image?.phase === 'ready' ? setImage(null) : void read())}
      >
        {image?.phase === 'ready'
          ? 'Hide Screenshot'
          : image?.phase === 'loading'
            ? 'Loading Screenshot'
            : 'View Screenshot'}
      </button>
    </div>
  );
}

export default function HudStaffDeskPage() {
  const toast = useOptionalToast();
  const [overview, setOverview] = useState<
    Load<{ beta: HudStaffBetaRow[]; revoked: HudStaffRevokedRow[] }>
  >({ phase: 'loading' });
  const [reports, setReports] = useState<Load<HudStaffReport[]>>({ phase: 'loading' });
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<Load<HudStaffPlayer[]> | null>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [status, setStatus] = useState<{ text: string; error: boolean } | null>(null);

  const loadOverview = useCallback(async () => {
    const answer = await fetchHudStaffOverview();
    setOverview(
      answer.ok
        ? { phase: 'ready', value: answer.value }
        : { phase: 'failed', message: answer.message }
    );
  }, []);
  const loadReports = useCallback(async () => {
    const answer = await fetchHudStaffReports(50);
    setReports(
      answer.ok
        ? { phase: 'ready', value: answer.value }
        : { phase: 'failed', message: answer.message }
    );
  }, []);

  useEffect(() => {
    void loadOverview();
    void loadReports();
  }, [loadOverview, loadReports]);

  const betaIds = useMemo(
    () => new Set(overview.phase === 'ready' ? overview.value.beta.map((r) => r.userId) : []),
    [overview]
  );
  const revokedIds = useMemo(
    () => new Set(overview.phase === 'ready' ? overview.value.revoked.map((r) => r.userId) : []),
    [overview]
  );

  const say = (text: string, error: boolean) => {
    setStatus({ text, error });
    if (error) toast?.error(text);
    else toast?.success(text);
  };

  const onSearch = async (event: FormEvent) => {
    event.preventDefault();
    const q = query.trim();
    if (q.length < HUD_FIND_MIN_CHARS) {
      setFound({ phase: 'failed', message: 'Type At Least Two Letters' });
      return;
    }
    setFound({ phase: 'loading' });
    const answer = await findHudStaffPlayers(q);
    setFound(
      answer.ok
        ? { phase: 'ready', value: answer.value }
        : { phase: 'failed', message: answer.message }
    );
  };

  const changeBeta = async (player: { userId: string; username: string }, on: boolean) => {
    if (busy) return;
    setBusy(`beta:${player.userId}`);
    const answer = await setHudStaffBeta(player.userId, on);
    setBusy(null);
    if (answer.ok) {
      say(on ? `${player.username} Added To Beta` : `${player.username} Removed From Beta`, false);
      await loadOverview();
    } else {
      say(`Not Changed. ${answer.message}`, true);
    }
  };

  const changeRevoked = async (player: { userId: string; username: string }, revoked: boolean) => {
    if (busy) return;
    if (revoked && reason.trim().length < HUD_REVOKE_REASON_MIN_CHARS) {
      say('Write A Short Reason Before Removing The HUD', true);
      return;
    }
    setBusy(`revoke:${player.userId}`);
    const answer = await setHudStaffRevoked(player.userId, revoked, reason);
    setBusy(null);
    if (answer.ok) {
      say(
        revoked ? `HUD Removed For ${player.username}` : `HUD Restored For ${player.username}`,
        false
      );
      if (revoked) setReason('');
      await loadOverview();
    } else {
      say(`Not Changed. ${answer.message}`, true);
    }
  };

  const betaCount = overview.phase === 'ready' ? overview.value.beta.length : null;
  const revokedCount = overview.phase === 'ready' ? overview.value.revoked.length : null;
  const reportCount = reports.phase === 'ready' ? reports.value.length : null;
  const figure = (n: number | null) => (n === null ? '--' : n.toLocaleString('en-US'));

  const playerKeys = (player: { userId: string; username: string }) => {
    const inBeta = betaIds.has(player.userId);
    const removed = revokedIds.has(player.userId);
    const disabled = busy !== null || overview.phase !== 'ready';
    return (
      <div className="arena-switch arena-ops-keys">
        <button
          type="button"
          aria-pressed={inBeta}
          disabled={disabled}
          onClick={() => void changeBeta(player, !inBeta)}
        >
          {inBeta ? 'Remove From Beta' : 'Add To Beta'}
        </button>
        <button
          type="button"
          aria-pressed={removed}
          disabled={disabled}
          onClick={() => void changeRevoked(player, !removed)}
        >
          {removed ? 'Restore HUD' : 'Remove HUD'}
        </button>
      </div>
    );
  };

  return (
    <div className="arena-workspace hud-desk">
      <ArenaWorkspaceHeader
        area="control"
        title="Smarter HUD Desk"
        context="Platform Staff"
        subtitle="Beta List, Removals And Problem Reports"
        summary="Choose Who Has The Smarter HUD While It Is Introduced, Remove It From A Player With A Reason, And Read What Players Report From The Table. Every Change Is Recorded Under Your Name."
      />

      <ArenaReadings
        label="Smarter HUD Rollout"
        busy={overview.phase === 'loading'}
        readings={[
          { id: 'beta', label: 'In Beta', value: figure(betaCount), tone: 'live' },
          { id: 'removed', label: 'HUD Removed', value: figure(revokedCount) },
          { id: 'reports', label: 'Reports', value: figure(reportCount) },
        ]}
      />

      {status && (
        <p
          className={status.error ? 'hud-desk__status hud-desk__status--error' : 'hud-desk__status'}
          role={status.error ? 'alert' : 'status'}
        >
          {status.text}
        </p>
      )}

      <section className="arena-case arena-ops-case" aria-labelledby="hud-desk-find">
        <h2 id="hud-desk-find" className="arena-section-title">
          Find A Player
          <small>Staff Only</small>
        </h2>
        <form className="hud-desk__find" onSubmit={(event) => void onSearch(event)}>
          <input
            className="arena-ops-well hud-desk__field"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Arena Name Or Username"
            aria-label="Player"
            autoComplete="off"
          />
          <div className="arena-switch arena-ops-keys arena-ops-primary">
            <button type="submit" disabled={found?.phase === 'loading'}>
              Find
            </button>
          </div>
        </form>
        <label className="hud-desk__label">
          Reason For Removing The HUD (Kept In The Audit)
          <input
            className="arena-ops-well hud-desk__field"
            value={reason}
            maxLength={HUD_REVOKE_REASON_MAX_CHARS}
            onChange={(event) => setReason(event.target.value)}
            placeholder="A Short Reason"
          />
        </label>
        {found?.phase === 'loading' && <ArenaState tone="loading" title="Searching" />}
        {found?.phase === 'failed' && <ArenaState tone="error" title={found.message} />}
        {found?.phase === 'ready' && found.value.length === 0 && (
          <ArenaState tone="empty" title="No Player Found" />
        )}
        {found?.phase === 'ready' && found.value.length > 0 && (
          <ul className="hud-desk__rows" aria-label="Players Found">
            {found.value.map((player) => (
              <li key={player.userId} className="arena-ledger-row hud-desk__row">
                <span className="hud-desk__name">{player.username}</span>
                <span className="hud-desk__meta">
                  {[
                    betaIds.has(player.userId) ? 'In Beta' : 'Not In Beta',
                    revokedIds.has(player.userId) ? 'HUD Removed' : '',
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
                {playerKeys(player)}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="arena-case arena-ops-case" aria-labelledby="hud-desk-beta">
        <h2 id="hud-desk-beta" className="arena-section-title">
          Beta List
          <small>{hudCountLabel(betaCount, 'Player', 'Players')}</small>
        </h2>
        {overview.phase === 'loading' && (
          <ArenaState tone="loading" title="Reading The Beta List" />
        )}
        {overview.phase === 'failed' && (
          <ArenaState
            tone="error"
            title="Could Not Read The Beta List"
            message={overview.message}
            actions={
              <button type="button" onClick={() => void loadOverview()}>
                Try Again
              </button>
            }
          />
        )}
        {overview.phase === 'ready' && overview.value.beta.length === 0 && (
          <ArenaState tone="empty" title="Nobody Is In The Beta" />
        )}
        {overview.phase === 'ready' && overview.value.beta.length > 0 && (
          <ul className="hud-desk__rows" aria-label="Beta List">
            {overview.value.beta.map((row) => (
              <li key={row.userId} className="arena-ledger-row hud-desk__row">
                <span className="hud-desk__name">{row.username}</span>
                <span className="hud-desk__meta">
                  {row.addedAt ? `Added ${when(row.addedAt)}` : 'In Beta'}
                </span>
                <div className="arena-switch arena-ops-keys">
                  <button
                    type="button"
                    disabled={busy !== null}
                    onClick={() => void changeBeta(row, false)}
                  >
                    Remove From Beta
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="arena-case arena-ops-case" aria-labelledby="hud-desk-removed">
        <h2 id="hud-desk-removed" className="arena-section-title">
          HUD Removed
          <small>{hudCountLabel(revokedCount, 'Player', 'Players')}</small>
        </h2>
        {overview.phase === 'ready' && overview.value.revoked.length === 0 && (
          <ArenaState tone="empty" title="No Player Has Had The HUD Removed" />
        )}
        {overview.phase === 'ready' && overview.value.revoked.length > 0 && (
          <ul className="hud-desk__rows" aria-label="HUD Removed">
            {overview.value.revoked.map((row) => (
              <li key={row.userId} className="arena-ledger-row hud-desk__row">
                <span className="hud-desk__name">{row.username}</span>
                <span className="hud-desk__meta">
                  {[row.revokedAt ? `Removed ${when(row.revokedAt)}` : 'Removed', row.reason]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
                <div className="arena-switch arena-ops-keys">
                  <button
                    type="button"
                    disabled={busy !== null}
                    onClick={() => void changeRevoked(row, false)}
                  >
                    Restore HUD
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="arena-case arena-ops-case" aria-labelledby="hud-desk-reports">
        <h2 id="hud-desk-reports" className="arena-section-title">
          Problem Reports
          <small>Latest 50</small>
        </h2>
        {reports.phase === 'loading' && <ArenaState tone="loading" title="Reading Reports" />}
        {reports.phase === 'failed' && (
          <ArenaState
            tone="error"
            title="Could Not Read The Reports"
            message={reports.message}
            actions={
              <button type="button" onClick={() => void loadReports()}>
                Try Again
              </button>
            }
          />
        )}
        {reports.phase === 'ready' && reports.value.length === 0 && (
          <ArenaState tone="empty" title="No Reports Yet" />
        )}
        {reports.phase === 'ready' && reports.value.length > 0 && (
          <ul className="hud-desk__rows" aria-label="Problem Reports">
            {reports.value.map((report) => (
              <li
                key={report.id}
                className="arena-ledger-row hud-desk__row"
                data-testid="hud-report"
              >
                <span className="hud-desk__name">{report.username}</span>
                <span className="hud-desk__meta">
                  {[
                    when(report.createdAt),
                    report.handNumber !== null
                      ? `Hand ${report.handNumber.toLocaleString('en-US')}`
                      : '',
                    report.tableId ? `Table ${report.tableId.slice(0, 8)}` : '',
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
                <p className="hud-desk__message">{report.message}</p>
                {report.hasScreenshot && <ReportScreenshot reportId={report.id} />}
                {hudReportContextLine(report.context) && (
                  <span className="hud-desk__meta">{hudReportContextLine(report.context)}</span>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
