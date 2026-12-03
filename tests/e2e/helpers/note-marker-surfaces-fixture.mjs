/**
 * One browser bundle per family of note-marker surfaces
 * (tests/e2e/css/note-markers-fit-their-rows.spec.ts).
 *
 * Each family file under tests/e2e/support/noteMarkerSurfaces/ imports the
 * real stylesheets of its surfaces and either mounts the real component or
 * prints the component's own row markup around the real PlayerNoteMarker.
 * Only the note lookup and account I/O are stubbed: a player id that starts
 * with "noted" carries a note, nobody else does. A family is its own bundle
 * so two pages' global class names never meet in one document.
 */
import { build } from 'esbuild';

const bundles = new Map();

const STUBS = {
  lookup: `
    export const useNoteMarkerLookup = (options) => (id) =>
      options && options.anonymous
        ? null
        : typeof id === 'string' && id.startsWith('noted')
          ? (globalThis.__NOTE_COLOR ?? 'none')
          : null;
    export default useNoteMarkerLookup;`,
  auth: 'export const useAuthUser=()=>({user:null});',
  sound:
    'export const soundService=new Proxy({},{get:()=>()=>{}});export const haptic=new Proxy({},{get:()=>()=>{}});',
};

export function noteMarkerSurfacesFixture(family) {
  if (!bundles.has(family))
    bundles.set(
      family,
      build({
        stdin: {
          resolveDir: process.cwd(),
          loader: 'tsx',
          contents: `
            import { flushSync } from 'react-dom';
            import { createRoot } from 'react-dom/client';
            import './src/styles/club-engine.css';
            import './src/styles/animations.css';
            import './src/styles/metallic-popups.css';
            import Family from './tests/e2e/support/noteMarkerSurfaces/${family}';
            let root = null;
            window.mountFamily = (noted) => {
              if (root) root.unmount();
              root = createRoot(document.getElementById('root'));
              flushSync(() => root.render(<Family noted={noted} />));
            };
          `,
        },
        bundle: true,
        loader: { '.png': 'file', '.jpg': 'file', '.webp': 'file', '.svg': 'file' },
        assetNames: 'note-art/[name]-[hash]',
        jsx: 'automatic',
        write: false,
        outdir: process.env.TMPDIR || process.cwd(),
        format: 'iife',
        define: {
          'import.meta.env':
            '{"DEV":false,"BASE_URL":"/","VITE_NATIVE":"0","VITE_SUPABASE_URL":"https://fixture.invalid","VITE_SUPABASE_ANON_KEY":"fixture"}',
        },
        external: ['/assets/*', '/fonts/*', 'https://*', '@capacitor/haptics'],
        plugins: [
          {
            name: 'no-account-io',
            setup(b) {
              b.onResolve({ filter: /\/useNoteMarkerLookup$/ }, () => ({
                path: 'lookup',
                namespace: 'fixture',
              }));
              b.onResolve({ filter: /useAuthUser$/ }, () => ({
                path: 'auth',
                namespace: 'fixture',
              }));
              b.onResolve({ filter: /\/SoundService$/ }, () => ({
                path: 'sound',
                namespace: 'fixture',
              }));
              b.onLoad({ filter: /.*/, namespace: 'fixture' }, ({ path }) => ({
                contents: STUBS[path],
              }));
            },
          },
        ],
        logLevel: 'silent',
      }).then((result) => ({
        javascript: result.outputFiles.find((f) => f.path.endsWith('.js')).text,
        css: result.outputFiles.find((f) => f.path.endsWith('.css'))?.text ?? '',
        assets: Object.fromEntries(
          result.outputFiles
            .filter((f) => f.path.includes('/note-art/'))
            .map((f) => [f.path.slice(f.path.lastIndexOf('/note-art/')), Buffer.from(f.contents)])
        ),
      }))
    );
  return bundles.get(family);
}
