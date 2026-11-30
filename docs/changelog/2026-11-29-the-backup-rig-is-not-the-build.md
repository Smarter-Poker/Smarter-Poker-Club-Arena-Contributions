# The Backup Rig Is Not The Build (16:00 Cycle Of 2026-11-29)

**What the owner saw.** "Engine cutover at 4:00 PM CST did not happen: the newest build failed its safety test before the cutoff."

**What happened.** The build was healthy. The Backup rig was broken, by a change to the rig.

| Chicago time | Event                                                                                                                                                                                                                                                           |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 10:12        | `#12405` turns on `BACKUP_COW_SNAPSHOT=1`. From here every fresh restore ends by stopping and starting the copy's database to capture a snapshot, and restarts only the REST service. No certification runs on a fresh copy for the next four and a half hours. |
| 14:17        | The only new build for 16:00 merges (`00d71d349ec6`). Its certification on the old copy is refused: `from_never_dealt` (not explained; not seen again). The copy is marked spent.                                                                               |
| 14:42, 15:03 | Two manual certifications on freshly restored copies. Both refused 14 and 11 seconds after a healthy boot: `Backup fixture identity initialization failed 500`, published as `player_session_unavailable`. The auth service had dead database connections.      |
| 15:30        | Cutoff. Nothing certified. 16:00 keeps serving.                                                                                                                                                                                                                 |
| 15:43        | `#12417` merges: every database dependent restarts with the database; the fixture sign-in retries.                                                                                                                                                              |
| 16:32        | `fabbf766c59b` (which contains the 14:17 build) certifies on a fresh copy with the fixed rig.                                                                                                                                                                   |

**Why nothing caught it.** The snapshot tests used a fake `docker` that accepted any restart, so no test said which services must come back. And the rig is only exercised when a candidate needs it: a rig broken at 10:12 was first found on the one build that had to ship.

**What changed.**

1. `#12417`: the snapshot helpers restart every service on the isolated network except the database and the engine, on success and on every failure path. Tests fail on the old script.
2. `#12425`: before the player witness, the rig asks its auth service a question that reads its database, and repairs itself once if there is no answer. It never refuses by itself. If the witness then fails too, the cause is `rig_auth_unavailable`.
3. This change (`backup-engine.yml`, a release control): a certificate whose only reason is a rehearsal with the cause `rig_auth_unavailable` is published as `error` ("no verdict: rig fault, not this build"), never `failure`. It does not replace a success, it is not a deterministic refusal, so the next run certifies again on a fresh copy, and the owner note reads "the test runner hit an error", not "the build failed".

4. This change too (`backup-engine.yml`, the "is the copy due" step): **a rig change is certified on a fresh copy.** When the newest commit touching `server/standby` or `backup-engine.yml` is newer than the copy's restore time, the copy is restored before certifying, ahead of any standing-success hand-back. With this rule the 10:12 change would have run its own changed restore at about 10:25 and shown the broken sign-in five hours before the 15:30 cutoff. The 04:00 freeze baseline keeps its frozen copy.

**Rule for the next agent.** A change to anything under `server/standby/`, or to `backup-engine.yml`, is not finished when its pull request is green. It is finished when the certification that follows it has passed on the fresh copy the system now restores for it. Read that run before you walk away. If it reports "no verdict: rig fault", the rig is broken and no build can ship until it is fixed.

**Still open.** A rig change that merges when no build is waiting is proven by the next certification, not at once. Certifying the serving build by hand (`workflow_dispatch`, `sha` = the serving commit) closes that gap until the system does it itself.
