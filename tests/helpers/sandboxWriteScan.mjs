// Static containment scan for scripts that run inside a systemd sandbox.
//
// Under ProtectSystem=full, /usr, /boot, /efi and /etc are mounted read-only
// for the unit except the paths it lists in ReadWritePaths. A script that
// writes outside that set fails at run time, on the host, in the middle of a
// release (run 47174687783-1, 2026-12-03: `install -d
// /etc/systemd/journald.conf.d` inside the frozen intake v1 unit). This module
// reads the unit policy and resolves every literal or variable write target in
// the scripts the unit runs, so the mistake is refused in CI instead.

const READ_ONLY_ROOTS = {
  full: ['/usr', '/boot', '/efi', '/etc'],
  true: ['/usr', '/boot', '/efi'],
  yes: ['/usr', '/boot', '/efi'],
  strict: ['/'],
};

/** ProtectSystem and every ReadWritePaths entry ('-' prefix kept) of a unit or drop-in. */
export function unitPolicy(...texts) {
  let protectSystem = null;
  const readWrite = [];
  for (const text of texts) {
    for (const raw of text.split('\n')) {
      const line = raw.trim();
      const ps = /^ProtectSystem=(\S+)$/.exec(line);
      if (ps) protectSystem = ps[1];
      const rw = /^ReadWritePaths=(.*)$/.exec(line);
      if (rw) readWrite.push(...rw[1].split(/\s+/).filter(Boolean));
    }
  }
  return { protectSystem, readWrite };
}

/** Body of the first heredoc opened by a line containing `opener`. */
export function heredocAfter(text, opener) {
  const start = text.indexOf(opener);
  if (start < 0) throw new Error(`heredoc opener not found: ${opener}`);
  const tag = /<<'?([A-Z_]+)'?\s*$/m.exec(text.slice(start, text.indexOf('\n', start) + 1));
  if (!tag) throw new Error(`no heredoc tag on: ${opener}`);
  const bodyStart = text.indexOf('\n', start) + 1;
  const end = text.indexOf(`\n${tag[1]}\n`, bodyStart - 1);
  if (end < 0) throw new Error(`heredoc ${tag[1]} not terminated`);
  return text.slice(bodyStart, end + 1);
}

function stripHeredocs(text) {
  // Heredoc bodies are data (unit files, python), not shell writes.
  const out = [];
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    out.push(lines[i]);
    const m = /<<-?\s*'?"?([A-Z_]+)'?"?/.exec(lines[i]);
    if (m && !/^\s*#/.test(lines[i])) {
      i += 1;
      while (i < lines.length && lines[i].trim() !== m[1]) i += 1;
      out.push('');
    }
  }
  return out.join('\n');
}

function logicalLines(text) {
  const joined = stripHeredocs(text).replace(/\\\n/g, ' ');
  return joined
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'));
}

/** Every value each shell variable can take, from its assignments in the script. */
export function variableValues(text) {
  const values = new Map();
  const add = (name, value) => {
    if (!values.has(name)) values.set(name, new Set());
    values.get(name).add(value);
  };
  for (const line of logicalLines(text)) {
    const m = /^(?:local\s+|readonly\s+|export\s+)?([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line);
    if (!m) continue;
    let rhs = m[2].trim();
    rhs = rhs.replace(/\s+#.*$/, '');
    const dflt = /^"?\$\{[A-Za-z_][A-Za-z0-9_]*:-([^}]*)\}"?$/.exec(rhs);
    if (dflt) {
      add(m[1], dflt[1]);
      continue;
    }
    const dir = /^"?\$\(dirname\s+"?\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?"?\)"?$/.exec(rhs);
    if (dir) {
      add(m[1], `@dirname:${dir[1]}`);
      continue;
    }
    const quoted = /^"([^"`]*)"$/.exec(rhs) || /^'([^']*)'$/.exec(rhs) || /^([^\s"'`;|&()]+)$/.exec(rhs);
    if (quoted && !quoted[1].includes('$(')) add(m[1], quoted[1]);
  }
  return values;
}

function expand(token, values, depth = 0) {
  if (depth > 8) return [];
  const m = /\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?/.exec(token);
  if (!m) return [token.replace(/\$\$/g, 'PID')];
  if (token.slice(m.index, m.index + 2) === '$$') {
    return expand(token.replace('$$', 'PID'), values, depth + 1);
  }
  const options = values.get(m[1]);
  if (!options) return [];
  const results = [];
  for (let opt of options) {
    if (opt.startsWith('@dirname:')) {
      for (const base of expand(`\${${opt.slice(9)}}`, values, depth + 1)) {
        results.push(base.replace(/\/[^/]+\/?$/, '') || '/');
      }
      continue;
    }
    for (const sub of expand(opt, values, depth + 1)) {
      results.push(
        ...expand(token.slice(0, m.index) + sub + token.slice(m.index + m[0].length), values, depth + 1)
      );
    }
  }
  return results;
}

