# Pin the official multi-architecture Node 22 slim manifest. A mutable base tag
# made the same protected-main SHA produce different engine bytes on rebuild.
FROM node:22-slim@sha256:83f487e0a63425e5b4d146fb5e5be574bcbe1b7b843d3ebafdd95eaf7767a7e5 AS public-hist215-native

# Compile the maintained numeric kernel for the receiving Linux architecture
# and Node's stable N-API. The runtime image contains neither a workstation
# binary nor a compiler. Compiler/network work is confined to image creation.
RUN apt-get update && apt-get install -y --no-install-recommends g++ \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /native-build
COPY native/public_hist215_wtl.cc ./native/public_hist215_wtl.cc
COPY scripts/build-public-hist215-native.mjs ./scripts/build-public-hist215-native.mjs
RUN node scripts/build-public-hist215-native.mjs

# Build the legacy census from maintained source with this exact Linux Node/V8
# image. Its ABI-specific binary and provenance remain an inseparable image pair.
COPY scripts/native/legacy-census.cc ./scripts/native/legacy-census.cc
COPY scripts/native/build-legacy-census.mjs ./scripts/native/build-legacy-census.mjs
COPY scripts/legacy-engine-checkpoint.mjs ./scripts/legacy-engine-checkpoint.mjs
RUN node scripts/native/build-legacy-census.mjs --headers=/usr/local/include/node --output=/native-build/native/legacy-census/legacy-census.node

# Multi-stage TypeScript builder: install devDependencies and compile dist/
# outside the final runtime image so ~450 MB of devDependencies (typescript,
# vitest, esbuild, etc.) are never baked into lower runtime OverlayFS layers.
FROM node:22-slim@sha256:83f487e0a63425e5b4d146fb5e5be574bcbe1b7b843d3ebafdd95eaf7767a7e5 AS builder

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --include=dev --no-audit --no-fund

COPY tsconfig.json tsconfig.runtime.json tsconfig.emit.json ./
COPY src/ ./src/

# Exact-source release preflight performs the full typecheck and tests in CI.
# Emit every runtime root here without loading dependency type declarations or
# repeating that memory-heavy check on the game host. The emit project inherits
# the complete runtime roots; it does not select or omit application modules.
# Resource CI compares every emitted runtime file to the full checked build.
# The runtime project omits unit-test entrypoints and unused declarations.
# Full test compilation and execution remain in the exact-source CI preflight.
# The 1024 MiB V8 heap leaves native/compiler and BuildKit room inside the
# canonical 2048 MiB no-swap builder. On 2026-10-09 the emit outgrew a 512 MiB
# heap; it completes at 544 MiB and peaks near 830 MiB RSS. The first bounded
# Linux build at this heap peaked at 1261 MiB of cgroup memory including page
# cache, so the heap sits 88% and the builder 62% above the measured need.
# Resource CI proves exact runtime output.
RUN ulimit -c 0 && node --max-old-space-size=1024 ./node_modules/typescript/bin/tsc --project tsconfig.emit.json

FROM node:22-slim@sha256:83f487e0a63425e5b4d146fb5e5be574bcbe1b7b843d3ebafdd95eaf7767a7e5

WORKDIR /app

# Copy package files and install ONLY production dependencies directly in the
# final runtime stage. Chain `npm prune --omit=dev` and npm cache cleanup in the
# same RUN layer so any stale non-dev lockfile flags and /root/.npm never enter
# a committed runtime layer (tests/operations/engine-image-dependencies.mjs).
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund \
    && npm prune --omit=dev --no-audit --no-fund \
    && rm -rf /root/.npm
# Ship the committed lockfile byte for byte (2026-11-11). `npm prune` rewrites
# package-lock.json (it adds dev flags the committed file lacks) while leaving
# the installed production tree exactly the locked set; held-out feature
# admission hashes /app/package-lock.json against the qualified plan, so the
# image carries the committed bytes. The pruned tree itself is unchanged.
# tests/operations/engine-build-resource-proof.py checks both in the built image.
COPY package-lock.json ./

# Copy compiled runtime output from the builder stage.
COPY --from=builder /app/dist ./dist

