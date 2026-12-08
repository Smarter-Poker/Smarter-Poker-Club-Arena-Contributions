#!/bin/zsh
# Installs (or refreshes) the operations services on this Mac from this
# checkout: copies the scripts to ~/.smarter-poker/ops, links the database
# connection metadata and CA certificate from the repository checkout you name,
# renders the launchd services and (re)loads them.
#   usage: operations/ops-mac/setup.sh /path/to/club-arena-checkout
# No credential is copied: db.sh reads SUPABASE_DB_PASSWORD from ~/.zshenv.
set -e
SRC=${0:A:h}; CHECKOUT=${1:?checkout path required}
O=~/.smarter-poker/ops; LA=~/Library/LaunchAgents
mkdir -p $O/work $O/supabase/.temp $O/scripts/ci/certificates ~/.smarter-poker/install-queue/{pending,running,done,failed} ~/.smarter-poker/logs
cp $SRC/{db.sh,install-queue.sh,install-driver.sh,submit-install.sh,heartbeat.sh,disk_report.py,readback.py,solver-host.sh,README.md} $O/
cp $SRC/direct-db.py $O/work/direct-db.py
cp $CHECKOUT/supabase/.temp/pooler-url $O/supabase/.temp/pooler-url && chmod 600 $O/supabase/.temp/pooler-url
cp $CHECKOUT/scripts/ci/certificates/supabase-prod-ca-2021.crt $O/scripts/ci/certificates/
chmod +x $O/*.sh $O/readback.py
# The agents' terminal route (Counselors MCP server). Its entry file must be a
# real file in its own folder: on 2026-11-14 it was replaced by a symlink into
# an agent work folder on the SSD, and when that folder was cleaned up on
# 2026-12-07 every host_terminal call failed until the file was restored.
# Written beside the target and moved over it, so a symlink left there is
# replaced, never written through. The folder's node_modules are not touched.
C=~/.config/counselors-mcp-server
if [ -d $C ]; then
  cp $SRC/counselors-mcp-server/index.mjs $C/index.mjs.installing
  chmod 600 $C/index.mjs.installing
  mv -f $C/index.mjs.installing $C/index.mjs
  [ -f $C/index.mjs ] && [ ! -L $C/index.mjs ] || { echo "counselors index.mjs is not a regular file"; exit 1; }
  echo "counselors terminal route installed; it loads when the Claude desktop app next starts"
fi
for L in com.smarter-poker.install-queue com.smarter-poker.ops-heartbeat; do
  sed "s#__HOME__#$HOME#g" $SRC/launchd/$L.plist.template > $LA/$L.plist
  plutil -lint $LA/$L.plist
  launchctl bootout gui/$(id -u)/$L 2>/dev/null || true
  launchctl bootstrap gui/$(id -u) $LA/$L.plist
done
echo "installed; check: launchctl print gui/$(id -u)/com.smarter-poker.install-queue"
# Housekeeping jobs (git maintenance runner and guard, guarded delete, janitor runner).
$SRC/install-mac-housekeeping.sh
