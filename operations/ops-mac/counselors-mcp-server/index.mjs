// Counselors MCP server (Ops Mac).
//
// THIS FILE MUST BE A REAL FILE IN THIS DIRECTORY, AND MUST NOT IMPORT OR
// SPAWN ANYTHING THAT LIVES IN AN AGENT'S WORK FOLDER.
//
// 2026-11-14: index.mjs was replaced by a symlink into a task-owned folder on
// the external SSD (/Volumes/SmarterWork/agent-work/extreme-capacity/
// cpu-memory-01a1d7f0/source), and host_terminal ran every command through a
// command-supervisor.mjs in that same folder. On 2026-12-07 a disk cleanup
// removed the folder. From then on every host_terminal, doctor and list_tools
// call answered only "Cannot find module .../command-supervisor.mjs", and the
// server itself could not have started again after the next app restart.
// Agent work folders are scratch: they are deleted when a task ends or when
// space is reclaimed. The one terminal route every agent depends on cannot
// live there. Restored 2026-12-08 as a self-contained file; the dead symlink
// is kept beside it as index.mjs.dead-symlink-20261208 for the record.
//
// It needs only node and ./node_modules/@modelcontextprotocol/sdk.

import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { execFile, spawn } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const HOME = os.homedir();
const COUNSELORS_BIN = path.join(HOME, '.local/bin/counselors');
const DEFAULT_RUN_TIMEOUT = 540000;
const DEFAULT_OUTPUT_DIR = path.join(HOME, '.config/counselors/outputs');

const TERMINAL_DEFAULT_CWD = path.join(HOME, 'Documents/club-arena');
const TERMINAL_DEFAULT_TIMEOUT = 120000;
const TERMINAL_MAX_TIMEOUT = 300000;
const TERMINAL_MAX_OUTPUT = 4 * 1024 * 1024;
const TERMINAL_SHELL = existsSync('/bin/zsh') ? '/bin/zsh' : '/bin/bash';
const EXTRA_PATH = [
  '/opt/homebrew/bin',
  '/opt/homebrew/sbin',
  path.join(HOME, '.local/bin'),
  '/usr/local/bin',
];

function buildEnv() {
  const env = { ...process.env };
  const have = new Set((env.PATH || '').split(':').filter(Boolean));
  const add = EXTRA_PATH.filter((p) => !have.has(p) && existsSync(p));
  env.PATH = [
    ...add,
    ...(env.PATH || '/usr/bin:/bin:/usr/sbin:/sbin').split(':').filter(Boolean),
  ].join(':');
  return env;
}

