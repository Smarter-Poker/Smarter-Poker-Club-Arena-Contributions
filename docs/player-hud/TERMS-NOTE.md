# The Smarter HUD: disclosure note for the owner to place

Lane STUDY, 2026-12-03, then lane TERMS the same day. Lane STUDY edited no legal page and left a draft
paragraph and a map of where the legal text lives. Lane TERMS then placed the disclosure in the Privacy
Policy on the unpublished branch `wip/smarter-hud-vip`, for the owner's review. Nothing is live. What lane
TERMS did, and the one decision left for the owner, is in the last section, "What lane TERMS placed".
The sections before it are lane STUDY's and describe the pages as they were before the edit.

## Where the legal pages are

They are in THIS repository (Club Arena), not the World Hub. The routes are declared in `src/App.tsx` and
listed in the menu from `src/config/clubArenaNavigation.ts`:

| Page             | Route (under `https://smarter.poker/hub/club-arena`) | Source                                   |
| ---------------- | ---------------------------------------------------- | ---------------------------------------- |
| Legal Center     | `/legal`                                             | `src/pages/legalCenterContent.ts`        |
| Terms Of Service | `/legal/tos`                                         | `src/pages/legal/TermsOfServicePage.tsx` |
| Privacy Policy   | `/legal/privacy`                                     | `src/pages/legal/PrivacyPolicyPage.tsx`  |
| Fair Gaming      | `/legal/fair-gaming`                                 | `src/pages/legal/FairGamingPage.tsx`     |
| Promotions       | `/legal/promotions`                                  | `src/pages/legal/PromotionsPage.tsx`     |

The acceptance modal that summarises the Terms is `src/components/legal/TOSAcceptanceModal.tsx`. No link
from this repository points to a terms or privacy page in the World Hub.

## What the pages say today

The Privacy Policy already lists "Hand Histories And Game Statistics" under Gameplay Information
(section "Information We Collect") and says information may be shared "With Club Members: Where Your
Username And Stats Are Visible In A Club" (section "Information Sharing And Disclosure"). Neither sentence
says that statistics about how a player plays may be shown to opponents at the table, which is what the HUD
does. That is the gap this paragraph closes.

## The draft paragraph

Written in the legal pages' own Title Case, with no em dashes:

> **Play Statistics.** We Record The Public Actions Taken At Our Tables, Such As Bets, Calls, Raises, Folds
> And Hands Shown At Showdown, And Use Them To Calculate Play Statistics For Every Player. These Statistics
> May Be Shown To Other Players Seated At The Same Table. They Are Built Only From Actions Everyone At The
> Table Could See. Cards You Did Not Show Are Never Used And Are Never Shown To Anyone.

Plain-text version, if a sentence-case page is ever wanted:

> Play statistics. We record the public actions taken at our tables, such as bets, calls, raises, folds and
> hands shown at showdown, and use them to calculate play statistics for every player. These statistics may
> be shown to other players seated at the same table. They are built only from actions everyone at the table
> could see. Cards you did not show are never used and are never shown to anyone.

## Suggested placement (the owner decides)

1. **Privacy Policy, "Information Sharing And Disclosure"**: as a new list item after "With Club Members".
   This is the natural home; the paragraph is about who sees what.
2. **Terms Of Service, "Fair Play"**: optionally one sentence pointing to it, so a player who reads only the
   Terms knows statistics exist.

## Things the owner should know before placing it

1. **Dates and acceptance are tied to the words.** `src/components/legal/legalDates.ts` holds
   `PRIVACY_LAST_UPDATED`, `TERMS_LAST_UPDATED` and `TERMS_REVISION`, and
   `tests/legal-dates-move-with-the-words.law.test.tsx` fails when a document's words change and its date
   does not. Editing the Privacy Policy means moving `PRIVACY_LAST_UPDATED` in the same commit. Editing the
   Terms also changes `TERMS_REVISION`, which is the revision players have accepted, so a Terms edit may
   ask players to accept again. Placing the paragraph in the Privacy Policy alone avoids that.
