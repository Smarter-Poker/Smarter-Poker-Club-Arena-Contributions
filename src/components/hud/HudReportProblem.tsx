/**
 * REPORT A HUD PROBLEM (2026-12-06, wave 3 lane B): one text box and Send, inside the player sheet.
 *
 * Only a viewer who can see the HUD reaches it (it lives in the sheet, which renders only for 'vip' or
 * 'trial'). It sends fn_player_hud_report_problem with the table, the hand, the opponent the sheet is open
 * on, and a small context object: the app build, the viewport size, the format and the game. Nothing about
 * who any seat is goes with it; the staff page reads the report beside the table and hand.
 */
import { useId, useRef, useState } from 'react';
import './PlayerHud.css';
import { useOptionalToast } from '../common/Toast';
import {
  HUD_REPORT_MAX_CHARS,
  HUD_REPORT_SENT,
  hudReportContext,
  sendHudProblemReport,
} from '../../services/playerHud/hudRolloutService';
import { uuid } from '../../utils/uuid';
import { prepareHudReportImage } from '../../services/playerHud/hudReportImage';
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
  const [preparing, setPreparing] = useState(false);
  const [preview, setPreview] = useState<string | null>(null);
  const requestId = useRef<string | null>(null);
  const [reportHand, setReportHand] = useState(handNumber);
  const [status, setStatus] = useState<{ text: string; error: boolean } | null>(null);
  const attach = async (file: File) => {
    setPreparing(true);
    setPreview(null);
    setStatus(null);
    requestId.current = null;
    try {
      setPreview(await prepareHudReportImage(file));
    } catch {
      setStatus({
        text: 'Choose A PNG, JPG Or WebP Image Under 8 MB. Crop It To The HUD If Needed.',
        error: true,
      });
    } finally {
      setPreparing(false);
    }
  };
  const trimmed = message.trim();

  const send = async () => {
    if (busy || preparing || !trimmed) return;
    setBusy(true);
    setStatus(null);
    if (preview) requestId.current ??= uuid();
    const answer = await sendHudProblemReport({
      tableId,
      handNumber: reportHand,
      ...(preview &&
        requestId.current && { attachment: { preview, requestId: requestId.current } }),
      opponentId,
      message: trimmed,
      context: hudReportContext(format, family),
    });
    setBusy(false);
    if (answer.ok) {
      setMessage('');
      setReportHand(handNumber);
      setPreview(null);
      requestId.current = null;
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
        disabled={busy}
        onChange={(event) => {
          setMessage(event.target.value);
          requestId.current = null;
        }}
      />
      <p className="hud-report__count" aria-live="polite">
        {`${message.length.toLocaleString('en-US')} / ${HUD_REPORT_MAX_CHARS.toLocaleString('en-US')}`}
      </p>
      <label className="hud-notes__label" htmlFor={`${fieldId}-image`}>
        Attach A Screenshot (Optional)
      </label>
      <input
        id={`${fieldId}-image`}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        disabled={busy || preparing}
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = '';
          if (file) void attach(file);
        }}
      />
      {preparing && <p role="status">Preparing Screenshot</p>}
      {preview && (
        <>
          <img
            className="hud-report__preview"
            src={preview}
            alt="Screenshot To Send To HUD Staff"
          />
          <p>Staff Will See This Image. Crop Out Anything Private Before Sending.</p>
          <button
            type="button"
            className="hud-key-button"
            disabled={busy}
            onClick={() => {
              setPreview(null);
              requestId.current = null;
            }}
          >
            Remove Screenshot
          </button>
        </>
      )}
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
          disabled={busy || preparing || !trimmed}
        >
          {busy ? 'Sending' : 'Send'}
        </button>
      </div>
    </div>
  );
}

export default HudReportProblem;
