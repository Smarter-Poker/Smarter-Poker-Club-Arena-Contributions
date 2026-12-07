# Horse Root-Cause Sections (one file per section)

The method is in `docs/HORSE-OPTION-ROOT-CAUSES-AND-GUARDS.md` (read it first). The sections it asks for live here, one file each.

## Adding a section

1. Create ONE new file `docs/horse-root-causes.d/<slug>.md` (lowercase words joined by hyphens; the file name is the section's id). Do not number it, and do not touch any other section file, the method file or a list.
2. Front matter, then the section:

```
---
group: Over-Folding In PLO
options: [omahaExampleOptionName]
guards: [anOmahaExampleOption.law.test.ts]
---
### omahaExampleOptionName (PR #NNNNN)

- Symptom: ...
- Why and how: ...
- Fix: ...
- Guard: ...
- Gap (open): ...
```

`options` names the registered options the section is about; a process defect with no option says `options: []` and `kind: process`. `guards` names test files that exist (bare names are looked up in the usual test folders). Open gaps are "- Gap (open):" lines of the section they belong to; there is no shared gap list.

3. `node scripts/horse-root-causes-index.mjs` prints the index (every section by group, its guards and its open gaps). It is generated and never committed.

## Legacy sections

The sections that lived in the method file until 2026-12-05 were moved here verbatim (`LEGACY-MANIFEST.json`; the method file keeps a frozen table of their old ids "P1" to "P27"). The moved text stays whole: add to a legacy section after its text, never inside it. A legacy section that named no guard says `guards: [none]`; a new section always names one.

## An option PR opened before the directory

After merging main, run `node scripts/horse-root-causes-split.mjs --from <your branch's copy of the old method file>`: it writes your new sections here as new files (no P id) and leaves everything already here alone. Then take main's version of the method file, the record law and SecondLookIsNotLive.test.ts. The open gaps your branch added to the old numbered list go into your section file as "- Gap (open):" lines.
