# tests/scheduled-git-maintenance-runs-and-ends.law.test.ts

The org.git-scm.git.hourly/daily/weekly launchd jobs start operations/ops-mac/git-maintenance-run.sh with /bin/bash (never the git binary, which launchd's privacy protection refuses ~/Documents), and the runner is single-instance, bounds every repository and stops its whole process group at the limit, skips a repository that is not there, and forces core.fsmonitor off; no tool of ours turns fsmonitor on.
