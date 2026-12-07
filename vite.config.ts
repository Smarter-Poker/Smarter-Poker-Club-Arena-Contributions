import { defineConfig, type Plugin } from 'vite';
import { cpus } from 'node:os';
import react from '@vitejs/plugin-react';
import path from 'path';
import { writeFileSync } from 'fs';
import { viteMediaIdentity } from './scripts/optimize-dist-media.mjs';
import { runtimeInputPlugin } from './scripts/ci/client-runtime-inputs.mjs';
import { nativeBundleRoots } from './scripts/native/bundle-roots.mjs';
import { cssPreloadRetryPlugin } from './scripts/vite-css-preload-retry.mjs';

/**
 * NATIVE BUILD TARGET (2026-09-07, docs/changelog/2026-09-07-capacitor-shell.md)
 *
 * `VITE_NATIVE=1` (`npm run build:native`) produces the bundle the Capacitor
 * shell copies into the iOS and Android apps. Inside that shell the bundle IS
 * the document root, so the base is '/' rather than the web sub-path, and it
 * lands in dist-native/ so it can never be mistaken for, or published as, the
 * web bundle. Without VITE_NATIVE every value below is exactly what it was:
 * the web build is byte-for-byte unaffected by the native target existing.
 *
 * The router basename, the service-worker path and every media address are
 * derived from BASE_URL (src/lib/appBase.ts), so this one switch is the only
 * place the two targets differ at build time.
 */
const NATIVE = process.env.VITE_NATIVE === '1';
const WEB_BASE = '/hub/club-arena/';
const maxParallelFileOps = process.env.ROLLUP_MAX_FILE_OPS
  ? Number(process.env.ROLLUP_MAX_FILE_OPS)
  : process.env.CI
    ? Math.max(4, Math.floor(cpus().length / 2))
    : 20;
// Rollup treats nonpositive limits as unbounded and does not reject NaN.
// Refuse an invalid cap before constructing any build or upload plugin.
if (!Number.isSafeInteger(maxParallelFileOps) || maxParallelFileOps <= 0) {
  throw new Error('ROLLUP_MAX_FILE_OPS must be a positive safe integer.');
}
const mediaIdentity = viteMediaIdentity();

/**
 * STANDALONE DIAMOND TEST ENTRY (2026-09-19)
 *
 * `CA_HTML_ENTRY=diamond-test` builds diamond-test.html (src/diamond-test.tsx,
 * the wallet-free Diamond bonus test games) as a SECOND PASS into the dist the
 * application build just wrote (scripts/build-diamond-test.mjs, from build:ci).
 *
 * It is deliberately not a second Rollup input of the application build. Two
 * inputs make Rollup hoist every module both entries share into a shared
 * chunk, and Vite then links that chunk's stylesheet AHEAD of the
 * application's own. That moved ~45kB of global CSS (the popup shell rules,
 * loading states, animations) from the 72% mark of index.css to before its
 * first byte, the cascade changed for pages the test entry never touches,
 * and the Table Studio pixel baselines went red (run 35458870630). A separate
 * pass leaves the application bundle byte-for-byte what a single-input build
 * produces, so its CSS order, entry chunk and bundle budget are untouched.
 *
 * The pass writes its scripts and styles into dist/assets/ like every other
 * hashed chunk, under a `diamond-test.` name prefix. assets/ is the origin's
 * append-only pool (infra/ca-origin/Caddyfile: served immutable, kept across
 * releases) and the service worker's cache-first directory, so a page a
 * player already has open keeps its chunks through the next release exactly
 * as the arena does. The prefix is what scripts/ci/bundle-size.mjs excludes
 * from the arena's total: no player downloads the test page, so it is not
 * charged to the budget that guards what players download. Raster media
 * keeps the shared identity policy, so artwork both entries import is
 * written once. The native bundle never gets this pass
 * (scripts/build-diamond-test.mjs).
 */
const TEST_ENTRY = process.env.CA_HTML_ENTRY === 'diamond-test';
const CHUNK_PREFIX = TEST_ENTRY ? 'diamond-test.' : '';
const testEntryAssetFileNames = (asset: { names?: string[]; name?: string; source: unknown }) =>
  /\.css$/i.test(asset.names?.[0] || asset.name || '')
    ? `assets/${CHUNK_PREFIX}[name]-[hash]-v6[extname]`
    : mediaIdentity.assetFileNames(asset as Parameters<typeof mediaIdentity.assetFileNames>[0]);

function sourceMapAssetIdentity(): Plugin {
  let policy = '';
  return {
    name: 'source-map-asset-identity',
    renderStart(output) {
      // Rollup appends sourceMappingURL after calculating the chunk hash.
      // Include the actual output policy so linked and hidden maps cannot
      // assign different bytes to the same immutable published URL.
      policy = JSON.stringify({ sourcemap: output.sourcemap });
    },
    augmentChunkHash() {
      return policy;
    },
  };
}

