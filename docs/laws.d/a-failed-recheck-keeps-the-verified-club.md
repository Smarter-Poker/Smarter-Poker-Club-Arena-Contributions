# tests/a-failed-recheck-keeps-the-verified-club.law.test.tsx

Dan, 2026-11-29 (Player Management "KEEPS RESETTING"): a background re-check of an already verified club and account that cannot be answered (a timeout or an outage after its retries) never sets the ClubWorkspace status to 'error' or unmounts the verified page; it stays marked stale and is asked again when the tab or network returns, only a definite server answer replaces it, and re-checks run one at a time without dropping a signal.
