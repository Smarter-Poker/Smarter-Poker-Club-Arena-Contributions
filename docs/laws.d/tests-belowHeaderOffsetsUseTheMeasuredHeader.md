# tests/belowHeaderOffsetsUseTheMeasuredHeader.law.test.ts

Anything placed below the global header reads the measured --ca-global-header-height, never env(safe-area-inset-top) plus a guessed header height; table pages and the toast layer are allowlisted with reasons.
