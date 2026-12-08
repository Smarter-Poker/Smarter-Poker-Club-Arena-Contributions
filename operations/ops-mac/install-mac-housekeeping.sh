#!/bin/zsh
# Installs (or refreshes) the Mac's housekeeping jobs from this checkout
# (2026-12-08):
#   - git-maintenance-run.sh, run by /bin/bash from the three launchd jobs
#     org.git-scm.git.hourly/daily/weekly (the git binary itself is refused
#     ~/Documents under launchd, so those jobs failed every run);
#   - git-maintenance-guard.sh (com.smarterpoker.git-maintenance-guard);
#   - guarded-delete.py, the one way a cleanup deletes a folder;
#   - ~/bin/ca-tree-janitor-run, which the janitor LaunchAgent runs.
# Files are copied to a temporary name and renamed into place (a new inode), so
# a run already in progress keeps the bytes it started with.
#   usage: operations/ops-mac/install-mac-housekeeping.sh
# Never run `git maintenance start` afterwards: it rewrites the three plists to
# start the git binary directly, which is exactly the failure fixed here.
set -e
SRC=${0:A:h}
S="$HOME/Library/Application Support/SmarterPoker"
LA=~/Library/LaunchAgents
mkdir -p "$S" ~/bin ~/Library/Logs
put() { # src dest mode
  cp "$1" "$2.new.$$" && chmod "$3" "$2.new.$$" && mv -f "$2.new.$$" "$2"
}
put $SRC/git-maintenance-run.sh "$S/git-maintenance-run.sh" 755
put $SRC/git-maintenance-guard.sh "$S/git-maintenance-guard.sh" 755
put $SRC/guarded-delete.py "$S/guarded-delete.py" 755
put $SRC/ca-tree-janitor-run ~/bin/ca-tree-janitor-run 755
for J in hourly daily weekly; do
  L=org.git-scm.git.$J
  sed "s#__HOME__#$HOME#g" $SRC/launchd/$L.plist.template > $LA/$L.plist.new.$$
  plutil -lint $LA/$L.plist.new.$$ >/dev/null
  mv -f $LA/$L.plist.new.$$ $LA/$L.plist
  launchctl bootout gui/$(id -u)/$L 2>/dev/null || true
  launchctl bootstrap gui/$(id -u) $LA/$L.plist
done
for J in hourly daily weekly; do
  print -n "org.git-scm.git.$J: "
  launchctl print gui/$(id -u)/org.git-scm.git.$J | awk '/^\tprogram = |^\tstate = /{printf "%s ", $0} END{print ""}'
done
shasum -a 256 "$S/git-maintenance-run.sh" "$S/git-maintenance-guard.sh" "$S/guarded-delete.py" ~/bin/ca-tree-janitor-run
