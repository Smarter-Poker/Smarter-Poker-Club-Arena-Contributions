#!/usr/bin/env python3
"""guarded-delete.py: the one way a cleanup on the operations Mac deletes a folder.

WHY (2026-12-08). On 2026-12-07 a disk cleanup removed 715 of the 744 top-level
folders under /Volumes/SmarterWork/agent-work/extreme-capacity. One of them,
cpu-memory-01a1d7f0, was the folder the Counselors terminal server ran from:
~/.config/counselors-mcp-server/index.mjs was a symlink into
cpu-memory-01a1d7f0/source/index.mjs, so the next restart of the agents' only
terminal route to this Mac found a dead link. The cleanup decided "safe" from
folder age and size alone (~/.smarter-poker/logs/disk-libraries-*-20261207);
nothing it looked at could see that a live service depended on the folder. The
scheduled worktree janitor (scripts/agent-tree-janitor.sh) made the same kind of
decision: "idle" meant no file under the tree had changed for three days, which
is exactly how a folder a service is running from looks.

This helper asks the questions that decide whether anything still depends on a
folder, and refuses to delete it when any answer says yes or cannot be read:

  1. a symlink in the user's config, bin, LaunchAgents or home dotfolders
     points into it;
  2. a LaunchAgent or LaunchDaemon names it in Program, ProgramArguments,
     WorkingDirectory, StandardOutPath or StandardErrorPath;
  3. a running process has its working directory or any open file inside it,
     or names it in its arguments (matched, never printed);
  4. a git worktree registration (<repo>/.git/worktrees/*/gitdir) points into it
     (a registered worktree is removed with `git worktree remove`, never rm).

Every refusal is logged with its reasons. A check that cannot run (lsof missing,
a plist that cannot be parsed is reported but does not block) refuses: "could
not tell" is never "nothing depends on it" (CLAUDE.md 10.86).

Usage:
  guarded-delete.py [--check] [--log FILE] [--from-file LIST] [--allow-worktree] PATH...
    --check           decide only; delete nothing (exit codes as below)
    --allow-worktree  skip check 4 for a PATH that IS a registered worktree; the
                      caller then removes it with `git worktree remove` itself
                      (only valid together with --check)
  Output, one line per path:  DELETED <path> | CLEAR <path> | REFUSED <path>: <reasons>
  Exit: 0 every path deleted (or clear in --check), 3 at least one refused,
        2 usage error.

Environment (tests and other estates; the defaults are this Mac's):
  GUARDED_DELETE_LINK_ROOTS   ':'-separated roots searched for symlinks
  GUARDED_DELETE_PLIST_DIRS   ':'-separated LaunchAgent/LaunchDaemon folders
  GUARDED_DELETE_REPOS        ':'-separated git repositories whose worktree
                              registrations are read
  GUARDED_DELETE_LOG          default log file
It never prints another process's command line or environment: a process is
named by pid and executable name only.
"""
import os
import plistlib
import shutil
import subprocess
import sys
import time

HOME = os.path.expanduser("~")
SKIP_DIRS = {
    "node_modules", ".git", ".npm", ".cache", ".nvm", ".cargo", ".rustup", ".Trash",
    ".pnpm-store", ".yarn", ".bun", ".gradle", ".m2", "projects", "shell-snapshots",
    "Caches", "DerivedData", "site-packages", ".venv", "venv",
}
LINK_WALK_DEPTH = 4
LINK_WALK_BUDGET = 400_000  # directory entries; past it the answer is "could not tell"


def env_list(name, default):
    v = os.environ.get(name)
    if v is None:
        return default
    return [p for p in v.split(":") if p]


def default_link_roots():
    roots = [os.path.join(HOME, p) for p in (".config", "bin", ".local/bin", "Library/LaunchAgents",
                                              "Library/Application Support/SmarterPoker",
                                              ".smarter-poker")]
    try:
        for e in os.scandir(HOME):
            if e.name.startswith(".") and e.is_dir(follow_symlinks=False) and e.name not in SKIP_DIRS:
                roots.append(e.path)
    except OSError:
        pass
    roots += ["/usr/local/bin", "/opt/homebrew/bin"]
    # HOME itself, one level deep: ~/something -> folder.
    return sorted(set(roots)) + ["@top:" + HOME]


