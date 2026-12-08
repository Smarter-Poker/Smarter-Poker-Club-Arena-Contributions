# Smarter Poker Operations Services (Ops Mac)

Everything long-running on this Mac runs as a macOS launchd service, never as a
child of a desktop app or an agent shell. On 2026-11-02 at 14:39 Chicago the
Claude desktop app crashed and every watcher it had started died with it.

## Services

| Label                           | What it does                                                                                                                                                                                                                                                                                                                                                               | Schedule                                                |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| com.smarter-poker.install-queue | Shared install queue for every agent: waits for each PR to merge, installs its migration through the protected apply-merged-migration workflow (dry then real, outside :44 to :04 UTC), then proves it: readback (every function in the merged file re-executed in a rolled-back transaction; unchanged = production equals the file) plus the migration's own @live-proof | Always on (KeepAlive; restarted within 30 s if it dies) |
| com.smarter-poker.ops-heartbeat | Reports uptime, disk space, queue health and whether the Claude app runs to smarter_private.record_host_heartbeat('ops-mac-studio', ...). Silence over 15 minutes raises a critical Production Alert; a volume under 5% free warns daily                                                                                                                                   | Every 5 minutes                                         |

## Queue an install (every agent uses this, nothing else)

    ~/.smarter-poker/ops/submit-install.sh <PR number> <migration file name> [required prior version] [owner]

Jobs live in ~/.smarter-poker/install-queue/{pending,running,done,failed}; the
result is appended to the job file. Log: ~/.smarter-poker/logs/install-queue.log.
A job interrupted mid-run resumes first; an install is never replayed once its
version is recorded in supabase_migrations.schema_migrations.

## Reach the solver PCs M1 and M2

    ~/.smarter-poker/ops/solver-host.sh check
    ~/.smarter-poker/ops/solver-host.sh m1|m2 '<command>'
    ~/.smarter-poker/ops/solver-host.sh scp <from> <to>

The agent terminal on this Mac has no macOS Local Network permission, so a
plain ping, nc or ssh to 192.168.0.51 (M1) or 192.168.0.155 (M2) fails with
"No route to host" even while both PCs are up. That false "down" stalled the
R8 solver round on 2026-11-08 for about 11 hours. This helper connects through
`sudo -n ssh` (root is exempt from the check) with the dedicated controller key
and the pinned host keys; its `check` answer is the only valid reachability
reading. Only the solver-round single writer named in HORSE-LANES-STATUS.md
runs work on M1/M2; everyone else uses `check` only.

## The agents' terminal on this Mac (Counselors `host_terminal`)

The Counselors MCP server in `~/.config/counselors-mcp-server` is how a Cowork
or cloud agent runs a command on this Mac. Its source is
`operations/ops-mac/counselors-mcp-server/index.mjs`; `setup.sh` installs it as
a real file. It needs only node and the MCP SDK already in that folder's
`node_modules`, and it must never import, spawn or link to anything in an
agent work folder: those folders are scratch and are deleted when a task ends
or space is reclaimed. On 2026-11-14 `index.mjs` was replaced by a symlink into
`/Volumes/SmarterWork/agent-work/extreme-capacity/cpu-memory-01a1d7f0/source`;
the 2026-12-07 disk cleanup removed that folder and every terminal call failed
until 2026-12-08. To change the terminal, change the tracked file and run
`setup.sh`; the Claude desktop app loads it at its next start.

## Deleting anything: only through `guarded-delete.py` (2026-12-08)

Every cleanup on this Mac (the scheduled janitor, the stale worktree pruner, and
any agent reclaiming space) deletes a folder only through

    python3 ~/Library/Application\ Support/SmarterPoker/guarded-delete.py [--check] <folder>...

It refuses, and logs the reason to `~/Library/Logs/smarter-guarded-delete.log`,
when a symlink in `~/.config`, `~/bin`, `~/.local/bin`, `~/Library/LaunchAgents`
or a home dotfolder points into the folder, a LaunchAgent or LaunchDaemon names
it (Program, ProgramArguments, WorkingDirectory, StandardOutPath or
StandardErrorPath), a running process has its cwd or an open file inside it, or
a git worktree registration points into it (remove a worktree with `git worktree
remove`, after `--check --allow-worktree` answers CLEAR). A check it cannot run
refuses. Age and size never make a folder safe: on 2026-12-07 a cleanup that
judged by them deleted the folder the Counselors terminal ran from.

## Scheduled git maintenance (2026-12-08)

`org.git-scm.git.hourly`, `.daily` and `.weekly` run
`~/Library/Application Support/SmarterPoker/git-maintenance-run.sh <schedule>`
with `/bin/bash`, which runs `git maintenance run` once per `maintenance.repo`:
one instance at a time, each repository stopped (with its whole process group)
after 1,500 seconds, missing repositories skipped, fsmonitor forced off. The git
binary itself must never be the job's program: launchd's privacy protection
refuses it `~/Documents`, and every run failed that way until 2026-12-08. Never
run `git maintenance start` (it rewrites the plists to do exactly that); install
with `operations/ops-mac/install-mac-housekeeping.sh`. Log:
`~/Library/Logs/smarter-git-maintenance-run.log`. The hourly guard
(`com.smarterpoker.git-maintenance-guard`) raises "Git Maintenance Not Keeping
Up" above 400 pack files and resolves it when a repository is back under.

## Database access

~/.smarter-poker/ops/db.sh runs psql through the existing helper. The password
comes from the user's ~/.zshenv; no credential is stored in this folder.

## Manage

    launchctl print gui/$(id -u)/com.smarter-poker.install-queue
    launchctl kickstart -k gui/$(id -u)/com.smarter-poker.install-queue
    tail -f ~/.smarter-poker/logs/install-queue.log ~/.smarter-poker/logs/heartbeat.log

## macOS updates

Automatic macOS installs are OFF (download only), so no update restarts this
Mac on its own. Security data files still install automatically. Updates are
installed during the daily 4 to 6 AM Chicago maintenance window.

## Rebuild on any Mac

    operations/ops-mac/setup.sh /path/to/a/linked/club-arena-checkout

The checkout supplies only supabase/.temp/pooler-url (from `supabase link`) and
the production CA certificate; the password stays in ~/.zshenv.

## Alerts these services raise

| Alert                   | Severity      | When                                                                                                                                                                          |
| ----------------------- | ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| HostHeartbeatMissing    | critical      | No heartbeat for 15 minutes (raised by the database check, so it fires even if this Mac is off)                                                                               |
| HostHeartbeatResumed    | informational | Heartbeats resume after a silence                                                                                                                                             |
| HostDiskNearlyFull      | warning       | A volume under 5% free, once a day                                                                                                                                            |
| HostVolumeNotMounted    | warning       | The work or archive drive has no mounted path (only a boot-disk folder), once a day per volume; its free space is then not reported at all rather than read off the boot disk |
| InstallQueueJobFailed   | warning       | An install job ends failed (closed PR, failed install or failed verification)                                                                                                 |
| InstallQueueServiceDown | critical      | The heartbeat finds the queue not running; it re-registers and restarts it first                                                                                              |