function isDirectory(p) {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function runCounselors(args, timeoutMs) {
  return new Promise((resolve) => {
    if (!existsSync(COUNSELORS_BIN)) {
      resolve({
        error: new Error('missing'),
        stdout: '',
        stderr: `counselors is not installed at ${COUNSELORS_BIN}`,
      });
      return;
    }
    execFile(
      COUNSELORS_BIN,
      args,
      { env: buildEnv(), timeout: timeoutMs, maxBuffer: 10 * 1024 * 1024 },
      (error, stdout, stderr) => resolve({ error, stdout, stderr })
    );
  });
}

// One command, one shell, its own process group. A timeout ends the whole
// group, and the answer says which of the three things happened: it exited,
// it was stopped at the timeout, or it could not be started.
function runTerminal(command, cwd, timeoutMs) {
  return new Promise((resolve) => {
    let out = '';
    let truncated = false;
    let timedOut = false;
    let child;
    try {
      child = spawn(TERMINAL_SHELL, ['-c', command], {
        cwd,
        env: buildEnv(),
        detached: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (e) {
      resolve({ text: `Could not start the command: ${e.message}`, isError: true });
      return;
    }
    const take = (chunk) => {
      if (out.length >= TERMINAL_MAX_OUTPUT) {
        truncated = true;
        return;
      }
      out += chunk.toString('utf8');
      if (out.length > TERMINAL_MAX_OUTPUT) {
        out = out.slice(0, TERMINAL_MAX_OUTPUT);
        truncated = true;
      }
    };
    child.stdout.on('data', take);
    child.stderr.on('data', take);
    const stop = (signal) => {
      try {
        process.kill(-child.pid, signal);
      } catch {
        try {
          child.kill(signal);
        } catch {
          /* already gone */
        }
      }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      stop('SIGTERM');
      setTimeout(() => stop('SIGKILL'), 5000).unref();
    }, timeoutMs);
    child.on('error', (e) => {
      clearTimeout(timer);
      resolve({ text: `Could not start the command: ${e.message}`, isError: true });
    });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      let text = out;
      if (truncated) text += `\n[output truncated at ${TERMINAL_MAX_OUTPUT} characters]`;
      if (timedOut)
        text += `\n[Stopped at the ${timeoutMs} ms timeout; the command did not finish]`;
      else if (code !== 0)
        text += `\n[Process exited with code ${code === null ? `signal ${signal}` : code}]`;
      resolve({ text, isError: timedOut || code !== 0 });
    });
  });
}

const server = new Server(
  { name: 'counselors', version: '1.1.0' },
  { capabilities: { tools: {} } }
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: 'doctor',
      description: 'Runs counselors doctor to show installed and authed provider CLIs.',
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'list_tools',
      description: 'Lists configured tools in counselors.',
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'run',
      description: 'Executes counselors run across configured tools. Output is saved to outputDir.',
      inputSchema: {
        type: 'object',
        properties: {
          prompt: { type: 'string', description: 'The prompt to send to the council.' },
          tools: {
            type: 'string',
            description:
              'Comma-separated list of tool IDs (e.g. claude,codex). Validates against ^[a-zA-Z0-9._,-]+$.',
          },
          readOnly: {
            type: 'string',
            description: "Read-only mode (strict/best-effort/off). Default is 'strict'.",
          },
          outputDir: {
            type: 'string',
            description: 'Output directory. Defaults to ~/.config/counselors/outputs.',
          },
          timeout: { type: 'number', description: 'Timeout in milliseconds (default 540000).' },
        },
        required: ['prompt'],
      },
    },
    {
      name: 'host_terminal',
      description:
        "Executes a raw shell command on the host Mac as the signed-in user (zsh -c, so ~/.zshenv is read). PATH includes Homebrew (/opt/homebrew/bin) and ~/.local/bin. The environment is this server's own; nothing else is injected.",
      inputSchema: {
        type: 'object',
        properties: {
          command: { type: 'string', description: 'The shell command to execute.' },
          cwd: {
            type: 'string',
            description: `Optional working directory for the command. Defaults to ${TERMINAL_DEFAULT_CWD}.`,
          },
          timeout: {
            type: 'number',
            description: `Optional timeout in milliseconds (default ${TERMINAL_DEFAULT_TIMEOUT}, max ${TERMINAL_MAX_TIMEOUT}).`,
          },
        },
        required: ['command'],
      },
    },
  ],
}));

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const name = request.params.name;
  const args = request.params.arguments || {};

  if (name === 'doctor' || name === 'list_tools') {
    const cli = name === 'doctor' ? ['doctor'] : ['tools', 'list', '-v'];
    const { stdout, stderr, error } = await runCounselors(cli, DEFAULT_RUN_TIMEOUT);
    return {
      content: [{ type: 'text', text: stdout + (stderr ? '\n' + stderr : '') }],
      isError: !!error,
    };
  }

  if (name === 'run') {
    const prompt = args.prompt;
    const toolsStr = args.tools;
    const readOnly = args.readOnly || 'strict';
    const outputDir = args.outputDir || DEFAULT_OUTPUT_DIR;
    const timeout = args.timeout || DEFAULT_RUN_TIMEOUT;
    if (!prompt)
      return { content: [{ type: 'text', text: 'Error: prompt is required.' }], isError: true };
    if (toolsStr && !/^[a-zA-Z0-9._,-]+$/.test(toolsStr)) {
      return {
        content: [
          { type: 'text', text: 'Error: Invalid tools string. Must match ^[a-zA-Z0-9._,-]+$' },
        ],
        isError: true,
      };
    }
    const promptFile = path.join(os.tmpdir(), `counselors-prompt-${Date.now()}-${process.pid}.md`);
    await fs.writeFile(promptFile, prompt, 'utf8');
    const execArgs = ['run', '-f', promptFile, '--read-only', readOnly, '-o', outputDir, '--json'];
    if (toolsStr) execArgs.push('-t', toolsStr);
    const { stdout, stderr, error } = await runCounselors(execArgs, timeout);
    let resultText = 'Counselors run complete.\n\nSTDOUT:\n' + stdout;
    if (stderr) resultText += '\n\nSTDERR:\n' + stderr;
    try {
      const jsonLine = stdout
        .split('\n')
        .find((l) => l.trim().startsWith('{') && l.includes('outputDir'));
      if (jsonLine) {
        const parsed = JSON.parse(jsonLine);
        if (parsed.outputDir) {
          try {
            const summary = await fs.readFile(path.join(parsed.outputDir, 'summary.md'), 'utf8');
            resultText = `Run completed successfully. Results saved to: ${parsed.outputDir}\n\n=== SUMMARY.MD ===\n${summary}\n`;
          } catch (e) {
            resultText += `\nFailed to read summary.md: ${e.message}`;
          }
        }
      }
    } catch {
      // Not JSON: the raw output above stands.
    }
    await fs.unlink(promptFile).catch(() => {});
    return { content: [{ type: 'text', text: resultText }], isError: !!error };
  }

  if (name === 'host_terminal') {
    if (typeof args.command !== 'string' || !args.command.trim()) {
      return { content: [{ type: 'text', text: 'Error: command is required.' }], isError: true };
    }
    let cwd = typeof args.cwd === 'string' && args.cwd ? args.cwd : TERMINAL_DEFAULT_CWD;
    if (cwd === '~' || cwd.startsWith('~/')) cwd = path.join(HOME, cwd.slice(1));
    let note = '';
    if (!isDirectory(cwd)) {
      if (typeof args.cwd === 'string' && args.cwd) {
        return {
          content: [{ type: 'text', text: `Error: the working directory does not exist: ${cwd}` }],
          isError: true,
        };
      }
      note = `[The default working directory ${cwd} does not exist; ran in ${HOME}]\n`;
      cwd = HOME;
    }
    const asked = Number(args.timeout);
    const timeoutMs =
      Number.isFinite(asked) && asked > 0
        ? Math.min(asked, TERMINAL_MAX_TIMEOUT)
        : TERMINAL_DEFAULT_TIMEOUT;
    const { text, isError } = await runTerminal(args.command, cwd, timeoutMs);
    return { content: [{ type: 'text', text: note + text }], isError };
  }

  throw new Error('Tool not found');
});

const transport = new StdioServerTransport();
server.connect(transport).catch((e) => {
  console.error(e);
  process.exit(1);
});
