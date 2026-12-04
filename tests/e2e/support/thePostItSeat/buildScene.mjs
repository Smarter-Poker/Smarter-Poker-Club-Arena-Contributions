/**
 * Bundles the seat post-it scene and its stylesheets for
 * tests/e2e/css/the-post-it-is-never-under-the-plate.spec.ts. Plain .mjs so the spec and a
 * dev probe can both import it. src/lib/supabase.ts is swapped for the
 * offline stand-in beside this file; stylesheets are read from disk in the
 * app's own cascade order (the global sheets, then every sheet the bundled
 * components import, then the table's visual hotfix sheet last, as TablePage
 * loads it).
 */
import { build } from 'esbuild';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));

const GLOBAL_SHEETS = [
  'src/styles/club-engine.css',
  'src/styles/animations.css',
  'src/styles/metallic-popups.css',
  'src/styles/reducedMotion.css',
  'src/components/table/ControlThemeTokens.css',
  'src/styles/table-design-tokens.css',
  'src/pages/MultiTablePage.css',
  'src/pages/TablePage.css',
  'src/components/table/TableChat.css',
];
const LAST_SHEETS = ['src/components/table/TableVisualHotfix.css'];

const offline = {
  name: 'seat-scene-offline',
  setup(b) {
    b.onResolve({ filter: /supabase$/ }, (args) => {
      if (args.importer.startsWith(HERE)) return undefined;
      const full = resolve(args.resolveDir, args.path);
      return /[\\/]src[\\/]lib[\\/]supabase$/.test(full)
        ? { path: resolve(HERE, 'supabaseStub.ts') }
        : undefined;
    });
  },
};

let cached;
export function buildSeatScene(root) {
  cached ??= build({
    entryPoints: [resolve(HERE, 'scene.tsx')],
    absWorkingDir: root,
    bundle: true,
    write: false,
    jsx: 'automatic',
    metafile: true,
    format: 'iife',
    platform: 'browser',
    outfile: 'seat-scene.js',
    logLevel: 'silent',
    plugins: [offline],
    loader: {
      '.css': 'empty',
      '.png': 'dataurl',
      '.webp': 'dataurl',
      '.svg': 'dataurl',
      '.jpg': 'dataurl',
      '.mp3': 'empty',
      '.wav': 'empty',
    },
    banner: { js: 'var __seatSceneGlob = function () { return {}; };' },
    define: {
      'import.meta.glob': '__seatSceneGlob',
      'import.meta.env': JSON.stringify({
        VITE_SUPABASE_URL: 'https://offline.fixture',
        VITE_SUPABASE_ANON_KEY: 'fixture',
        BASE_URL: '/hub/club-arena/',
        DEV: false,
        PROD: true,
        MODE: 'test',
      }),
      'process.env.NODE_ENV': '"production"',
    },
  }).then((built) => {
    const componentSheets = Object.keys(built.metafile.inputs).filter(
      (f) => f.endsWith('.css') && !LAST_SHEETS.includes(f)
    );
    const sheets = [...new Set([...GLOBAL_SHEETS, ...componentSheets]), ...LAST_SHEETS];
    const readStyle = (file) =>
      readFileSync(resolve(root, file), 'utf8').replace(
        /^\s*@import\s+(?:url\()?['"]([^'"]+)['"]\)?[^;]*;/gm,
        (_, imported) =>
          imported.startsWith('http')
            ? ''
            : readStyle(resolve(dirname(resolve(root, file)), imported))
      );
    return {
      js: built.outputFiles.find((f) => f.path.endsWith('.js')).text,
      css: sheets.map(readStyle).join('\n'),
      sheets,
    };
  });
  return cached;
}
