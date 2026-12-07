---
legacy-id: P1
group: Process Defects
options: []
guards:
  [server/src/engine/horseDecision/aListedOptionInShadowStageNeverChangesTheActedDecision.test.ts]
kind: process
---

### P1. The shadow stage recorded person=false before checking (PR #12456)

- Symptom: 6 of 24 people-present commit-zone aces calls did not change in the aces shadow (the replay expected all to change); the stage reported "backlog 70,211 person 0".
- Why: the shadow re-decision runs only on an idle worker and is dropped as backlog when a request is pending; both backlog paths recorded person=false BEFORE checking for a person, so people-present skips were invisible; the stage also compared against the fast look only.
- Fix: 2a7944387c58: the person flag on backlog skips and a second-look-moved counter (telemetry only).
- Guard: `server/src/engine/horseDecision/aListedOptionInShadowStageNeverChangesTheActedDecision.test.ts` ("work queued behind the decision: the staged re-decision is dropped, never run in front of it"; "a second look that answers differently from the fast answer the stage compared against is counted"). Revert of the workerRuntime hunk: 2 tests fail.
- Gaps: none.
