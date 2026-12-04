// Dev-server config for the Leaks section screenshot harness (see README.md).
// The repository's own Vite config, with file watching and HMR off: on a small
// container the watcher exhausts inotify walking docs/evidence.
import { loadConfigFromFile, mergeConfig } from 'vite';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../../..');

export default async () => {
  const base = (
    await loadConfigFromFile(
      { command: 'serve', mode: 'development' },
      path.join(ROOT, 'vite.config.ts')
    )
  ).config;
  return mergeConfig(base, {
    root: ROOT,
    cacheDir: path.join(os.tmpdir(), 'player-hud-leaks-harness', ROOT.replace(/[^a-z0-9]+/gi, '-')),
    server: { host: '127.0.0.1', hmr: false, watch: { ignored: ['**/*'] }, fs: { allow: [ROOT] } },
    optimizeDeps: {
      entries: ['docs/player-hud/harness/leaks-harness.html'],
      include: ['react', 'react-dom', 'react-dom/client'],
    },
  });
};