# 2026-11-05 EVERY HASHED POLICY SOURCE SHIPS. The Horse phase authorities
# recompute their policy digests at boot from the exact bytes of every file in
# HORSE_REFERENCE_DECISION_SOURCE_FILES (and the per-phase lists), read from
# /app/<path>. Dan's 2026-10-26 forced activation issues an authority only
# when that digest exists. #8605 added the native public215 kernel source and
# its build script to the hashed list; they were compiled in the builder stage
# above and never copied here, so from release 67bc0e85 (Nov 5 01:57Z) every
# digest read threw, every digest was null and phases 8, 10, 11, 12, 13 and 14
# silently fell to shadow. The reviewed source bytes are copied from the build
# context (not the builder stage) so the digest hashes exactly what main holds.
# OmahaMathCore tables also read from /app/src/ beside /app/dist/.
# aHashedPolicySourceShipsInTheEngineImage.law.test.ts resolves every hashed
# path against this stage's COPY set, and the gate below fails the image build
# on any unreadable path.
COPY src/ ./src/
COPY native/public_hist215_wtl.cc ./native/public_hist215_wtl.cc
COPY scripts/build-public-hist215-native.mjs ./scripts/build-public-hist215-native.mjs
COPY --from=public-hist215-native /native-build/native/build/public_hist215_wtl.node ./native/build/public_hist215_wtl.node
COPY --from=public-hist215-native /native-build/native/legacy-census/ ./native/legacy-census/
COPY scripts/legacy-census-scale-fixture.mjs ./native/legacy-census/scale-fixture.mjs
COPY scripts/legacy-engine-checkpoint.mjs scripts/legacy-census-scale-composition.mjs ./native/legacy-census/
# Committed admission evidence for the Horse Brain protected release selections
# (qualification, strength and completion records). The image is built from the
# server tree alone, so these are the only copies the running engine can read;
# repositoryEvidenceReader reads /app/release-evidence/ first.
COPY release-evidence/ ./release-evidence/

# Refuse to ship an image whose policy digests cannot be computed: every path
# any phase digest hashes must be readable at /app/<path> inside the final
# runtime stage (see above).
RUN node dist/engine/horsePolicySourcesShippedMain.js

# Run
ENV NODE_ENV=production
ENV ENGINE_ALERT_JOURNAL_DIR=/var/lib/club-arena/engine-alerts
# The release seal requires this image's journal to live on the durable host
# bind mount, including when the canonical recovery path starts the image.
LABEL sp.alert-journal.schema=1
# 2026-08-30: Node tried IPv6 first to Supabase on a host with no IPv6 route,
# burning ~40s per fresh connection while the client's deadline was 15s —
# every request on a new socket aborted as supabase_timeout and the platform
# stopped dealing. Measured in-container: 43,121ms default vs 82ms with this
# flag. Baked here so the fix survives any .env rewrite.
# 2026-11-02: an explicit main-isolate heap ceiling. Node 22's default on
# engine-01 is 4144 MB, and eed06fe5 died 15 times in 72 hours on "Ineffective
# mark-compacts near heap limit" while retired table engines piled up (fixed at
# the root by #8692 and pinned by aRetiredTableEngineIsCollectable.law.test.ts).
# This is headroom, not the fix: the host has 61 GB, the serving heap of a
# healthy engine sits near 1 GB, and a heap that grows anyway now has 2 GB more
# room before V8 gives up. An explicit --max-old-space-size on a command line
# (every docker exec probe passes its own) still overrides this value.
# 2026-11-05 (Dan): the engine gets two to three times the memory it will
# ever need, so a growing heap is an alert and a daily-window hand-off, never a
# crash. Main isolate: 12 GB (serving heap 1.5 to 2.1 GB on 71087373, 6x).
# Horse decision workers carry their own 3 GB each (client.ts resourceLimits).
# 12 + 8 x 3 = 36 GB of V8 on a 64 GB host with 47 GB free at the 12 GB RSS
# worst case measured 2026-11-05.
ENV NODE_OPTIONS="--dns-result-order=ipv4first --max-old-space-size=12288"
EXPOSE 8080

