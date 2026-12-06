# tests/alert-rules-have-verified-owners.law.test.ts

Every active alert in `infra/monitoring/alert-rules.yml` is mapped in `infra/monitoring/alert-owners.json` to an owning repo, existing on-disk source paths, verification command, and incident class.
