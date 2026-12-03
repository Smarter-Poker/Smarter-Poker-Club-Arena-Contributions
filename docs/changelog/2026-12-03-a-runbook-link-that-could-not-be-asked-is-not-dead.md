# A runbook link that could not be asked is not a dead link (MonitoringDeployFailed, incident 83b9f2a0)

**Date:** 2026-12-03
**Incident:** `83b9f2a0-475d-46c7-95d0-4bb1e86d5107`, `MonitoringDeployFailed` (4 recurrences)
**Run:** Deploy Monitoring on `c3be1f5d`, 2026-12-02 22:13 UTC, step "Every runbook link leads somewhere"

## What happened

```
RUNBOOK LINKS THAT ANSWER NOTHING (1):
   503   https://github.com/Smarter-Software-PIQ/Smarter-Poker-Club-Arena/blob/main/docs/changelog/2026-11-07-break-start-follow-ups.md
        1 rule(s): alert-rules.yml:TournamentBreakStartedSlow
  This is the first thing read by whoever the page wakes up, and it is a 404.
```

The document exists in this repository. The next three runs were green with no change.

## Root causes (two, both in `scripts/ci/check-runbook-links.mjs`)

1. **The repository was renamed and the matcher was not.** `ownRepoPath()` resolved a link into this repository as a local file only when the owner was `Smarter-Poker`. GitHub renamed the owner to `Smarter-Software-PIQ`, and `TournamentBreakStartedSlow` links through the new owner. That link was fetched over the network from engine-01 instead of being checked as a file. The law `tests/a-runbook-link-leads-somewhere.law.test.ts` skipped it for the same reason, so its file was never checked either.
2. **"Could not answer" was reported as "dead".** Any status `>= 400`, including GitHub's transient 503, was counted as a dead link and printed as "it is a 404". A 5xx, 408, 425 or 429 says nothing about whether the document exists (CLAUDE.md 10.86 rule 1).

## The fix

- `ownRepoPath()` recognises every owner this repository has been published under (`Smarter-Poker`, `Smarter-Software-PIQ`), case-insensitively, for `blob` and `tree` links, ignoring `#anchor` and `?query`. All ten github.com runbook links now resolve as local files, so the check makes no network request for any of them.
- `classifyStatus()` separates `ok` (2xx/3xx), `dead` (other 4xx) and `unknown` (5xx, 408, 425, 429, no status). An `unknown` link is asked again twice, three seconds apart, inside the same step. If it is still unknown, the check exits 2 ("could not tell"), never 1 ("dead") and never 0. The dead-link message no longer claims every failure is a 404.

## Hardening

`tests/a-runbook-link-leads-somewhere.law.test.ts` now also pins:

- a link through the renamed owner resolves to its file, and links to another owner or repository do not;
- no github.com runbook link in `infra/monitoring` is left for the checker to fetch anonymously;
- the three-way status classification, including 503 as `unknown`.

## Sweep

Other hard-coded `Smarter-Poker` URLs in the release scripts build and compare the run URL on both sides of a frozen request record. They never match external input, so the rename does not affect them and they stay as they are.
