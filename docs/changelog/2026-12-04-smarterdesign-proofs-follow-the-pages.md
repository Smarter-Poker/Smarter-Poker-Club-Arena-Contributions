# The #SmarterDesign proofs follow the pages (2026-12-04)

Three Post-Deploy E2E proofs failed on every run (job 144753724867). In each
case production was fine: the proof was still checking how the page used to
be built.

- **Financial Admin** (`financial-admin-deep.spec.ts`). The proof read the
  chrome-case rim from `::before`. Both chrome cases (`.sc.sc--sd.sc--sd` and
  `.arena-case`) now paint the rim on the element itself, because iOS Safari
  dropped `::before` frames. `::before` is `content: none`, so the proof got
  `none` back. Both checks now read the element through one `chromeCaseRim`
  helper.
- **Table Management** (`production-table-management.spec.ts`). Two tests
  expected Table Config inside the painted spade frame. Since Dan's
  2026-11-27 #SmarterDesign ruling, Table Config is its own arena chrome case
  (`table-config-page__case`). The tests now expect no painted frame and
  exactly that one case.
- **Daily Challenges at 200 percent text**
  (`daily-challenges-accessibility-responsive.spec.ts`). The proof measured
  every child of each mission frame and footer. The Arena rewards workspace
  (#12659) hides the painted bevel and ornament spans with `display: none`,
  and a hidden span reports a zero rect at the viewport origin, so it looked
  like it had escaped its frame. The proof now measures only children that
  render a box. It also names each escapee instead of reporting one boolean,
  so a real overflow says which element it was.

Pinned to the page source by
`tests/a-chrome-case-proof-reads-where-the-rim-is-painted.law.test.ts`.
Browser specs cannot run in the authoring container. The changes were
checked against the shipped CSS and components, and the next post-deploy run
is the live check.
