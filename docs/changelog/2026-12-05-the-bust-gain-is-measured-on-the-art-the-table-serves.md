# The bust gain is measured on the art the table serves (2026-12-05)

Lane: club-arena-client

## What was wrong

The Post-Deploy E2E step "Certify live-table continuity against the exact
serving engine" failed on some runs and passed on others (failed: 47247083652,
47253176777, 47258572730, 47399708347, 47407801662, 47417214284, 47535342821,
47544815754; passed: 47261214251, 47274283388, 47286264269, 47312477242,
47421470707, 47534251165). The failing message, on a watched nine-seat phone
table: `below the approved size: 3:139.0<140.0 4:139.0<140.0 ...` (131.3 against
132.0 on the shorter phone).

It depended on who sat in the bottom chair. Run 47534251165 had an android
there and every opponent painted 140.0px. Run 47544815754 had a physicist there
and six opponents painted 139.0px, at every phone width (140.9 against 141.8 on
the tall ones, which still cleared their floor).

The table sizes its ring to the bottom chair's painted character
(`opponentAvatarLayout.ts`: an opponent is scaled to the reference's painted
subject, capped at the reference's circle). `--sp-bust-gain` exists so every
library character's painted subject is the same share of its slot. It was
generated from the 1x file (125x170, any alpha above 0). The table serves and
reads the @2x file (250x340, alpha above 12), and a subject edge lands on a
different row of each:

| character | 1x rows | 2x rows | gain (1x) | drawn subject at 2x |
| --------- | ------- | ------- | --------- | ------------------- |
| library   | 151/170 | 303/340 | 1.0       | 89.12%              |
| physicist | 141/170 | 281/340 | 1.071     | 88.52%              |

So a drawn physicist was 0.68% shorter than a 1.0 character, and every
opponent matched to it lost that 0.68%: 140.0px became 139.0px. The same held,
by up to 1.0%, for the characters that carry a gain.

## What changed

- `scripts/measure-bust-art.py` measures the file the table serves
  (`<name>@2x.webp`, the 1x file only when there is no retina one) at the
  alpha the table reads (above 12), and writes gains to four places.
- `src/components/table/bustArtGain.ts` and
  `scripts/data/bust-art-measurements.json` regenerated from the 100 production
  assets (each file's sha256 checked against the recorded 1x and retina hashes
  before measuring). 23 gains move, the largest by 1.0% (angel 1.049 to
  1.0594); physicist is 1.0783. The other 77 characters stay at 1.0.
- `tests/unit/bustArtGain.test.ts`: the generator measures the served file at
  the table's threshold, and every character lands within 0.05% of the library
  (0.07px at 140px). The old table fails it by 0.68%.

No floor, tolerance or proof changed.

## Tested

- The new unit tests fail on the old table and pass on the new one.
- The arithmetic of the failing run: with gain 1.0783 the physicist's drawn
  subject is 89.12% (281/340 x 1.0783), the match returns the cap, and the
  ring paints 52px x 1.5835 x 1.7 = 139.98px against a floor of 140 less 0.5.
- Not proved before merge: the live proof needs the production fixture
  account, and a physicist (or another gain character) in the bottom chair.
