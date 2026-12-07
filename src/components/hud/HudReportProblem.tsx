/**
 * REPORT A HUD PROBLEM (2026-12-06, wave 3 lane B): one text box and Send, inside the player sheet.
 *
 * Only a viewer who can see the HUD reaches it (it lives in the sheet, which renders only for 'vip' or
 * 'trial'). It sends fn_player_hud_report_problem with the table, the hand, the opponent the sheet is open
 * on, and a small context object: the app build, the viewport size, the format and the game. Nothing about
 * who any seat is goes with it; the staff page reads the report beside the table and hand.
 */
import { useId, useState } from 'react';
import './PlayerHud.css';
import { useOptionalToast } from '../common/Toast';
import {
  HUD_REPORT_MAX_CHARS,
  HUD_REPORT_SENT,
  hudReportContext,
  sendHudProblemReport,
} from '../../services/playerHud/hudRolloutService';
import type { PlayerHudFormat } from '../../services/playerHud/playerHudTypes';

export interface HudReportProblemProps {
  tableId: string;
  handNumber: number | null;
  opponentId: string | null;
  format: PlayerHudFormat | null;
  family: string | null;
  onDone: () => void;
}

export function HudReportProblem({
  tableId,
  handNumber,
  opponentId,
  format,
  family,
  onDone,
}: HudReportProblemProps) {
  const toast = useOptionalToast();
  const fieldId = useId();
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ text: string; error: boolean } | null>(null);
  const trimmed = message.trim();

  const send = async () => {
    if (busy || !trimmed) return;
    setBusy(true);
    setStatus(null);
    const answer = await sendHudProblemReport({
      tableId,
      handNumber,
      opponentId,
      message: trimmed,
      context: hudReportContext(format, family),
    });
    setBusy(false);
    if (answer.ok) {
      setMessage('');
      setStatus({ text: HUD_REPORT_SENT, error: false });
      toast?.success(HUD_REPORT_SENT);
    } else {
      const text = `Report Not Sent. ${answer.message}`;
      setStatus({ text, error: true });
      toast?.error(text);
    }
  };

  return (
    <div className="hud-notes hud-report">
      <label className="hud-notes__label" htmlFor={fieldId}>
        What Looks Wrong?
      </label>
      <textarea
        id={fieldId}
        className="hud-notes__text"
        value={message}
        maxLength={HUD_REPORT_MAX_CHARS}
        rows={4}
        placeholder="A Number, A Plate Or Anything Else"
        onChange={(event) => setMessage(event.target.value)}
      />
      <p className="hud-report__count" aria-live="polite">
        {`${message.length.toLocaleString('en-US')} / ${HUD_REPORT_MAX_CHARS.toLocaleString('en-US')}`}
      </p>
      {status && (
        <p className="hud-notes__message" role={status.error ? 'alert' : 'status'}>
          {status.text}
        </p>
      )}
      <div className="hud-keys">
        <button type="button" className="hud-key-button" onClick={onDone} disabled={busy}>
          Back
        </button>
        <button
          type="button"
          className="hud-key-button hud-key-button--primary"
          onClick={() => void send()}
          disabled={busy || !trimmed}
        >
          {busy ? 'Sending' : 'Send'}
        </button>
      </div>
    </div>
  );
}

export default HudReportProblem;