def default_repos():
    repos = []
    try:
        out = subprocess.run(["git", "config", "--global", "--get-all", "maintenance.repo"],
                             capture_output=True, text=True, timeout=20).stdout
        repos += [l.strip() for l in out.splitlines() if l.strip()]
    except Exception:
        pass
    docs = os.path.join(HOME, "Documents")
    try:
        for e in os.scandir(docs):
            if e.is_dir(follow_symlinks=False) and os.path.isdir(os.path.join(e.path, ".git")):
                repos.append(e.path)
    except OSError:
        pass
    return sorted(set(repos))


def inside(p, target):
    """True when path p is target or lies under it."""
    p = os.path.normpath(p)
    return p == target or p.startswith(target.rstrip("/") + "/")


def mentions(s, target):
    """True when string s names target or a path under it anywhere in its text."""
    t = target.rstrip("/")
    i = s.find(t)
    while i != -1:
        end = i + len(t)
        if end == len(s) or s[end] in "/'\" \t\n;:&|)":
            return True
        i = s.find(t, i + 1)
    return False


class Scan:
    def __init__(self):
        self.link_roots = env_list("GUARDED_DELETE_LINK_ROOTS", None) or default_link_roots()
        self.plist_dirs = env_list("GUARDED_DELETE_PLIST_DIRS", None) or [
            os.path.join(HOME, "Library/LaunchAgents"), "/Library/LaunchAgents", "/Library/LaunchDaemons"]
        self.repos = env_list("GUARDED_DELETE_REPOS", None)
        if self.repos is None:
            self.repos = default_repos()
        self._links = None
        self._plists = None
        self._procs = None
        self._argv = None
        self._worktrees = None
        self.notes = []

    # 1. symlinks
    def links(self):
        if self._links is not None:
            return self._links
        found, seen = [], 0
        for root in self.link_roots:
            top_only = root.startswith("@top:")
            root = root[5:] if top_only else root
            stack = [(root, 0)]
            while stack:
                d, depth = stack.pop()
                try:
                    it = list(os.scandir(d))
                except OSError:
                    continue
                for e in it:
                    seen += 1
                    if seen > LINK_WALK_BUDGET:
                        self._links = "budget"
                        return self._links
                    try:
                        if e.is_symlink():
                            tgt = os.readlink(e.path)
                            if not os.path.isabs(tgt):
                                tgt = os.path.join(os.path.dirname(e.path), tgt)
                            found.append((e.path, os.path.normpath(tgt)))
                        elif (not top_only and depth < LINK_WALK_DEPTH and e.is_dir(follow_symlinks=False)
                              and e.name not in SKIP_DIRS):
                            stack.append((e.path, depth + 1))
                    except OSError:
                        continue
        self._links = found
        return found

    # 2. launchd plists
    def plists(self):
        if self._plists is not None:
            return self._plists
        out = []
        for d in self.plist_dirs:
            try:
                names = sorted(os.listdir(d))
            except OSError:
                continue
            for n in names:
                if not n.endswith(".plist"):
                    continue
                f = os.path.join(d, n)
                pl = None
                try:
                    with open(f, "rb") as fh:
                        pl = plistlib.load(fh)
                except Exception:
                    # plutil reads some plists plistlib refuses (measured on the
                    # janitor's own plist, 2026-12-08); failing that, the raw text
                    # is still searched, so an unparsed job is never ignored.
                    try:
                        j = subprocess.run(["plutil", "-convert", "json", "-o", "-", f],
                                           capture_output=True, text=True, timeout=20)
                        if j.returncode == 0:
                            import json
                            pl = json.loads(j.stdout)
                    except Exception:
                        pl = None
                if not isinstance(pl, dict):
                    try:
                        raw = open(f, "rb").read().decode("utf-8", "replace")
                    except OSError:
                        raw = ""
                    self.notes.append(f"plist {f} searched as text")
                    out.append((f, n, [("its text", raw)]))
                    continue
                strings = []
                for k in ("Program", "WorkingDirectory", "StandardOutPath", "StandardErrorPath"):
                    if isinstance(pl.get(k), str):
                        strings.append((k, pl[k]))
                for a in pl.get("ProgramArguments") or []:
                    if isinstance(a, str):
                        strings.append(("ProgramArguments", a))
                out.append((f, pl.get("Label", n), strings))
        self._plists = out
        return out

    # 3. processes: cwd and open files, pid + executable name only
    def procs(self):
        if self._procs is not None:
            return self._procs
        rows = []
        me = os.getpid()
        if os.path.isdir("/proc/self/fd"):
            for pid in os.listdir("/proc"):
                if not pid.isdigit() or int(pid) == me:
                    continue
                try:
                    comm = open(f"/proc/{pid}/comm").read().strip()
                except OSError:
                    continue
                paths = []
                for link in ("cwd", "exe"):
                    try:
                        paths.append((link, os.readlink(f"/proc/{pid}/{link}")))
                    except OSError:
                        pass
                try:
                    for fd in os.listdir(f"/proc/{pid}/fd"):
                        try:
                            paths.append(("fd", os.readlink(f"/proc/{pid}/fd/{fd}")))
                        except OSError:
                            pass
                except OSError:
                    pass
                rows += [(int(pid), comm, kind, p) for kind, p in paths]
        else:
            lsof = shutil.which("lsof") or "/usr/sbin/lsof"
            try:
                proc = subprocess.Popen([lsof, "-nP", "-w", "-Fpcfn"], stdout=subprocess.PIPE,
                                        stderr=subprocess.DEVNULL, text=True, errors="replace")
                stdout, _ = proc.communicate(timeout=180)
            except Exception as ex:
                self._procs = f"lsof failed ({type(ex).__name__})"
                return self._procs
            if proc.returncode not in (0, 1) or not stdout:
                self._procs = f"lsof answered nothing (exit {proc.returncode})"
                return self._procs
            skip = {me, proc.pid}
            pid, comm, fdk = None, "", ""
            for line in stdout.splitlines():
                if not line:
                    continue
                tag, val = line[0], line[1:]
                if tag == "p":
                    pid, comm = int(val), ""
                elif tag == "c":
                    comm = val
                elif tag == "f":
                    fdk = "cwd" if val == "cwd" else ("txt" if val == "txt" else "fd")
                elif tag == "n" and pid is not None and pid not in skip and val.startswith("/"):
                    rows.append((pid, comm, fdk, val.split(" (", 1)[0]))
        self._procs = rows
        return rows

    # 3b. a process that names the folder in its arguments (node ~/x/index.mjs
    # reads its script and closes it, so no open file shows). The arguments are
    # matched here and never printed: only pid and executable name leave.
    def argv(self):
        if self._argv is not None:
            return self._argv
        out = []
        me = os.getpid()
        parent = {}
        if os.path.isdir("/proc/self"):
            for pid in os.listdir("/proc"):
                if not pid.isdigit() or int(pid) == me:
                    continue
                try:
                    parent[int(pid)] = int(open(f"/proc/{pid}/stat").read().rsplit(")", 1)[1].split()[1])
                    args = open(f"/proc/{pid}/cmdline", "rb").read().replace(b"\0", b" ").decode(
                        "utf-8", "replace")
                    comm = open(f"/proc/{pid}/comm").read().strip()
                except OSError:
                    continue
                out.append((int(pid), comm, args))
        else:
            try:
                proc = subprocess.Popen(["/bin/ps", "-axww", "-o", "pid=", "-o", "ppid=", "-o", "args="],
                                        stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True,
                                        errors="replace")
                stdout, _ = proc.communicate(timeout=60)
            except Exception as ex:
                self._argv = f"ps failed ({type(ex).__name__})"
                return self._argv
            names = {}
            procs = self.procs()
            if not isinstance(procs, str):
                names = {p: c for p, c, _, _ in procs}
            for line in stdout.splitlines():
                parts = line.strip().split(None, 2)
                if len(parts) == 3 and parts[0].isdigit() and parts[1].isdigit() and int(parts[0]) not in (me, proc.pid):
                    pid = int(parts[0])
                    parent[pid] = int(parts[1])
                    out.append((pid, names.get(pid, ""), parts[2]))
        # The shells that started this call name the folder only because they
        # asked about it.
        mine, p = set(), os.getppid()
        while p and p not in mine and p != 1:
            mine.add(p)
            p = parent.get(p, 0)
        out = [row for row in out if row[0] not in mine]
        self._argv = out
        return out

    # 4. git worktree registrations, read from the files git itself reads
    def worktrees(self):
        if self._worktrees is not None:
            return self._worktrees
        out = []
        for repo in self.repos:
            wdir = os.path.join(repo, ".git", "worktrees")
            try:
                names = os.listdir(wdir)
            except OSError:
                continue
            for n in names:
                try:
                    gd = open(os.path.join(wdir, n, "gitdir")).read().strip()
                except OSError:
                    continue
                out.append((repo, n, os.path.dirname(os.path.normpath(gd))))
        self._worktrees = out
        return out

    def reasons(self, path, allow_worktree=False):
        targets = {os.path.normpath(path)}
        try:
            targets.add(os.path.realpath(path))
        except OSError:
            pass
        why = []
        links = self.links()
        if links == "budget":
            why.append("could not tell: symlink search exceeded its budget")
        else:
            for link, tgt in links:
                if any(inside(tgt, t) for t in targets) and not any(inside(link, t) for t in targets):
                    why.append(f"symlink {link} -> {tgt}")
        for f, label, strings in self.plists():
            for key, s in strings:
                if any(mentions(s, t) for t in targets):
                    why.append(f"launchd {label} ({f}) names it in {key}")
                    break
        procs = self.procs()
        if isinstance(procs, str):
            why.append(f"could not tell which processes use it: {procs}")
        else:
            hits = {}
            for pid, comm, kind, p in procs:
                if any(inside(p, t) for t in targets):
                    hits.setdefault((pid, comm), set()).add(kind)
            for (pid, comm), kinds in sorted(hits.items()):
                why.append(f"process {pid} ({os.path.basename(comm) or '?'}) has its "
                           f"{'/'.join(sorted(kinds))} inside it")
        argv = self.argv()
        if isinstance(argv, str):
            why.append(f"could not tell which processes name it: {argv}")
        else:
            for pid, comm, args in argv:
                if any(mentions(args, t) for t in targets):
                    why.append(f"process {pid} ({os.path.basename(comm) or '?'}) names it in its arguments")
        for repo, name, wt in self.worktrees():
            if any(inside(wt, t) for t in targets):
                if allow_worktree and any(os.path.normpath(wt) == t for t in targets):
                    continue
                why.append(f"git worktree {name} of {repo} is registered at {wt}")
        return why


