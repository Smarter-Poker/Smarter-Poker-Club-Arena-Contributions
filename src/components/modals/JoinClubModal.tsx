import { compactChips } from '../../utils/format';
/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  JOIN A CLUB - on the spade console (#ClubArenaConsole)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * This was a two-panel sheet: a bevelled art bay on the left with the vault
 * emblem and a blue scan line sweeping over it, and on the right a Rajdhani
 * title, a rounded code well with a 2px cyan focus ring, two bordered import
 * chips, a bordered preview card and a `linear-gradient(#087bb2, #04557f)`
 * button locked to the bottom. Every one of those was CSS pretending to be a
 * control, and the emblem was an icon stuck on top of a frame rather than one
 * built into it.
 *
 * It is now Dan's approved spade master, cut into head / rails / foot by
 * SpadeConsole: JOIN A CLUB engraved in the header well, the lookup state in
 * the well's painted pill slot, the code field a groove cut into the glass,
 * PASTE INVITATION and SCAN QR IMAGE as lit words, the verified club printed
 * as label/value rows separated by engraved rules, and the two doors on the
 * painted plates in the foot - CLOSE on steel, the join on the blue glass.
 * The crest at the top is the master's own; nothing is stuck on it.
 *
 * The full-page shape is unchanged and is a contract
 * (tests/club-entry-redesign-regression.test.ts): 100dvh, a body that scrolls
 * on its own, and a footer locked above the home indicator - which now carries
 * the live status line, so a lookup result can never scroll out of sight.
 *
 * Nothing about the flow changed. The preview sequence guard, the verified
 * identifier ref, the debounce, the paste and QR paths, the pending-request
 * resume on `online`, the re-entry guard on join, the focus trap, the Escape
 * owner and every reportError below are the ones that were here.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ClubJoinService,
  type ClubJoinPreview,
  type JoinInvitation,
  type ClubJoinResult,
} from '../../services/ClubJoinService';
import { readPendingInviteCode } from '../../services/ClubInviteService';
import haptic from '../../services/HapticService';
import { useToast } from '../common/Toast';
import { useIsMounted } from '../../hooks/useIsMounted';
import { useFocusTrap } from '../../hooks/useFocusTrap';
import { useDialogEscape } from '../../hooks/useDialogEscape';
import { decodeClubInviteQr } from '../../utils/decodeClubInviteQr';
import { reportError } from '../../utils/errorReporter';
import { ClubEntryTrustService } from '../../services/ClubEntryTrustService';
import { titleCase } from '../../utils/titleCase';
import { SpadeConsole, type ConsoleInk } from '../console/SpadeConsole';
import styles from './JoinClubModal.module.css';

interface JoinClubModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess?: (clubId: string) => void;
  initialCode?: string;
  initialRef?: string;
}