# 2026-08-15 DEPLOY VERIFIABILITY.
# Before this, /health reported version:"local" in production — the running
# engine could not tell you which commit it was built from, so a deploy that
# silently reused a stale image was indistinguishable from a successful one.
# Baked as a build ARG (not a `docker run -e`) so the SHA is a property of the
# IMAGE: any container started from it — by the deploy, by autoheal, by the
# host supervisor — reports the same truthful value.
ARG GIT_COMMIT_SHA=unknown
ENV GIT_COMMIT_SHA=$GIT_COMMIT_SHA
# The release seal reads identity from image metadata, not from the mutable
# runtime environment.  An env file can override ENV, but it cannot rewrite an
# OCI label on an already-built image.
LABEL org.opencontainers.image.revision=$GIT_COMMIT_SHA
# Advertises that this image binds the isolated loopback /livez liveness server
# on PORT+10000 (or INTERNAL_LIVENESS_PORT). engine-up.sh gates its /livez
# --health-cmd override on this label so rolling back to any pre-/livez sealed
# image preserves the legacy /health probe.
LABEL sp.engine.livez="1"

# 2026-08-15 SELF-HEALING. Without a HEALTHCHECK, Docker's only restart trigger
# is process exit — so a process that is up but wedged (every table frozen) was
# invisible to the supervisor forever. `liveness` goes 'dead' when any table
# with 2+ dealable seats has made no progress for 2 minutes, or when the
# discovery loop has stalled. Three consecutive failures => Docker restarts the
# container under --restart always. A frozen platform now recovers itself in
# about a minute with no human involved.
#
# 2026-08-23: PROBE 0.0.0.0, NOT 127.0.0.1. `httpServer.listen(PORT)` passes no
# host, so Node binds the unspecified address and answers on :: in a dual-stack
# container -- the IPv4 loopback probe was refused every single time. Docker
# marked the container unhealthy, sp-autoheal (which watches the autoheal=true
# label) killed it, --restart always brought it back, and it churned on a ~5
# minute cycle. A healthy engine executed by its own self-healing, voiding every
# in-flight hand on every restart.
# A busy single-threaded event loop has delayed even this lightweight endpoint
# beyond five seconds while the engine was still progressing. Because autoheal
# acts on this verdict by restarting every live table, keep a 15-second probe
# budget and a five-minute cold-start grace. Docker ends its built-in start
# period after the first successful probe, so the command also reads PID 1's
# Linux start time and returns healthy for the full first 300 seconds. That
# prevents an early success followed by load-ramp timeouts from defeating the
# grace. Once grace clears, three failures still identify a sustained wedge in
# roughly one minute. Linux exposes /proc stat start time in USER_HZ (100 Hz).
HEALTHCHECK --interval=20s --timeout=15s --start-period=300s --retries=3 \
  CMD node -e "const fs=require('fs');const s=fs.readFileSync('/proc/1/stat','utf8');const f=s.slice(s.lastIndexOf(')')+2).trim().split(' ').filter(Boolean);const u=Number(fs.readFileSync('/proc/uptime','utf8').split(' ')[0]);const a=u-Number(f[19])/100;if(a<300)process.exit(0);const m=Number(process.env.PORT||8080);const raw=(process.env.INTERNAL_LIVENESS_PORT||'').trim().toLowerCase();const off=raw==='0'||raw==='off'||raw==='false'||raw==='none';const r=Number(raw||0);const p=off?0:(Number.isInteger(r)&&r>=1&&r<=65535&&r!==m)?r:(m+10000<=65535?m+10000:m-10000);fetch(p===0?'http://127.0.0.1:'+m+'/health':'http://127.0.0.1:'+p+'/livez').then(r=>r.json()).then(j=>{const l=j.liveness;process.exit(j.running===true&&(l==='ok'||l==='standby')?0:1)}).catch(()=>process.exit(1))"

# 2026-12-01 (incident 5dce66d5): Pass serving V8 flags directly on the node
# command line so Docker --env-file (which overrides image ENV NODE_OPTIONS
# after image layering; observed live on ca-engine with
# NODE_OPTIONS=--dns-result-order=ipv4first clamping heapLimitMb to 4,345 MB
# instead of 12,288 MB) can never silently strip --max-old-space-size=12288 or
# --max-semi-space-size=64.
# --max-semi-space-size=64 (vs Node's 16 MB default) keeps 1-2 s in-flight
# request/RPC/decision objects in Young Generation so they die in fast minor
# scavenges rather than promoting into Old Space and driving 575-887 ms
# Mark-Sweep-Compact pauses every 10-12 s during prime time.
CMD ["node", "--dns-result-order=ipv4first", "--max-old-space-size=12288", "--max-semi-space-size=64", "dist/index.js"]