/**
 * ONE IMMER (2026-09-24).
 *
 * recharts 3 declares `immer@^10` and imports exactly one name from it,
 * `castDraft`, an identity function. Its store is built with
 * @reduxjs/toolkit, which declares `immer@^11`, so npm installs two copies
 * and the chart chunk shipped both: immer 11 doing all of the store's work
 * and a second, complete immer 10 whose module-level instance cannot be
 * tree-shaken, kept alive for that one identity function (about 3kB gzipped
 * of the whole-app ceiling in scripts/ci/bundle-size.mjs, which exists to
 * catch exactly this: one library arriving twice).
 *
 * Every bare `immer` import therefore resolves to the copy the toolkit
 * itself resolves. Nothing else in the app imports immer, `castDraft` is
 * `(value) => value` in both majors, and the toolkit's own imports are left
 * to the normal resolver. Build only: dev serving pre-bundles dependencies
 * separately and the duplicate costs nothing there.
 */
function oneImmer(): Plugin {
  let toolkitImmer: Promise<string | null> | null = null;
  return {
    name: 'one-immer',
    apply: 'build',
    enforce: 'pre',
    async resolveId(source, importer) {
      if (source !== 'immer' || !importer || importer.includes('/@reduxjs/toolkit/')) return null;
      toolkitImmer ??= this.resolve('@reduxjs/toolkit', path.resolve(__dirname, 'package.json'), {
        skipSelf: true,
      }).then(async (toolkit) =>
        toolkit ? ((await this.resolve('immer', toolkit.id, { skipSelf: true }))?.id ?? null) : null
      );
      return (await toolkitImmer) ?? null;
    },
  };
}