2. **An existing promise to check.** The Privacy Policy's "Your Privacy Rights" section lists "Privacy
   Settings: Control Information Visible To Other Players". The HUD as briefed gives a player no way to hide
   their statistics from an entitled opponent. Either the paragraph should say so plainly (for example, by
   adding "This Cannot Be Switched Off, Because It Applies Equally To Every Player") or that existing line
   needs narrowing. This is a wording decision for the owner, and possibly for counsel; it is flagged here
   rather than decided.
3. **The paragraph says "every player" on purpose.** One formula, every seat, and nothing in it describes
   what kind of player a seat is.
4. **It should be live before the switch is turned on**, not after: the HUD shows statistics built from
   hands already played.
5. This is a plain-English draft, not legal advice. Whether a jurisdiction the platform serves requires
   notice or consent before this kind of profiling is a question for a lawyer.

## What lane TERMS placed (2026-12-03, unpublished branch, nothing live)

Only the Privacy Policy changed. The Terms Of Service page, the acceptance modal and `TERMS_REVISION` are
byte-for-byte as they were.

### 1. A new item under "Information Sharing And Disclosure", after "With Club Members"

> **With Players At Your Table:** We Record The Public Actions Taken At Our Tables, Such As Bets, Calls,
> Raises, Folds And Hands Shown At Showdown, And Calculate Table Statistics From Them. At The Table, Your
> Table Statistics May Be Displayed To Other Players Seated In The Same Game, And Are Not Displayed To
> Anyone Who Is Only Watching. They Are Built Only From Actions Everyone At The Table Could See. Cards You
> Did Not Show Are Never Used. Seeing Your Own Table Statistics Is Always Free. Only You Can See The Player
> Notes You Write About Your Opponents.

How it differs from lane STUDY's draft, and why:

- "Never Shown To Anyone" was dropped from the sentence about cards that were not shown. The statistics
  never read them (`server/src/services/playerHud/thePlayerHudReadsNoCards.law.test.ts`), which is what the
  sentence now says. Whether such cards are shown anywhere else on the platform is outside this feature and
  a privacy policy should not promise it in passing.
- "Seated In The Same Game ... Not Displayed To Anyone Who Is Only Watching" states what the engine does:
  `server/src/handlers/playerHud.ts` answers 403 to a caller who is not seated at the table.
- The seated-only sentence opens with "At The Table" on purpose. The line above it, "With Club Members:
  Where Your Username And Stats Are Visible In A Club", is still true (a club member can open another
  member's stats page), so the policy must not say statistics are seen by seated players and nobody else.
- "Seeing Your Own Table Statistics Is Always Free" is the engine's `/hud/me` route, which charges nothing
  and spends no trial. It is worded as a price, not as "You Can Always See", because the HUD ships switched
  off (`playerVipHud`) and the policy should be live before the switch, so a promise that the numbers are
  always visible would be false on the day it goes up.
- The notes sentence matches the words the notes panel already prints, "Only You Can See Your Notes"
  (`src/components/gameplay/PlayerNotesPanel.tsx`; `player_notes` is self-owned under RLS,
  `user_id = auth.uid()`, per `src/services/PlayerNotesService.ts`). It says "Player Notes ... About Your
  Opponents" and not "Notes ... About Other Players" on purpose: club operators also write a nickname and
  remark about members (`ca_club_member_notes_update`, `src/services/ClubRosterService.ts`), which other
  club staff can see, so an unscoped "Only You Can See Notes You Write" would have been false for them.
- Nothing in it describes who or what a player may be seated with. No other sentence on either page was
  touched.

### 2. The "Privacy Settings" line under "Your Privacy Rights"

Before: `Privacy Settings: Control Information Visible To Other Players`

After: `Privacy Settings: Choose The Username, Avatar And Bio Other Players See, And Hide Your Name And
Results On Stat Cards You Share. Table Statistics From Public Play Are Not Among These Settings And Cannot Be
Hidden From Players Seated At Your Table.`

What the old sentence promised was open-ended: control over "information visible to other players", any
information. What the app actually has that changes what another player sees:

