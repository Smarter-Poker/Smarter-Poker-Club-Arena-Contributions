/**
 * Bust-art size correction — regression cover for the 2026-08-23 giant viking.
 *
 * The bug: `--sp-bust-gain` was two entries typed by hand, `viking: 2` and
 * `chef: 2`, written from a four-character sample. The chef is genuinely small
 * (71% of its canvas). The viking is the 6th LARGEST asset of 100 at 95%, so
 * 2x gave it a 2.9x render that swallowed its seat and spilled onto the felt.
 *
 * These tests pin the PROPERTY that makes that impossible — every gain is a
 * correction within a narrow band around 1 — rather than the exact numbers,
 * which are generated and will legitimately move when new art ships. A future
 * `viking: 2` fails on the band, whatever the character is called.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import measurements from '../../scripts/data/bust-art-measurements.json';
import { AVATAR_ART_REVISION } from '../../src/lib/avatarArtRevision';
import { BUST_ART_GAIN, bustArtGain } from '../../src/components/table/bustArtGain';

/** Widest correction the composed scale may apply. See scripts/measure-bust-art.py. */
const GAIN_MIN = 0.75;
const GAIN_MAX = 1.4;

describe('bustArtGain', () => {
  it('covers the whole shipped library, not a sample', () => {
    // The bug was a 2-entry table standing in for 100 characters. Anything
    // that small is a sample again.
    expect(Object.keys(BUST_ART_GAIN).length).toBeGreaterThanOrEqual(90);
  });

  it('never lets a character grow or shrink beyond the correction band', () => {
    const outOfBand = Object.entries(BUST_ART_GAIN).filter(
      ([, gain]) => gain < GAIN_MIN || gain > GAIN_MAX
    );
    // `viking: 2` lands here. So does any other hand-typed guess.
    expect(outOfBand).toEqual([]);
  });

  it('corrects every current silhouette to the independently measured median', () => {
    expect(measurements.artRevision).toBe(AVATAR_ART_REVISION);
    expect(Object.keys(measurements.assets).sort()).toEqual(Object.keys(BUST_ART_GAIN).sort());
    for (const [slug, measured] of Object.entries(measurements.assets)) {
      expect(measured.sha256).toMatch(/^[a-f0-9]{64}$/);
      expect(
        Math.abs(measured.subjectShare * BUST_ART_GAIN[slug] - measurements.referenceShare)
      ).toBeLessThan(0.001);
    }
  });

  /* THE GAIN IS MEASURED ON THE ART THE TABLE DRAWS (2026-12-05).
   *
   * Every library bust is served as `<name>@2x.webp`
   * (src/lib/avatarArtRevision.ts), and the table sizes its ring to the bottom
   * chair's PAINTED character, read from that file at alpha above 12
   * (opponentAvatarLayout.ts `alpha`). The generator used to measure the 1x
   * file at any alpha. A subject edge lands on a different row of each: the
   * physicist is 141 of 170 rows at 1x and 281 of 340 at 2x, so the gain 1.071
   * left the drawn physicist 0.68% shorter than every 1.0 character. With a
   * physicist in the bottom chair of a watched nine-seat phone table, six
   * opponents painted 139.0px against the approved 140 and the live proof
   * failed (Post-Deploy E2E 47544815754, 47535342821 and five more since
   * 2026-12-03); with an android there the same ring painted 140.0 and it
   * passed (47534251165). The size of a ring must not depend on who sits in
   * the bottom chair. */
  it('measures the file the table serves, at the alpha the table reads', () => {
    const read = (path: string) => readFileSync(resolve(__dirname, '../..', path), 'utf8');
    expect(measurements.measuredAsset).toBe('@2x');
    expect(read('src/lib/avatarArtRevision.ts')).toContain('@2x.webp?art=');
    const generator = read('scripts/measure-bust-art.py');
    expect(generator).toContain('subject_share(served_asset(path))');
    expect(generator).toMatch(/retina = path\.with_name\(path\.stem \+ "@2x\.webp"\)/);
    // one threshold in both places
    expect(generator).toContain(`PAINTED_ALPHA_ABOVE = ${measurements.paintedAlphaAbove}`);
    expect(read('src/components/table/opponentAvatarLayout.ts')).toContain(
      `* 4 + 3] <= ${measurements.paintedAlphaAbove}) continue;`
    );
  });

  it('draws every character level with the library to within a twentieth of a percent', () => {
    // At 140px this is 0.07px. The 1x table was 0.68% off on the physicist: 0.95px.
    const off = Object.entries(measurements.assets)
      .map(
        ([slug, measured]) =>
          [
            slug,
            Math.abs(
              (measured.subjectShare * BUST_ART_GAIN[slug]) / measurements.referenceShare - 1
            ),
          ] as const
      )
      .filter(([, error]) => error > 0.0005);
    expect(off).toEqual([]);
  });

  it('resolves a table avatar url to its slug, retina variant included', () => {
    expect(bustArtGain('/avatars/table/free_viking.webp')).toBe(BUST_ART_GAIN.viking);
    // The DB stores @2x urls, which is the form that was actually on the seat
    // that reported the bug.
    expect(bustArtGain('/avatars/table/free_viking@2x.webp')).toBe(BUST_ART_GAIN.viking);
  });

  it('distinguishes viking from viking_warrior', () => {
    // Non-greedy slug capture must not truncate a multi-word slug down to a
    // shorter one that happens to be a prefix.
    expect(bustArtGain('/avatars/table/vip_viking_warrior@2x.webp')).toBe(
      BUST_ART_GAIN.viking_warrior
    );
  });

  it('returns 1 for anything that is not a measured library bust', () => {
    // Uploaded photos and generated SVG monograms keep the circular frame and
    // must never be scaled by a correction meant for transparent bust art.
    expect(bustArtGain(null)).toBe(1);
    expect(bustArtGain(undefined)).toBe(1);
    expect(bustArtGain('')).toBe(1);
    expect(bustArtGain('data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=')).toBe(1);
    expect(bustArtGain('https://example.invalid/storage/v1/object/public/a/b.png')).toBe(1);
    // Unmeasured new art falls back to the global scale rather than throwing.
    expect(bustArtGain('/avatars/table/free_brand_new_character.webp')).toBe(1);
  });
});

it('browser artwork fixtures match the exact measured retina library', async () => {
  const { readFileSync } = await import('node:fs');
  const { createHash } = await import('node:crypto');
  for (const [file, slug] of [
    ['tests/e2e/fixtures/table-art/vip_wolf@2x.webp', 'wolf'],
    ['tests/e2e/fixtures/table-art/vip_aztec_warrior@2x.webp', 'aztec_warrior'],
    ['tests/fixtures/mobile-avatar-geometry/free_penguin@2x.webp', 'penguin'],
  ] as const) {
    expect(createHash('sha256').update(readFileSync(file)).digest('hex')).toBe(
      measurements.assets[slug].retinaSha256
    );
  }
});