function shellTokens(segment) {
  const tokens = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let m;
  while ((m = re.exec(segment))) tokens.push(m[1] ?? m[2] ?? m[3]);
  return tokens;
}

const WRITE_COMMANDS = new Set(['install', 'mkdir', 'mv', 'ln', 'cp', 'touch', 'chmod', 'chown', 'rm', 'tee']);

/**
 * Every resolvable absolute path a script writes, with the line it came from
 * and whether the write is guarded (cannot abort a `set -e` script).
 */
export function writeTargets(text) {
  const values = variableValues(text);
  const targets = [];
  for (const line of logicalLines(text)) {
    // Keep each segment's following operator: under `set -e` a command that is
    // an if/elif/while/until condition, or is followed by `||`, cannot abort
    // the script when it fails, so it is a best-effort attempt (guarded).
    const parts = line.split(/(&&|\|\||;|\|(?!\|))/);
    const conditional = /^(if|elif|while|until|!)\s/.test(line);
    for (let p = 0; p < parts.length; p += 2) {
      const segment = parts[p];
      // Operators after this segment, up to the end of its command list.
      const after = parts.slice(p + 1).filter((_, i) => i % 2 === 0);
      const list = after.includes(';') ? after.slice(0, after.indexOf(';')) : after;
      const firstSemicolon = parts.indexOf(';');
      const inCondition = conditional && firstSemicolon > p;
      const guarded = inCondition || list.includes('||');
      const tokens = shellTokens(segment.trim().replace(/^(if|elif|while|until|then|do|!)\s+/, ''));
      // Redirections: > path, >> path (not >&, not 2>/dev/null to fd).
      for (let i = 0; i < tokens.length; i += 1) {
        const r = /^\d?>>?(.*)$/.exec(tokens[i]);
        if (!r || r[1].startsWith('&')) continue;
        const dest = r[1] || tokens[i + 1];
        if (dest) for (const x of expand(dest, values)) targets.push({ path: x, line, guarded });
      }
      let idx = 0;
      while (idx < tokens.length && /^(!|sudo|exec|command|env|timeout|[A-Z_]+=.*|--[a-z-]+=?.*|\d+s)$/.test(tokens[idx])) idx += 1;
      const cmd = tokens[idx];
      if (!WRITE_COMMANDS.has(cmd)) continue;
      const args = tokens.slice(idx + 1).filter((t) => !/^\d?>/.test(t));
      const operands = [];
      for (let i = 0; i < args.length; i += 1) {
        const a = args[i];
        if (a === '--') continue;
        if (/^-[mgo]$/.test(a)) {
          i += 1;
          continue;
        }
        if (a.startsWith('-')) continue;
        operands.push(a);
      }
      if (cmd === 'chmod' || cmd === 'chown') operands.shift();
      const isDirInstall = cmd === 'install' && args.some((a) => /^-[a-zA-Z]*d/.test(a));
      const dests =
        cmd === 'mkdir' || cmd === 'touch' || cmd === 'chmod' || cmd === 'chown' || cmd === 'rm' || cmd === 'tee' || isDirInstall
          ? operands
          : operands.slice(-1);
      for (const d of dests) for (const x of expand(d, values)) targets.push({ path: x, line, guarded });
    }
  }
  return targets.filter((t) => t.path.startsWith('/') && !t.path.startsWith('/dev/'));
}

/**
 * Writes that the unit's policy refuses. A '-' entry only counts as writable
 * when the caller says it is provisioned, because systemd silently skips a
 * '-' path that does not exist at unit start and the mount stays read-only.
 */
export function refusedWrites(policy, targets, provisioned = new Set()) {
  const roots = READ_ONLY_ROOTS[policy.protectSystem] ?? [];
  const writable = policy.readWrite
    .filter((p) => !p.startsWith('-') || provisioned.has(p.slice(1)))
    .map((p) => p.replace(/^-/, '').replace(/\/$/, ''));
  const under = (p, root) => root === '/' || p === root || p.startsWith(`${root}/`);
  return targets.filter(
    (t) => !t.guarded && roots.some((r) => under(t.path, r)) && !writable.some((w) => under(t.path, w))
  );
}
