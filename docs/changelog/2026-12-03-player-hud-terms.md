# The Smarter HUD, lane TERMS: the Privacy Policy says what table statistics are and who sees them (2026-12-03)

Part of the Smarter HUD build (`docs/player-hud/BRIEF.md`). On the unpublished branch `wip/smarter-hud-vip`
for the owner's review. Nothing is live, nothing was deployed, no database was touched.

## What changed

- `src/pages/legal/PrivacyPolicyPage.tsx`
  - "Information Sharing And Disclosure": one new item, "With Players At Your Table", after "With Club
    Members". It says the platform records public table actions (bets, calls, raises, folds, hands shown at
    showdown), calculates table statistics from them, may display them at the table to players seated in
    the same game and not to anyone only watching, never uses cards that were not shown, that seeing your
    own table statistics is always free, and that only the writer can see the player notes written about
    opponents (matching the notes panel's "Only You Can See Your Notes", and scoped so it does not cover
    club operators' member remarks, which club staff share).
  - "Your Privacy Rights": the line "Privacy Settings: Control Information Visible To Other Players" now
    names the controls that exist (username, avatar, bio, and hiding name and results on shared stat cards)
    and says table statistics from public play are not among them. The app has never had a setting that
    hides statistics from other players; the old line promised more than the app does.
- `src/components/legal/legalDates.ts`: `PRIVACY_LAST_UPDATED` moved to December 3, 2026, as
  `tests/legal-dates-move-with-the-words.law.test.tsx` requires when the words change.
- `tests/legal-dates-move-with-the-words.law.test.tsx`: the Privacy Policy fingerprint and date re-recorded
  (`9995740553602c75` to `9ab394f8f51a6b40`).
- `tests/components/__pins__/legal-privacy-policy.pin.txt` and `legal-privacy-policy-prerender.pin.txt`:
  re-recorded. No other pin changed.
- `docs/player-hud/TERMS-NOTE.md`: the exact wording, the evidence for each sentence, the re-acceptance
  answer and the open decision.

## What did not change

- The Terms Of Service page, the acceptance modal and `TERMS_REVISION`. No player is asked to accept the
  terms again.
- Every existing sentence about who or what a player may be seated with. The edit is only about statistics.
- No opt-out was built. It is listed as the owner's decision in `TERMS-NOTE.md`, with its trade-off.

## Before this is published

- If it ships on a day other than December 3, 2026, move `PRIVACY_LAST_UPDATED` to that day and re-record
  the fingerprint line and the two Privacy Policy pins.
- It should be live before the HUD's audience setting is raised, not after.
- This is plain-English drafting, not legal advice.
