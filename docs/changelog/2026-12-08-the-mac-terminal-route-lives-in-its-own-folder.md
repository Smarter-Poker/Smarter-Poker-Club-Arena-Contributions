# The Mac Terminal Route Lives In Its Own Folder (2026-12-08)

## What happened

Investigating the 2026-12-08 Needs Your Attention list, every Counselors
`host_terminal`, `doctor` and `list_tools` call on the Ops Mac answered only:

    Error: Cannot find module '/Volumes/SmarterWork/agent-work/extreme-capacity/cpu-memory-01a1d7f0/source/command-supervisor.mjs'

## Why

`~/.config/counselors-mcp-server/index.mjs` had been a symlink since
2026-11-14 into a task-owned folder on the external SSD, and that version ran
each command through a `command-supervisor.mjs` in the same folder. Agent work
folders are scratch: owner policy has every task delete its own when it ends.
On 2026-12-07, after the Mac's seven-hour outage, a disk cleanup reclaimed
that folder. The already-running server kept the old code in memory and failed
on every call; after the next app restart it could not have started at all.

## The fix

- `~/.config/counselors-mcp-server/index.mjs` is a real, self-contained file
  again (the dead symlink is kept beside it as
  `index.mjs.dead-symlink-20261208`). It runs a command with `zsh -c` in its
  own process group, honours `cwd` and `timeout`, and reports whether the
  command exited, was stopped at the timeout or could not be started.
- The same bytes are tracked here as
  `operations/ops-mac/counselors-mcp-server/index.mjs`, and `setup.sh`
  installs them by writing beside the target and moving over it, so a symlink
  is replaced rather than written through.
- `tests/the-mac-terminal-route-lives-in-its-own-folder.law.test.ts` refuses
  an import outside node built-ins and the MCP SDK, any drive or agent work
  folder path, any helper script, and an install that links.

## Verified

Protocol smoke test before install (initialize, tools/list, a command with a
working directory, a non-zero exit, a timeout, a missing directory). After the
owner restarted the Claude desktop app on 2026-12-08 11:06 Chicago, a live
`host_terminal` call from a cloud session returned the Mac's uptime. A scan of
`~/.config`, `~/.smarter-poker`, `~/bin`, `~/.local/bin`, `~/.claude` and every
user LaunchAgent found no other broken link and no other program path inside
an agent work folder.