// https://vite.dev/config/
export default defineConfig({
  base: NATIVE ? '/' : WEB_BASE,
  plugins: [
    react({ jsxImportSource: '@arena-display' }),
    sourceMapAssetIdentity(),
    cssPreloadRetryPlugin(),
    oneImmer(),
    mediaIdentity.plugin,
    runtimeInputPlugin(TEST_ENTRY ? 'diamond' : 'app', __dirname),

    /**
     * ENTRY MODULE MANIFEST — what every player downloads before first paint.
     *
     * scripts/ci/entry-chunk-delta.mjs gates the module list of the entry
     * chunk against a committed baseline, so operator-only code cannot drift
     * into first paint unnoticed (it did on 2026-09-01, at a cost of ~190kB
     * raw). It originally read that list out of the entry chunk's sourcemap,
     * which depended on maps that are not part of published application output.
     *
     * Rollup already knows the answer, so ask it. Written on writeBundle
     * rather than emitted into the bundle so the list never ships to players.
     */
    {
      name: 'entry-module-manifest',
      writeBundle(_options: unknown, bundle: Record<string, unknown>) {
        const chunk = Object.values(bundle).find(
          (c) =>
            (c as { type?: string; isEntry?: boolean }).type === 'chunk' &&
            (c as { isEntry?: boolean }).isEntry &&
            (c as { facadeModuleId?: string }).facadeModuleId?.endsWith('/index.html')
        ) as { fileName?: string; modules?: Record<string, unknown> } | undefined;
        if (!chunk?.modules) return;
        const modules = Object.keys(chunk.modules)
          .map((id) => id.replace(/\\/g, '/'))
          .filter((id) => id.includes('/src/') && !id.includes('/node_modules/'))
          .map((id) => 'src/' + id.slice(id.lastIndexOf('/src/') + 5))
          .filter((id) => !id.includes('\0'))
          .sort();
        writeFileSync(
          path.resolve('.entry-modules.json'),
          JSON.stringify({ entry: chunk.fileName, modules }, null, 2) + '\n'
        );
      },
    },
  ],
  resolve: {
    alias: {
      '@arena-display/jsx-runtime': path.resolve(
        __dirname,
        './src/lib/arenaDisplay/jsx-runtime.ts'
      ),
      '@arena-display/jsx-dev-runtime': path.resolve(
        __dirname,
        './src/lib/arenaDisplay/jsx-dev-runtime.ts'
      ),
      '@arena-display': path.resolve(__dirname, './src/lib/arenaDisplay/index.ts'),
      '@': path.resolve(__dirname, './src'),
      '@components': path.resolve(__dirname, './src/components'),
      '@lib': path.resolve(__dirname, './src/lib'),
      '@hooks': path.resolve(__dirname, './src/hooks'),
      '@stores': path.resolve(__dirname, './src/stores'),
      '@types': path.resolve(__dirname, './src/types'),
      '@services': path.resolve(__dirname, './src/services'),
      '@arena': path.resolve(__dirname, './src/arena'),
    },
  },
  server: {
    port: 5173,
    host: true,
    // App.tsx intentionally requests the slashless Club Arena scope so the
    // World Hub's `/hub/club-arena` entry URL is controlled. Match the
    // production Vercel header in local/E2E serving; without it Chromium
    // rejects the first registration and emits a console error before the
    // default-scope fallback succeeds.
    headers: {
      'Service-Worker-Allowed': '/hub/club-arena',
    },
    /* Uploaded ad creatives are stored as same-origin paths
       (`/ad-creatives/club/<id>/<file>`); in production the World Hub
       rewrites that prefix to the `ad-creatives` storage bucket. The dev
       server does the same so a club owner's preview and the live rotator
       show the same picture locally. */
    proxy: {
      '/ad-creatives': {
        target: (
          process.env.VITE_STORAGE_CDN_URL ||
          process.env.VITE_SUPABASE_URL ||
          'https://kuklfnapbkmacvwxktbh.supabase.co'
        ).replace(/\/+$/, ''),
        changeOrigin: true,
        rewrite: (reqPath) =>
          process.env.VITE_STORAGE_CDN_URL
            ? reqPath.replace(/^\/ad-creatives/, '/ad-creatives')
            : reqPath.replace(/^\/ad-creatives/, '/storage/v1/object/public/ad-creatives'),
      },
    },
  },
  define: {
    // Prevent process errors in browser
    'process.env': {},
    // Native only: the bundle's own top-level entries, so the picture shim
    // (src/lib/native/hubPictureShim.ts) loads every OTHER root-relative
    // picture from the World Hub. The web build defines nothing new.
    ...(NATIVE
      ? {
          __NATIVE_BUNDLE_ROOTS__: JSON.stringify(
            nativeBundleRoots(path.resolve(__dirname, 'public'))
          ),
        }
      : {}),
  },
  // Strip console.log/debug/debugger in production builds.
  // console.warn and console.error are preserved for operational diagnostics.
  esbuild: {
    drop: process.env.NODE_ENV === 'production' ? ['debugger'] : [],
    pure:
      process.env.NODE_ENV === 'production' ? ['console.log', 'console.debug', 'console.info'] : [],
  },
  build: {
    outDir: NATIVE ? 'dist-native' : 'dist',
    // The second pass lands in the dist the application build just wrote.
    ...(TEST_ENTRY ? { emptyOutDir: false, copyPublicDir: false } : {}),
    // Compress each emitted chunk without moving lazy modules into startup.
    // Keep CI resource usage bounded; Rollup owns the unchanged module graph.
    minify: 'terser',
    terserOptions: {
      maxWorkers: 2,
      compress: { passes: 2 },
      format: { comments: 'some' },
    },
    // Neither web nor native publication needs source maps.
    sourcemap: false,
    rollupOptions: {
      // The application build keeps Vite's single default input, index.html.
      // The standalone test entry is its own pass; see TEST_ENTRY above.
      ...(TEST_ENTRY ? { input: path.resolve(__dirname, 'diamond-test.html') } : {}),
      // This isolated Rabbit Hunt entry is only in the existing throwaway
      // financial harness build. The production publisher never sets its flag.
      ...(!TEST_ENTRY && process.env.VITE_FINANCIAL_DECISION_TEST_HARNESS === 'true'
        ? {
            input: [
              path.resolve(__dirname, 'index.html'),
              path.resolve(__dirname, 'tests/browser/fixtures/rabbit-flow/index.html'),
            ],
          }
        : {}),
      // Rollup defaults to 1000 concurrent file operations. Our intended
      // local cap is 20; shared CI hosts use half their CPUs, with a floor of 4.
      // This is a Rollup input option, so it belongs inside rollupOptions.
      // At the Vite build root it was ignored and the cap never took effect.
      maxParallelFileOps,
      output: {
        // 2026-04-15 cache-bust: append a build-time tag to every emitted
        // file's name so that v5-broken immutable caches on users' browsers
        // are bypassed. Vite's default content hash alone can't help here
        // because vendor chunks' content is unchanged — the tag forces a
        // brand-new URL even when content hash would otherwise match.
        entryFileNames: `assets/${CHUNK_PREFIX}[name]-[hash]-v6.js`,
        chunkFileNames: `assets/${CHUNK_PREFIX}[name]-[hash]-v6.js`,
        assetFileNames: mediaIdentity.assetFileNames,
        ...(TEST_ENTRY ? { assetFileNames: testEntryAssetFileNames } : {}),
        manualChunks(id: string) {
          // ── Vendor Splits (safe — no circular dependencies) ──
          if (id.includes('node_modules/react-dom')) return 'vendor-react';
          if (id.includes('node_modules/react-router')) return 'vendor-react';
          if (id.includes('node_modules/react/')) return 'vendor-react';
          if (id.includes('node_modules/@supabase/')) return 'vendor-supabase';
          // NOTE: recharts/d3 NOT manually chunked — they depend on React,
          // creating circular chunk deps (vendor-react ↔ vendor-charts).
          // Let Vite co-locate them naturally with their React dependency.
          if (id.includes('node_modules/framer-motion')) return 'vendor-motion';
          // ── Application code: let Vite handle splitting naturally ──
          // DO NOT manually chunk services, core, hooks, stores, or common components.
          // These layers have bidirectional imports (MasterBus ↔ services, common → core/services)
          // that create circular chunk dependencies, causing runtime module loading failures.
          // Vite's default splitting handles this correctly by co-locating tightly coupled modules.
        },
      },
    },
    chunkSizeWarningLimit: 600,
  },
});
