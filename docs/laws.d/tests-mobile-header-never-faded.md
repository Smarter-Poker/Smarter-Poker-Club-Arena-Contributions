# tests/mobile-header-never-faded.law.test.ts

Club Arena `index.html` must declare `apple-mobile-web-app-status-bar-style` as opaque `black` (never `black-translucent`), `GlobalHeader.tsx` and `GlobalHeader.module.css` must render the approved header artwork directly with zero `.frameFinish` dark overlay, zero `clip-path`, zero `backdrop-filter` / `-webkit-backdrop-filter` / `filter` / `mask-image`, and reset `isNavigatingAway` on `pageshow` for iOS Safari bfcache, and `src/styles/globals.css` must paint an explicit opaque dark background on `html` (Dan 2026-11-28).