def main(argv):
    check = allow_wt = False
    log = os.environ.get("GUARDED_DELETE_LOG",
                         os.path.join(HOME, "Library/Logs/smarter-guarded-delete.log"))
    paths = []
    i = 0
    while i < len(argv):
        a = argv[i]
        if a == "--check":
            check = True
        elif a == "--allow-worktree":
            allow_wt = True
        elif a == "--log":
            i += 1
            log = argv[i]
        elif a == "--from-file":
            i += 1
            with open(argv[i]) as fh:
                paths += [l.rstrip("\n") for l in fh if l.strip()]
        elif a in ("-h", "--help"):
            print(__doc__)
            return 0
        elif a.startswith("--"):
            print(f"unknown option {a}", file=sys.stderr)
            return 2
        else:
            paths.append(a)
        i += 1
    if not paths:
        print("no path given", file=sys.stderr)
        return 2
    if allow_wt and not check:
        print("--allow-worktree is only valid with --check (a worktree is removed by git)", file=sys.stderr)
        return 2

    scan = Scan()
    refused = 0
    lines = []
    for p in paths:
        if not os.path.isabs(p):
            lines.append(f"REFUSED {p}: not an absolute path")
            refused += 1
            continue
        n = os.path.normpath(p)
        if n in ("/", HOME) or os.path.ismount(n) or n.count("/") < 3:
            lines.append(f"REFUSED {p}: a root, mount point or home folder is never deleted")
            refused += 1
            continue
        if not os.path.lexists(n):
            lines.append(f"CLEAR {p}: already absent")
            continue
        why = scan.reasons(n, allow_wt)
        if why:
            refused += 1
            lines.append(f"REFUSED {p}: " + "; ".join(why))
            continue
        if check:
            lines.append(f"CLEAR {p}")
            continue
        try:
            if os.path.islink(n) or not os.path.isdir(n):
                os.unlink(n)
            else:
                shutil.rmtree(n)
            lines.append(f"DELETED {p}")
        except OSError as ex:
            refused += 1
            lines.append(f"REFUSED {p}: delete failed ({ex.strerror})")
    stamp = time.strftime("%Y-%m-%dT%H:%M:%S%z")
    for note in scan.notes:
        print(f"note: {note}", file=sys.stderr)
    for line in lines:
        print(line, flush=True)
    try:
        os.makedirs(os.path.dirname(log), exist_ok=True)
        with open(log, "a") as fh:
            for line in lines:
                fh.write(f"{stamp} {'check ' if check else ''}{line}\n")
    except OSError as ex:
        print(f"note: could not write the log {log}: {ex.strerror}", file=sys.stderr)
    return 3 if refused else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
