# 2026-12-08: every cleanup deletes through a guard, and scheduled git maintenance runs again

Lane: ci-and-agent-tooling (operations Mac).

## 1. A cleanup deleted the folder the agents' terminal ran from

**What broke.** On 2026-12-07 a disk cleanup on the operations Mac removed 715
of the 744 top-level folders under
`/Volumes/SmarterWork/agent-work/extreme-capacity` (inventory
`~/.smarter-poker/logs/disk-inventory-20261207.txt` against the folder today).
One of them, `cpu-memory-01a1d7f0`, held `source/index.mjs`, and
`~/.config/counselors-mcp-server/index.mjs` was a symlink to it (kept as
`index.mjs.dead-symlink-20261208`). The Counselors terminal, the agents' only
route to the Mac, failed until it was repaired on 2026-12-08.

**Which tool.** Read from the evidence: the scheduled janitor
(`com.smarterpoker.agent-tree-janitor` -> `~/bin/ca-tree-janitor-run` ->
`scripts/agent-tree-janitor.sh`) logs every folder it frees or prunes, and its
log (`~/Library/Logs/ca-tree-janitor.log`, runs 2026-12-07 16:30 and 2026-12-08
04:30) never names `cpu-memory-01a1d7f0`; it only removes build folders inside
registered worktrees and worktrees through git. No script on the Mac or in the
repositories produced or reads the `disk-libraries-*-20261207` files. The
deletion was an ad-hoc agent cleanup with no reusable tool, which decided
"safe" from age and size. The janitor makes the same kind of decision ("idle"
= no file changed for three days, which is exactly how a folder a service runs
from looks), so it had the same defect waiting.

**Fix.** `operations/ops-mac/guarded-delete.py` is the one way a cleanup deletes
a folder. It refuses, and logs each reason, when a symlink in the user's
config/bin/LaunchAgents/home dotfolders points into the folder, a LaunchAgent or
LaunchDaemon names it in Program/ProgramArguments/WorkingDirectory/
StandardOutPath/StandardErrorPath, a running process has its cwd or an open file
inside it (one `lsof -Fpcfn` listing per call, `/proc` on Linux; pid and
executable name only, never a command line), or a git worktree registration
points into it. A check it cannot run refuses. `scripts/agent-tree-janitor.sh`
sends all its build folders through it in one call and removes an abandoned
tree only after `--check --allow-worktree`; `scripts/prune-stale-worktrees.sh`
asks about every tree it would remove in one `--check` call and removes only
the CLEAR ones. Without the helper both remove nothing.
`operations/ops-mac/ca-tree-janitor-run` (now tracked; installed to `~/bin`)
extracts the helper beside the janitor and refuses a main without it. The rule
is in `operations/ops-mac/README.md` and `~/Documents/MAC-STORAGE.md`.

**Pinned.** `tests/every-cleanup-deletes-through-the-guard.law.test.ts`:
fixture folders (plain, symlinked, LaunchAgent-referenced, process cwd, open
file, registered worktree) prove only the plain one is deleted, every refusal
is named and logged, and the real pruner keeps a tree a process is in while
removing the idle one. Against the old code all ten cases fail (the old pruner
removes the busy tree).

## 2. Scheduled git maintenance failed on every run

**What broke.** "Git Maintenance Not Keeping Up" fired every day for
Smarter-Poker-Club-Arena (1,707 pack files), club-arena (4,466) and
Smarter-Poker-World-Hub (2,522). `launchctl print` showed
`org.git-scm.git.hourly` with 29 runs, every one exit 1; daily likewise.

**Why.** Those plists (written by `git maintenance start`) start the git binary
itself. Under launchd macOS privacy protection refuses that binary
`~/Documents`: a probe LaunchAgent with the identical ProgramArguments printed
`fatal: Unable to read current working directory: Operation not permitted` once
per repository. The same command started by `/bin/bash` (the program of the
hourly guard, which reads those folders fine) succeeds: run by hand it took
club-arena from 4,466 to 60 packs and World Hub from 2,522 to 1,758.

**Fix.** The three jobs now run `operations/ops-mac/git-maintenance-run.sh
<schedule>` with `/bin/bash`. The runner is single-instance (an atomic lock
directory with the holder's pid; a dead holder is taken over), bounds every
repository itself (REPO_TIMEOUT 1,500 s; the git run is its own process group
and the whole group is stopped at the limit), skips a repository that is not
there, raises launchd's 256 soft open-file limit, and forces
`core.fsmonitor=false`. `operations/ops-mac/install-mac-housekeeping.sh`
installs it (also called by `setup.sh`).

**The 95 idle git processes.** They were not maintenance. Each was a
`git fsmonitor--daemon` holding one club-arena worktree's
`fsmonitor--daemon.ipc` (95 different worktrees), all in one process group
(87057) started 2026-12-07 17:11-17:14 Chicago by a single agent terminal
command, then orphaned to launchd. `core.fsmonitor` had been enabled in the
shared clone around 2026-11-28 (240 worktrees carry a `fsmonitor--daemon`
folder from Nov 28 to Dec 3); with it on, any git command in any worktree
starts a daemon that never exits, and a daemon started from an agent shell
outlives the shell. The shared clone's config now says `false`, so no client
uses them. The janitor, the pruner, the janitor runner and the maintenance
runner now force it off for every git command they run, and the law refuses
any tool of ours that turns it on.

**Pinned.** `tests/scheduled-git-maintenance-runs-and-ends.law.test.ts`:
fsmonitor off, missing repo skipped, failure reported, a hung repository and
its grandchild stopped at the limit, one instance, a real repository
maintained, the three plists start `/bin/bash` with the runner, and no tool
enables fsmonitor. Against the old code all twelve cases fail.

## How to find this class again

If a scheduled job "runs" but its effect never appears, read its exit code
(`launchctl print`) and run its exact ProgramArguments under a throwaway
LaunchAgent with a log path: launchd's environment (privacy protection, a 256
soft file limit, a bare PATH) is not your terminal's. If a delete is proposed
because something is old or large, ask the guard first.