export default function JoinClubModal({
  isOpen,
  onClose,
  onSuccess,
  initialCode,
  initialRef,
}: JoinClubModalProps) {
  const navigate = useNavigate();
  const toast = useToast();
  const isMounted = useIsMounted();
  const trapRef = useFocusTrap(isOpen);
  const [clubCode, setClubCode] = useState('');
  const [referralCode, setReferralCode] = useState<string | null>(null);
  const [invite, setInvite] = useState<JoinInvitation | null>(null);
  const [preview, setPreview] = useState<ClubJoinPreview | null>(null);
  const [isPreviewing, setIsPreviewing] = useState(false);
  const [isJoining, setIsJoining] = useState(false);
  const [isCancelling, setIsCancelling] = useState(false);
  const [isScanning, setIsScanning] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const qrInputRef = useRef<HTMLInputElement>(null);
  const previewSequenceRef = useRef(0);
  const verifiedIdentifierRef = useRef<string | null>(null);
  const joiningRef = useRef(false);
  const cancellingRef = useRef(false);
  const scanningRef = useRef(false);
  const isBusy = isJoining || isCancelling || isScanning;
  const isBusyRef = useRef(isBusy);
  isBusyRef.current = isBusy;
  const isBusyNow = useCallback(
    () => joiningRef.current || cancellingRef.current || scanningRef.current || isBusyRef.current,
    []
  );

  const loadPreview = useCallback(
    async (identifier: string, invitation: JoinInvitation | null = null) => {
      const normalized = identifier.trim();
      if (!ClubJoinService.isValidIdentifier(normalized)) return;
      const sequence = ++previewSequenceRef.current;
      verifiedIdentifierRef.current = null;
      setPreview(null);
      setIsPreviewing(true);
      setStatusMessage(null);
      try {
        const result = invitation
          ? await ClubJoinService.previewInvite(invitation)
          : await ClubJoinService.preview(normalized);
        if (!isMounted.current || sequence !== previewSequenceRef.current) return;
        setPreview(result.found ? result : null);
        verifiedIdentifierRef.current = result.found ? normalized : null;
        if (!result.found) setStatusMessage('No Club Was Found For That Code.');
      } catch (error) {
        if (!isMounted.current || sequence !== previewSequenceRef.current) return;
        reportError(error, 'JoinClubModal.Preview');
        setPreview(null);
        setStatusMessage(error instanceof Error ? error.message : 'Could Not Look Up That Code.');
      } finally {
        if (isMounted.current && sequence === previewSequenceRef.current) setIsPreviewing(false);
      }
    },
    [isMounted]
  );

  useEffect(() => {
    if (!isOpen) return;
    ClubEntryTrustService.track('join', 'opened', { outcome: 'viewed' });
    const code =
      initialCode && ClubJoinService.isValidIdentifier(initialCode) ? initialCode.trim() : '';
    setClubCode(code);
    setInvite(null);
    setIsPreviewing(false);
    setReferralCode(initialRef?.trim() || null);
    setPreview(null);
    verifiedIdentifierRef.current = null;
    setStatusMessage(null);
    setIsJoining(false);
    setIsCancelling(false);
    const focusTimer = window.setTimeout(() => inputRef.current?.focus(), 100);
    if (code) loadPreview(code);

    const resume = () => {
      ClubJoinService.resumePending()
        .then((result) => {
          if (isMounted.current && result) handleJoinResult(result);
        })
        .catch((error) => reportError(error, 'JoinClubModal.ResumePending'));
    };
    resume();
    window.addEventListener('online', resume);
    return () => {
      previewSequenceRef.current += 1;
      window.clearTimeout(focusTimer);
      window.removeEventListener('online', resume);
    };
    // handleJoinResult reads stable component callbacks and only runs after a
    // persisted request returns; re-registering for every render is harmful.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, initialCode, initialRef, loadPreview]);

  useEffect(() => {
    if (!isOpen || !ClubJoinService.isValidIdentifier(clubCode)) {
      setPreview(null);
      verifiedIdentifierRef.current = null;
      return;
    }
    const timer = window.setTimeout(() => loadPreview(clubCode, invite), 400);
    return () => window.clearTimeout(timer);
  }, [clubCode, invite, isOpen, loadPreview]);

  const handleJoinResult = (result: ClubJoinResult) => {
    if (!result.success) {
      setStatusMessage(result.error || 'This Club Could Not Be Joined.');
      return;
    }
    const club = result.club;
    if (!club) return;
    setPreview((current) => (current ? { ...current, membership_status: result.status } : current));
    if (result.status === 'pending') {
      toast.success(titleCase(`Request sent to ${club.name}. You can track or cancel it here.`));
      setStatusMessage('Application Pending Owner Approval.');
      return;
    }
    if (result.status !== 'already_member') toast.success(titleCase(`Welcome to ${club.name}!`));
    if (onSuccess) {
      onSuccess(club.id);
    } else {
      onClose();
      navigate(`/clubs/${club.slug || club.id}`);
    }
  };

  const handleJoin = async () => {
    if (isJoining) return;
    if (isBusyNow()) return;
    haptic.medium();
    if (!preview?.id || verifiedIdentifierRef.current !== clubCode.trim()) {
      toast.error('Look up and confirm the club before joining.');
      return;
    }
    if (!invite && preview.membership_status && preview.membership_status !== 'pending') {
      if (onSuccess) {
        onSuccess(preview.id);
      } else {
        onClose();
        navigate(`/clubs/${preview.slug || preview.id}`);
      }
      return;
    }
    joiningRef.current = true;
    setIsJoining(true);
    setStatusMessage(null);
    try {
      if (invite && !preview.invite) throw new Error('Verify This Invitation Again.');
      const result = await ClubJoinService.join(
        preview.invite
          ? { identifier: preview.id, invite: preview.invite }
          : { identifier: clubCode, referralCode }
      );
      if (!isMounted.current) return;
      handleJoinResult(result);
    } catch (error) {
      reportError(error, 'JoinClubModal.Join');
      if (isMounted.current) {
        const message = navigator.onLine
          ? error instanceof Error
            ? error.message
            : 'Could not join this club.'
          : 'You are offline. This join is saved and will retry when you reconnect.';
        setStatusMessage(message);
        toast.error(message);
      }
    } finally {
      joiningRef.current = false;
      if (isMounted.current) setIsJoining(false);
    }
  };

  const consumeInput = (value: string) => {
    const parsed = ClubJoinService.parseInput(value);
    previewSequenceRef.current += 1;
    verifiedIdentifierRef.current = null;
    setPreview(null);
    setIsPreviewing(false);
    if (!parsed) {
      setClubCode('');
      setReferralCode(null);
      setInvite(null);
      setStatusMessage('Paste A 5-6 Digit Code Or A Valid Club Arena Invite Link.');
      return false;
    }
    if ('inviteCode' in parsed) {
      const pending = readPendingInviteCode();
      setClubCode(parsed.inviteCode);
      setReferralCode(null);
      setInvite({
        code: parsed.inviteCode,
        firstSeen: pending?.code === parsed.inviteCode ? pending.firstSeen : Date.now(),
      });
    } else {
      setInvite(null);
      setClubCode(parsed.identifier);
      setReferralCode(parsed.referralCode);
      // Pasting the displayed identifier again does not restart the debounce.
      if (clubCode === parsed.identifier && !invite) void loadPreview(parsed.identifier);
    }
    setStatusMessage('Invitation Detected. Confirm The Club Below.');
    return true;
  };

  const pasteFromClipboard = async () => {
    if (isBusyNow()) return;
    try {
      const sequence = previewSequenceRef.current;
      const text = await navigator.clipboard.readText();
      if (!isMounted.current || sequence !== previewSequenceRef.current) return;
      consumeInput(text);
    } catch (error) {
      reportError(error, 'JoinClubModal.Clipboard');
      if (isMounted.current) {
        setStatusMessage('Clipboard Access Was Blocked. Paste Directly Into The Code Field.');
      }
    }
  };

  const scanQrImage = async (file: File) => {
    if (isBusyNow()) return;
    scanningRef.current = true;
    setIsScanning(true);
    try {
      const value = await decodeClubInviteQr(file);
      if (!isMounted.current) return;
      if (!consumeInput(value || '')) {
        throw new Error('No Club Arena invite was found in that QR image.');
      }
      ClubEntryTrustService.track('join', 'qr_imported', { outcome: 'succeeded' });
    } catch (error) {
      if (isMounted.current) {
        consumeInput('');
        setStatusMessage(error instanceof Error ? error.message : 'Could Not Read That QR Image.');
      }
    } finally {
      scanningRef.current = false;
      if (isMounted.current) setIsScanning(false);
      if (qrInputRef.current) qrInputRef.current.value = '';
    }
  };

  const cancelPending = async () => {
    const targetClubId = preview?.id;
    if (!targetClubId || isBusyNow()) return;
    cancellingRef.current = true;
    setIsCancelling(true);
    try {
      const cancelled = await ClubJoinService.cancelRequest(targetClubId);
      if (!isMounted.current) return;
      if (cancelled) {
        setPreview((current) =>
          current && current.id === targetClubId ? { ...current, membership_status: null } : current
        );
        setStatusMessage('Join Request Cancelled.');
      }
    } catch (error) {
      if (isMounted.current) {
        setStatusMessage(error instanceof Error ? error.message : 'Could Not Cancel The Request.');
      }
    } finally {
      cancellingRef.current = false;
      if (isMounted.current) setIsCancelling(false);
    }
  };

  const safeClose = useCallback(() => {
    if (!isBusyNow()) onClose();
  }, [isBusyNow, onClose]);

  useDialogEscape(isOpen, safeClose, isBusy);

  if (!isOpen) return null;

  /* The word in the header's painted pill slot: where the lookup has got to. */
  const pill = isPreviewing
    ? 'Checking'
    : preview?.membership_status === 'pending'
      ? 'Pending'
      : preview
        ? 'Verified'
        : 'Code';
  const pillInk: ConsoleInk =
    preview?.membership_status === 'pending' ? 'gold' : preview ? 'green' : 'muted';

  /* Two literal branches rather than one clever ternary: the plate label is
     what a test reads, and `Confirm Join <club>` is pinned by name. */
  const primaryPlate =
    preview?.membership_status === 'pending' && !invite
      ? {
          label: isCancelling ? 'Cancelling...' : 'Cancel Pending Request',
          ink: 'red' as const,
          onClick: cancelPending,
          disabled: isBusy,
        }
      : {
          label: isJoining
            ? 'Securing Access'
            : !invite && preview?.membership_status && preview.membership_status !== 'pending'
              ? 'Enter Club'
              : preview
                ? `Confirm Join ${titleCase(preview.name)}`
                : 'Verify A Club Code',
          ink: 'white' as const,
          onClick: handleJoin,
          disabled: isBusy || !preview?.id,
        };

  return (
    <div className={styles.overlay} onClick={safeClose}>
      <div
        ref={trapRef}
        className={styles.modalContainer}
        role="dialog"
        aria-modal="true"
        aria-labelledby="join-club-title"
        onClick={(event) => event.stopPropagation()}
      >
        <div className={styles.scrollBody}>
          <SpadeConsole
            onClose={isBusy ? undefined : safeClose}
            as="div"
            className={styles.console}
            eyebrow="Club Access"
            title="Join A Club"
            titleId="join-club-title"
            pill={pill}
            pillInk={pillInk}
            plates={{
              secondary: { label: 'Close', onClick: safeClose, disabled: isBusy },
              primary: primaryPlate,
            }}
          >
            <p className={`sc-copy sc-copy--center ${styles.copy}`}>
              Enter A Code, Paste An Invitation, Or Upload A QR Screenshot. You Will Confirm The
              Club Before Anything Changes.
            </p>

            {/* A groove cut into the glass, not a bordered well. */}
            <div className={styles.field}>
              <label htmlFor="join-club-code" className={`sc-label sc-ink--blue ${styles.label}`}>
                Club Code
              </label>
              <input
                id="join-club-code"
                ref={inputRef}
                type="tel"
                inputMode="numeric"
                pattern="[0-9]{5,6}"
                maxLength={6}
                placeholder="48291"
                className={styles.codeInput}
                value={clubCode}
                disabled={isBusy}
                onPaste={(event) => {
                  const pasted = event.clipboardData.getData('text');
                  event.preventDefault();
                  consumeInput(pasted);
                }}
                onChange={(event) => {
                  previewSequenceRef.current += 1;
                  verifiedIdentifierRef.current = null;
                  setPreview(null);
                  setInvite(null);
                  setIsPreviewing(false);
                  setClubCode(event.target.value.replace(/\D/g, ''));
                  setReferralCode(null);
                  setStatusMessage(null);
                }}
                onKeyDown={(event) =>
                  event.key === 'Enter' && (preview ? handleJoin() : loadPreview(clubCode, invite))
                }
              />
            </div>

            {/* The two imports are lit words on the glass. The foot paints
                BOTH plates and they are already spoken for, so a third and
                fourth plate cannot exist here. */}
            <div className={styles.wordRail}>
              <button
                type="button"
                className={`${styles.word} sc-ink--blue`}
                onClick={pasteFromClipboard}
                disabled={isBusy}
              >
                Paste Invitation
              </button>
              <button
                type="button"
                className={`${styles.word} ${isScanning ? 'sc-ink--muted' : 'sc-ink--blue'}`}
                onClick={() => qrInputRef.current?.click()}
                disabled={isBusy}
              >
                {isScanning ? 'Scanning' : 'Scan QR Image'}
              </button>
              <input
                ref={qrInputRef}
                type="file"
                accept="image/*"
                className={styles.hiddenInput}
                onChange={(event) => event.target.files?.[0] && scanQrImage(event.target.files[0])}
              />
            </div>

            {preview && (
              <section className={styles.preview} aria-label="Club Confirmation">
                <h3 className={`${styles.previewName} sc-ink--silver`}>
                  {titleCase(preview.name)}
                </h3>
                <dl className={styles.facts}>
                  <div className={styles.fact}>
                    <dt className={`sc-label sc-ink--blue ${styles.factLabel}`}>Membership</dt>
                    <dd className={`${styles.factValue} sc-ink--silver`}>
                      {preview.requires_approval ? 'Approval Required' : 'Open Membership'}
                    </dd>
                  </div>
                  <div className={styles.fact}>
                    <dt className={`sc-label sc-ink--blue ${styles.factLabel}`}>Members</dt>
                    <dd className={`${styles.factValue} sc-ink--silver`}>
                      {preview.member_display_total === undefined
                        ? compactChips(preview.member_count)
                        : (preview.member_display_total?.toLocaleString() ?? '…')}
                    </dd>
                  </div>
                  {preview.active_display_total != null && (
                    <div className={styles.fact}>
                      <dt className={`sc-label sc-ink--blue ${styles.factLabel}`}>Active</dt>
                      <dd className={`${styles.factValue} sc-ink--silver`}>
                        {preview.active_display_total.toLocaleString()}
                      </dd>
                    </div>
                  )}
                </dl>
                {preview.description && (
                  <p className={`sc-copy ${styles.copy}`}>{titleCase(preview.description)}</p>
                )}
              </section>
            )}
          </SpadeConsole>
        </div>

        {/* Locked above the home indicator: the lookup result can never scroll
            out of sight, and it is the same strip whether it is a status or
            the standing hint. */}
        <footer className={styles.pageFooter}>
          <p className={`sc-label ${styles.status}`} aria-live="polite">
            {isPreviewing ? (
              <span className="sc-ink--blue">Verifying Club</span>
            ) : statusMessage ? (
              <span className="sc-ink--gold">{titleCase(statusMessage)}</span>
            ) : (
              <span className="sc-ink--muted">A Club Code Is Five Or Six Digits</span>
            )}
          </p>
        </footer>
      </div>
    </div>
  );
}
