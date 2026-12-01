# tests/prestage-publishes-immutable-ghcr-image.law.test.ts

Guards immutable GHCR candidate image publication in engine-release-prequalification.yml prestage with least-privilege packages:write, clean logout, fail-open behavior on GHCR outage, end-to-end prestage.json resolution by resolve-prestaged-image.py, and honest GHCR digest extraction in read-engine-prequalification.py.
