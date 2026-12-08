# tests/the-mac-terminal-route-lives-in-its-own-folder.law.test.ts

2026-12-08: the Counselors `host_terminal` server on the Ops Mac had been a symlink into one agent's SSD work folder since 2026-11-14 and ran every command through a script there; the 2026-12-07 disk cleanup deleted the folder and no agent could reach the Mac. Its source is now tracked in `operations/ops-mac/counselors-mcp-server/index.mjs`, imports only node built-ins and the MCP SDK beside it, names no drive, work folder or helper script, and `setup.sh` installs it as a real file that replaces a symlink.
