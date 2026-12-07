#!/usr/bin/env node
// Prints the generated index of docs/horse-root-causes.d/ (sections by group, guards, open gaps). Never committed:
// a committed generated file would be one more line every PR edits.   node scripts/horse-root-causes-index.mjs [--out <path outside the repo>]
import { writeFileSync } from 'node:fs';
import { renderIndex } from './horse-root-causes-lib.mjs';
const i = process.argv.indexOf('--out');
const text = renderIndex(process.cwd());
if (i > 0) writeFileSync(process.argv[i + 1], text);
else process.stdout.write(text);