| Control                      | Where                                                                      | What it changes for others                                                  |
| ---------------------------- | -------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| Edit Profile (username, bio) | `src/pages/ProfilePage.tsx`                                                | the name and bio others see                                                 |
| Change Avatar                | `src/pages/ProfilePage.tsx`                                                | the portrait others see                                                     |
| Use Presentation Mode        | `src/components/stats/StatsWorkspacePanel.tsx` (`privacyPresentationMode`) | a stat card the player shares prints "Private Player" and hides the figures |

There is no setting anywhere in `src` that hides a player's statistics from another player, makes a player
anonymous at a table, or hides them from a club. The Settings page (`src/pages/SettingsPage.tsx`) has no
privacy section; its only data switch is "Share Usage Analytics", which is about analytics, not other
players. So the old sentence was already wider than the app before the HUD, and the HUD would have made it
plainly false. The new sentence names the three controls that exist and says the one thing they do not do.
The label "Privacy Settings" was kept so the change is as small as possible; there is no screen with that
name, and the owner may prefer "Profile Controls".

### 3. The date

`PRIVACY_LAST_UPDATED` in `src/components/legal/legalDates.ts` moved from September 16, 2026 to December 3,
2026, the fingerprint in `tests/legal-dates-move-with-the-words.law.test.tsx` was re-recorded
(`9995740553602c75` to `9ab394f8f51a6b40`), and the two Privacy Policy pins under
`tests/components/__pins__/` were re-recorded. The law asks for "the day this ships". **If this is
published on a later day, move that one date to the publication day** and re-record the same fingerprint
line and the two pins (the pins print the date; the fingerprint does not depend on it, but the recorded
date beside it does).

### 4. Does this make players accept the terms again?

No. Acceptance is decided by one comparison: the revision stored on the player's profile against
`TERMS_REVISION` (`src/services/ProfileService.ts`, `getTOSStatus`), and `TERMS_REVISION` is a fingerprint
of the Terms Of Service page's words only. The Privacy Policy is not part of it. This change leaves the
Terms page and the acceptance modal untouched, so `TERMS_REVISION` stays `2026-11-16-87a8e57589a09136`, no
player is shown the acceptance modal again, and the only thing a player can see is the new wording and the
date "Effective December 3, 2026" if they open the Privacy Policy.

Lane TERMS chose this on purpose. Adding even one pointer sentence to the Terms' "Fair Play" section (lane
STUDY's optional placement 2) would change `TERMS_REVISION` and put the full-screen acceptance modal in
front of every player on their next visit, before they can reach a table. For a disclosure that belongs in
the Privacy Policy that is a heavy cost, so the Terms were left alone.

The owner should know what that choice does not do. The acceptance modal says the Privacy Policy "Is
Incorporated Into These Terms By Reference", and its check box reads "I Have Read And Agree To The Terms Of
Service And Privacy Policy". A player who accepted before this change agreed to the policy as it then
read. They are told about table statistics only by the updated page ("Material Changes Will Be Posted On
This Page With An Updated Effective Date" is the policy's own promise, and this meets it); nobody is
notified and nobody agrees afresh. If counsel says this profiling needs fresh agreement or a direct notice,
the lever exists: change the Terms and the revision gate asks everyone again. That is a decision, not a
defect.

### 5. Open decision for the owner: build a real opt-out, or not

The page now says table statistics cannot be hidden, which is true of the build; the alternative is a real
"Hide My Table Statistics From Other Players" setting, which was NOT built and would cost a profile column
and migration, a Settings row, an engine-side check in `server/src/handlers/playerHud.ts`, a law test and a
rewrite of this Privacy Policy line. An opt-out gives players genuine control over being profiled and is the
cautious answer to a regulator or store reviewer, but the players most worth reading would be the first to
hide, leaving VIP members paying for a HUD with growing holes, and an empty plate would itself mark that seat
out, against the brief's rule of one formula for every seat. Lane TERMS recommends no opt-out at launch with
the wording as placed, and asking counsel whether any market served needs consent or an opt-out before the
rollout setting (`playerHud.rollout`) goes to 2.
