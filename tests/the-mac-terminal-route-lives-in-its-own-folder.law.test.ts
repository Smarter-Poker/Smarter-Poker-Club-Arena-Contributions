/**
 * THE MAC TERMINAL ROUTE LIVES IN ITS OWN FOLDER.
 *
 * The Counselors MCP server (`host_terminal`) is how every Cowork and cloud
 * agent runs a command on the Ops Mac. On 2026-11-14 its entry file was
 * replaced by a symlink into one agent's work folder on the external SSD
 * (`/Volumes/SmarterWork/agent-work/extreme-capacity/cpu-memory-01a1d7f0/source`),
 * and each command was run through a supervisor script in that same folder.
 * The 2026-12-07 disk cleanup deleted the folder. From then on every terminal
 * call answered "Cannot find module .../command-supervisor.mjs", and the
 * server could not have started again after the next app restart. An agent
 * investigating that day's alerts could not reach the Mac at all.
 *
 * An agent work folder is scratch. The one route every agent depends on is
 * now a tracked, self-contained file that `setup.sh` installs as a real file.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const SERVER = 'operations/ops-mac/counselors-mcp-server/index.mjs';
const source = readFileSync(SERVER, 'utf8');
// Comments may tell the history; only code is held to the rules.
const code = source
  .split('\n')
  .filter((line) => !line.trim().startsWith('//'))
  .join('\n');

describe('the Mac terminal route lives in its own folder', () => {
  it('imports only node built-ins and the MCP SDK installed beside it', () => {
    const specifiers = [...code.matchAll(/\bfrom\s+["']([^"']+)["']/g)].map((m) => m[1]);
    expect(specifiers.length).toBeGreaterThan(4);
    for (const s of specifiers)
      expect(s).toMatch(/^(node:[a-z/_]+|@modelcontextprotocol\/sdk\/[a-z/.]+)$/);
    expect(code).not.toMatch(/\bimport\s*\(/);
    expect(code).not.toMatch(/\brequire\s*\(/);
  });

  it('names no drive, no agent work folder and no helper script to run commands through', () => {
    expect(code).not.toMatch(/\/Volumes\//);
    expect(code).not.toMatch(/agent-work|agent-trees|extreme-capacity|supervisor/i);
    // No script file is named anywhere outside the import lines.
    const body = code
      .split('\n')
      .filter((line) => !/^import\s/.test(line))
      .join('\n');
    expect(body).not.toMatch(/["'`][^"'`\n]*\.(mjs|cjs|js|sh|py)["'`]/);
  });

  it('runs a command in one shell it starts itself, and says how the command ended', () => {
    expect(code).toContain("spawn(TERMINAL_SHELL, ['-c', command]");
    expect(code).toContain('detached: true');
    expect(code).toContain('[Process exited with code');
    expect(code).toContain('ms timeout; the command did not finish]');
    expect(code).toContain('Could not start the command:');
    expect(code).toMatch(/TERMINAL_MAX_TIMEOUT = 300000/);
  });

  it('is installed as a real file that replaces whatever was there, a symlink included', () => {
    const setup = readFileSync('operations/ops-mac/setup.sh', 'utf8');
    expect(setup).toContain('cp $SRC/counselors-mcp-server/index.mjs $C/index.mjs.installing');
    expect(setup).toContain('mv -f $C/index.mjs.installing $C/index.mjs');
    expect(setup).toContain('[ -f $C/index.mjs ] && [ ! -L $C/index.mjs ]');
    expect(setup).not.toMatch(/ln\s+-s[^\n]*counselors/);
    expect(readFileSync('operations/ops-mac/README.md', 'utf8')).toContain(
      'must never import, spawn or link to anything in an\nagent work folder'
    );
  });
});
