# The Backup Certificate Is Read By Its Schema

Date: 2026-12-02 (Chicago). Lane: release custody, owner order 19:34 CST
("the engine cut over didn't happen, make sure the next one doesn't fail").

## What Broke

The 16:00 and 19:00 CST engine cycles on 2026-12-02 kept serving
`7791710922c4`. The Backup host had passed the candidate both times:

| Backup run  | Commit         | Host verdict     | Status written                   |
| ----------- | -------------- | ---------------- | -------------------------------- |
| 46982454325 | `644a1032b74b` | pass, no reasons | `Backup Engine refused: see run` |
| 46982442270 | `644a1032b74b` | pass, no reasons | `Backup Engine refused: see run` |

## Why

The certify step of `backup-engine.yml` captures the whole host session
(`> certificate.out 2>&1`) and took the last line as the certificate
(`tail -1`). #12552, merged 15:16 CST, added `prune_standby_docker_cache` to
`cmd_certify` after the certificate is printed. Its `log` line goes to stderr,
so it became the last line of the session. The reader then parsed
`[2026-12-02T23:41:53Z] disk: post-prune ...` as JSON and answered
`installed migrations: Expecting ',' delimiter: line 1 column 6 (char 5)`; the
step failed and the status step wrote a refusal. Every certification after
15:16 CST would have ended the same way, so no cycle could seal.

## The Fix

1. Host side, #12569 (merged 19:41 CST): `server/standby/standby-engine.sh`
   prunes before it prints the certificate, so the certificate is the last
   line again. Every Backup run on a commit below #12569 still ends in the
   false refusal.
2. Reader side, this change: `backup-engine.yml` takes the last line carrying
   `"schema": "club-arena-standby-certificate/v1"`, wherever it sits. A session
   without one keeps the last-line reading and fails closed as before. A later
   log line can no longer turn a pass into a refusal.

This change touches a release control, so it merges in the post-cycle window
(22:10 to 22:27 CST) and not before the 22:00 CST cutoff: merging earlier
would strand the first certificate #12569 makes possible.

## Hardening

`tests/the-backup-certificate-is-read-by-its-schema.law.test.ts` runs the
step's own two extraction lines against a session with a trailing log line,
with two certificates and with none, and pins that `cmd_certify` ends with the
print and the verdict test.

## For The Next Custodian

When a certify job is red and its log shows `"verdict": "pass"`, the failure
is in the workflow's reading of the session, not in the build. Read the lines
after the certificate first.
