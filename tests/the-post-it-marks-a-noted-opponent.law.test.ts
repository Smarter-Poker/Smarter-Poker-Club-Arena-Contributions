/**
 * THE POST-IT MARKS A NOTED OPPONENT (Dan 2026-11-04, binding)
 *
 * "Add a post it note style icon any time a user adds a note about another
 * player, they should be able to see that they added a note about a player."
 *
 * Source-level pins, so the marker cannot be quietly unwired:
 *  - SeatSlot accepts `hasNote` and paints `.seat__note-marker` for it, never
 *    on the hero's own seat;
 *  - the memo comparator re-renders when `hasNote` changes (a seat that
 *    ignores the prop would keep a stale marker for the whole session);
 *  - TablePage feeds it from usePlayerNoteMarkers, keyed on the signed-in
 *    user, and excludes the hero;
 *  - every writer of a note announces the change through the service, so the
 *    marker appears the moment the note is saved and leaves when deleted.
 *  - at an anonymous table no seat reads, shows, opens or writes a note: the
 *    notes are keyed on the user id the engine keeps behind a scrubbed seat.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const read = (p: string) => readFileSync(resolve(__dirname, '..', p), 'utf8');

describe('the post-it marks a noted opponent', () => {
  const seat = read('src/components/table/SeatSlot.tsx');
  const seatCss = read('src/components/table/SeatSlot.css');
  const table = read('src/pages/TablePage.tsx');
  const panel = read('src/components/gameplay/PlayerNotesPanel.tsx');
  const service = read('src/services/PlayerNotesService.ts');

  it('SeatSlot paints the marker for a noted villain and never for the hero', () => {
    expect(seat).toMatch(/hasNote\?: boolean/);
    expect(seat).toMatch(/\{hasNote && !player\.isHero && \(/);
    expect(seat).toContain('className={`seat__note-marker${');
    // A picture with this name where no handler is given; a button otherwise.
    expect(seat).toContain("aria-label={noteOpens ? undefined : 'You Have A Note On This Player'}");
  });

  it('a change in hasNote re-renders the seat', () => {
    expect(seat).toContain('if (prev.hasNote !== next.hasNote) return false;');
  });

  it('the marker is painted in the sanctioned brass and the glyph itself takes no tap', () => {
    const block = seatCss.slice(
      seatCss.indexOf('.seat__note-marker {'),
      seatCss.indexOf('.seat__note-marker svg {')
    );
    expect(block).toMatch(/pointer-events: none;/);
    expect(seat).toContain('#d6ad52');
  });

  /* TAP THE POST-IT (2026-12-03). The post-it is a real button wherever the
     table paints it: 44 by 44, laid over the glyph without adding layout,
     named for the player, and its tap never reaches the avatar or the seat.
     It opens the note preview, whose Edit Note key opens the one app-level
     editor through the dialog store. */
  it('the post-it carries a 44px button that opens the note and adds no layout', () => {
    expect(seat).toContain('onNoteOpen?: (anchor: HTMLElement) => void;');
    expect(seat).toContain('className="seat__note-open"');
    expect(seat).toContain('aria-label={`Open Your Note On ${player.name}`}');
    expect(seat).toContain('callbacksRef.current.onNoteOpen?.(e.currentTarget);');
    const handler = seat.slice(
      seat.indexOf('className="seat__note-open"'),
      seat.indexOf('callbacksRef.current.onNoteOpen?.(e.currentTarget);')
    );
    expect(handler).toContain('onPointerDown={(e) => e.stopPropagation()}');
    expect(handler).toContain('onKeyDown={(e) => e.stopPropagation()}');
    expect(handler).toMatch(/onClick=\{\(e\) => \{\s*e\.stopPropagation\(\);/);
    expect(seat).toContain('if (!!prev.onNoteOpen !== !!next.onNoteOpen) return false;');
    expect(seat).toContain('if (prev.noteOpen !== next.noteOpen) return false;');
    const rule = seatCss.slice(seatCss.indexOf('.seat__note-open {'));
    const body = rule.slice(0, rule.indexOf('}'));
    expect(body).toMatch(/position: absolute;/);
    expect(body).toMatch(/width: 44px;/);
    expect(body).toMatch(/height: 44px;/);
    expect(body).toMatch(/pointer-events: auto;/);
    expect(seatCss).toMatch(
      /\.seat__note-open:focus-visible::after,[\s\S]{0,80}outline: 2px solid/
    );
    // The table gives every painted post-it the handler, behind the same gate.
    expect(table).toMatch(
      /onNoteOpen=\{\s*displayPlayer &&\s*!displayPlayer\.isHero &&\s*displayPlayer\.id !== userId &&\s*notedPlayerIds\.has\(displayPlayer\.id\)\s*\? \(anchor\) => seatNotePreview\.toggle\(displayPlayer, anchor\)\s*: undefined\s*\}/
    );
    const previewCard = read('src/components/table/notes/SeatNotePreview.tsx');
    expect(previewCard).toContain('usePlayerNoteDialogStore.getState().open({');
    expect(previewCard).not.toContain('setTimeout');
    expect(previewCard).not.toContain('setInterval');
  });

  it('the post-it stands on the shoulder the closed hand is not on', () => {
    // The cards fan over one shoulder and paint above the avatar wrap.
    expect(seatCss).toMatch(
      /\.seat--cards-left \{\s*--sp-note-left: auto;\s*--sp-note-right: -2px;\s*--sp-note-dot-left: 2px;\s*--sp-note-dot-right: auto;\s*\}/
    );
    const block = seatCss.slice(
      seatCss.indexOf('.seat__note-marker {'),
      seatCss.indexOf('.seat__note-marker svg {')
    );
    expect(block).toContain('left: var(--sp-note-left, -2px);');
    expect(block).toContain('right: var(--sp-note-right, auto);');
  });

  it('the felt note surfaces all read the gated map: none exists at an anonymous table', () => {
    expect(table).toContain('const seatNotePreview = useSeatNotePreview(!tableIsAnonymous);');
    expect(table).toMatch(
      /useNotedPlayerSatDown\(\{\s*tableId,\s*viewerId: userId,\s*players: tableState\.players,\s*noted: notedPlayerIds,/
    );
    expect(table).toContain('if (notedPlayerIds.size === 0) return null;');
    expect(table).toContain(
      '{seatNotePreview.target && notedPlayerIds.has(seatNotePreview.target.playerId) && ('
    );
    expect(table).toContain('{facedNotedOpponent && !raisePanelOpen && (');
    // The toast goes through useToast, once, from the hook.
    const satDown = read('src/components/table/notes/useNotedPlayerSatDown.ts');
    expect(satDown).toContain("import { useToast } from '../../common/Toast';");
    expect(satDown).toContain('toastRef.current.info(noteSatDownMessage(arrival.name));');
  });

  it('the post-it keeps full strength while another seat acts', () => {
    const block = seatCss.slice(seatCss.indexOf('FULL STRENGTH WHILE ANOTHER SEAT ACTS'));
    expect(block).toContain('--sp-note-scene: brightness(0.85) saturate(0.9);');
    expect(block.match(/> :not\(\.seat__note-marker\)/g)?.length).toBeGreaterThanOrEqual(4);
    // The phone bust rule that already dims on the leaves leaves the marker out.
    expect(seatCss).toMatch(
      /\.seat-wrapper--dim\s+\.seat:not\(\.seat--empty\):not\(\.seat--folded\)\s+> \.seat__avatar-wrap:has\(\.seat__avatar--bust\)\s+> :not\(\.seat__avatar\):not\(\.seat__note-marker\)/
    );
  });

  it('the marker stands on the overlap the name plate takes, so the plate never covers it', () => {
    /* 2026-12-02: at `bottom: 1px` the marker sat inside the strip of the
       avatar wrap that `.seat__info` (z 3) paints over, and on the six-max
       top chair of a phone the plate hid it completely. Its floor is the
       plate's top edge: the same token, never a literal. */
    const block = seatCss.slice(
      seatCss.indexOf('.seat__note-marker {'),
      seatCss.indexOf('.seat__note-marker svg {')
    );
    expect(block).toContain('bottom: calc(var(--sp-wrap-overlap, 6px) + 1px);');
    expect(block).not.toMatch(/bottom:\s*-?\d+(\.\d+)?px;/);
    expect(block).toMatch(/z-index: 4;/);
  });

  it("TablePage feeds the marker from the signed-in user's own notes and excludes the hero", () => {
    expect(table).toContain(
      "import { usePlayerNoteMarkers } from '../hooks/usePlayerNoteMarkers';"
    );
    expect(table).toContain('const ownNotedPlayerIds = usePlayerNoteMarkers(userId);');
    expect(table).toMatch(
      /hasNote=\{\s*!!displayPlayer &&\s*!displayPlayer\.isHero &&\s*displayPlayer\.id !== userId &&\s*notedPlayerIds\.has\(displayPlayer\.id\)\s*\}/
    );
  });

  /* ANONYMOUS TABLES (2026-12-02). The engine hides names and portraits at an
     anonymous table but the seats keep their user ids, and every note surface
     is keyed on those ids: a post-it, an Edit Note door or a note opened from
     a seat would each say who is sitting there. */
  it('at an anonymous table no seat reads a note: no post-it, no colour, no Edit Note', () => {
    // One gate, at the source every seat and the menu read from.
    expect(table).toContain(
      'const notedPlayerIds = tableIsAnonymous ? NO_NOTED_PLAYERS : ownNotedPlayerIds;'
    );
    expect(table).toContain(
      'const NO_NOTED_PLAYERS: ReadonlyMap<string, string> = new Map<string, string>();'
    );
    // Nothing downstream reads the ungated map.
    expect(table.match(/ownNotedPlayerIds/g)).toHaveLength(2);
    expect(table).toMatch(
      /selectedPlayerHasNote=\{\s*!!selectedPlayerForNotes && notedPlayerIds\.has\(selectedPlayerForNotes\.id\)\s*\}/
    );
  });

  it('at an anonymous table a seat tap cannot open, read or write a note; throwables still open', () => {
    // The tap: the throwable menu opens exactly as before, the editor never.
    expect(table).toMatch(
      /if \(v8Settings\.emoji_enabled \|\| !tableState\.tournamentId\)\s*setShowThrowableSelector\(true\);\s*else if \(displayPlayer && !tableIsAnonymous\) setShowPlayerNotes\(true\);/
    );
    expect(table).toContain('seatNotesHidden={tableIsAnonymous}');
    // The modal layer: one place turns a seat into a note target.
    const modals = read('src/components/table/TableModalsLayer.tsx');
    expect(modals).toContain('const noteTarget = seatNotesHidden ? null : selectedPlayerForNotes;');
    const dialog = modals.slice(
      modals.indexOf('<PlayerNotesDialog'),
      modals.indexOf('/>', modals.indexOf('<PlayerNotesDialog'))
    );
    expect(dialog).toContain('targetUserId={noteTarget?.id}');
    expect(dialog).toContain('targetName={noteTarget?.name}');
    expect(dialog).not.toContain('selectedPlayerForNotes');
    expect(modals).toContain('onOpenNotes={noteTarget ? onOpenPlayerNotes : undefined}');
    expect(modals).not.toContain('onOpenNotes={selectedPlayerForNotes');
    // The menu reads a note only when told there is one (hasNote is false here).
    const picker = read('src/components/table/ThrowableSelector.tsx');
    expect(picker).toContain('if (!hasNoteFromTable || !targetUserId || !userId) {');
  });

  it('the marker reads at a glance on a phone and keeps to its corner', () => {
    const block = seatCss.slice(
      seatCss.indexOf('.seat__note-marker {'),
      seatCss.indexOf('.seat__note-marker--red {')
    );
    expect(block).toMatch(/\n {2}width: 18px;/);
    expect(block).toContain('aspect-ratio: 1 / 1;');
    expect(block).toMatch(
      /@media \(max-width: 480px\) \{\s*\.seat__note-marker \{\s*width: clamp\(16px, 42%, 20px\);\s*\}\s*\}/
    );
    // A dark outline, drawn by the face itself so it scales with the marker.
    expect(seat).toContain('stroke="var(--sp-note-edge, #14110a)"');
    // The marker lives inside the avatar wrap: after the avatar closes, before
    // the status dot, and before the name plate that follows the wrap.
    const wrapAt = seat.indexOf('className={`seat__avatar-wrap');
    const markerAt = seat.indexOf('className={`seat__note-marker${');
    const dotAt = seat.indexOf('className={`seat__status-dot ');
    const plateAt = seat.indexOf('seat__info', markerAt);
    expect(wrapAt).toBeGreaterThan(-1);
    expect(markerAt).toBeGreaterThan(wrapAt);
    expect(dotAt).toBeGreaterThan(markerAt);
    expect(plateAt).toBeGreaterThan(dotAt);
  });

  it('the browser spec runs in WebKit as well as Chromium, on the markup the real seat renders', () => {
    const config = read('playwright.config.ts');
    const webkit = config.slice(
      config.indexOf("name: 'webkit-footer'"),
      config.indexOf("name: 'webkit-first-run'")
    );
    expect(webkit).toContain('the-post-it-is-never-under-the-plate');
    expect(webkit).toContain("devices['iPhone 13']");
    const ci = read('.github/workflows/ci.yml');
    const beat = ci.split('\n').find((line) => line.includes('css-beats-report.json')) ?? '';
    expect(beat).toContain('tests/e2e/css/the-post-it-is-never-under-the-plate.spec.ts');
    expect(beat).toContain('--project=chromium --project=webkit-footer');
    const spec = read('tests/e2e/css/the-post-it-is-never-under-the-plate.spec.ts');
    expect(spec).toContain("import { noteMarkerMarkup } from '../support/noteMarkerMarkup';");
    expect(read('tests/unit/seatNoteMarkerMarkup.test.tsx')).toContain(
      "import { noteMarkerMarkup, noteMarkerPictureMarkup } from '../e2e/support/noteMarkerMarkup';"
    );
    // And on the markup the real seat renders for every state (2026-12-03).
    expect(spec).toContain('registerRealSeatCases(test, expect, { css, bundle, WOLF });');
    expect(read('tests/e2e/support/thePostItSeat/realSeatCases.ts')).toContain(
      "'tests/e2e/support/seatNoteStates.fixture.json'"
    );
    expect(read('tests/unit/seatNoteStatesFixture.test.tsx')).toContain(
      "resolve(__dirname, '../e2e/support/seatNoteStates.fixture.json')"
    );
  });

  it('the post-it is tinted with the note colour the player chose', () => {
    expect(seat).toContain('seat__note-marker--${noteColor}');
    expect(seat).toContain('if (prev.noteColor !== next.noteColor) return false;');
    for (const c of ['red', 'orange', 'yellow', 'green', 'blue', 'purple']) {
      expect(seatCss).toContain(`.seat__note-marker--${c} {`);
    }
    expect(table).toContain(
      'noteColor={displayPlayer ? notedPlayerIds.get(displayPlayer.id) : undefined}'
    );
  });

  it('the player menu opens with Add Note or Edit Note, and shows the note colour and tags', () => {
    const picker = read('src/components/table/ThrowableSelector.tsx');
    expect(picker).toContain("{hasNote ? 'Edit Note' : 'Add Note'}");
    expect(picker).toContain('throwable-selector__note-preview');
    const modals = read('src/components/table/TableModalsLayer.tsx');
    // Passed through for a seat that can be noted, and withheld at an
    // anonymous table so the menu never reads a hidden seat's note text.
    expect(modals).toContain('hasNote={noteTarget ? selectedPlayerHasNote : false}');
    expect(modals).toContain('targetUserId={selectedPlayerForNotes?.id}');
  });

  it('the player menu prints the note text in a two-line clamp, and nothing on a failed read', () => {
    /* 2026-12-02: the text joined the colour and tags in the menu. It prints
       only from a confirmed read of the viewer's own row; a failed read clears
       the preview instead of leaving a stale or default one. */
    const picker = read('src/components/table/ThrowableSelector.tsx');
    expect(picker).toContain('className="throwable-selector__note-text"');
    expect(picker).toContain('{onOpenNotes && hasNote && notePreview?.text && (');
    expect(picker).toContain('if (!cancelled) setNotePreview(null);');
    const css = read('src/components/table/ThrowableSelector.css');
    const rule = css.slice(css.indexOf('.throwable-selector__note-text {'));
    expect(rule.slice(0, rule.indexOf('}'))).toMatch(/-webkit-line-clamp: 2;/);
  });

  it('the one-tap colour tag writes the colour only and announces it after the write', () => {
    /* 2026-12-02: a tap in the menu must never carry the note's text or tags
       in its payload (it would overwrite the editor's work with what the menu
       happened to hold), must never leave a blank row behind, and must tell
       the seat marker only once the database has answered. */
    /* 2026-12-03, ONE WRITER: the rules are unchanged and now live in the
       notes service's colour-only write; the menu's file calls it and keeps
       the report (the menu itself may not report). */
    const quickTag = read('src/services/playerNoteQuickTag.ts');
    expect(quickTag).toContain(
      'return await playerNotesService.setNoteColor(userId, targetUserId, colorLabel);'
    );
    expect(quickTag).not.toContain("from('player_notes')");
    expect(quickTag).toContain(
      "reportError(error, `playerNoteQuickTag.${playerNoteFailureStage(error) ?? 'write'}`);"
    );
    const colourWrite = service.slice(
      service.indexOf('async setNoteColor('),
      service.indexOf('async appendNoteLine(')
    );
    expect(colourWrite).toContain(
      '.update({ color_label: colorLabel, updated_at: new Date().toISOString() })'
    );
    // A failed read still throws (never "no note yet").
    expect(colourWrite).toContain('const existing = await this.readRow(userId, targetId);');
    expect(service).toContain("if (error) failAt('read', error);");
    expect(colourWrite).toContain(
      "if (colorLabel === 'none' && existing.text.trim() === '' && existing.tags.length === 0) {"
    );
    expect(colourWrite).toContain('return this.removeRow(userId, targetId);');
    // Announced only through the step that runs after the database answered.
    expect(
      colourWrite.match(
        /if \(error\) failAt\('(?:insert|update)', error\);\s*return this\.confirmed\(/g
      )?.length
    ).toBe(2);
    expect(colourWrite).not.toContain('notifyChanged');
    const picker = read('src/components/table/ThrowableSelector.tsx');
    expect(picker).toContain('aria-label={`Tag This Player ${color.name}`}');
    expect(picker).toContain('aria-label="Clear This Player\'s Color Tag"');
    expect(picker).toContain('disabled={tagging || sending}');
    expect(picker).toContain("toast.error('Could Not Tag This Player. Please Try Again.');");
  });

  it('the first-use hint shows only on a confirmed empty library and is remembered per player', () => {
    const picker = read('src/components/table/ThrowableSelector.tsx');
    expect(picker).toContain('Tap Add Note To Keep A Private Read On This Player');
    expect(picker).toContain("'playerNotes.addNoteHintDismissed',");
    expect(picker).toContain(
      'const showNoteHint = hintCouldShow && hasAnyNote === false && !hasNote;'
    );
    expect(picker).not.toContain('localStorage');
    expect(panel).toContain("'playerNotes.addNoteHintDismissed',");
    expect(panel).toContain('setNoteHintDismissed(true);');
  });

  it('the editor and the library say who can see a note, and the editor dates it', () => {
    expect(panel.match(/Only You Can See Your Notes/g)?.length).toBe(2);
    // The single note's read carries last_seen_at (2026-12-02) so the date
    // line can add "Last Played" once the viewer has sat with the player.
    expect(panel).toContain(
      "'id, user_id, target_user_id, notes, color_label, tags, created_at, updated_at, last_seen_at'"
    );
    expect(panel).toContain(
      'formatNotedLine(visibleNoteDates?.created, visibleNoteDates?.updated)'
    );
    expect(panel).toContain('formatLastPlayed(visibleNoteDates?.lastSeen)');
    expect(panel).toContain("'playerNotes.librarySort',");
  });

  it('tags are free: the notes panel neither checks VIP nor sells a tag pack', () => {
    expect(panel).not.toContain('tag_pack');
    expect(panel).not.toContain('checkVIPStatus');
    expect(panel).not.toContain('showDiamondTopUp');
  });

  it('a note written on another device reaches the open table over realtime', () => {
    const hook = read('src/hooks/usePlayerNoteMarkers.ts');
    expect(hook).toContain("table: 'player_notes'");
    expect(hook).toContain('filter: `user_id=eq.${userId}`');
    const migration = read(
      'supabase/migrations/20261104193818_player_notes_realtime_for_the_seat_post_it.sql'
    );
    expect(migration).toContain(
      'ALTER PUBLICATION supabase_realtime ADD TABLE public.player_notes;'
    );
    /* Never widen the replica identity: Supabase applies no RLS to DELETE
       events, so FULL would broadcast deleted note text to every subscriber. */
    const migrationSql = migration
      .split('\n')
      .filter((line) => !line.startsWith('--'))
      .join('\n');
    expect(migrationSql).not.toMatch(/REPLICA IDENTITY/i);
    expect(hook).toContain("{ event: 'INSERT', ...scope }");
    expect(hook).toContain("{ event: 'UPDATE', ...scope }");
    // The channel recovers through the MasterBus health monitor, like every
    // other owner, and never through a timer loop of its own. The owner also
    // asks the same shared scheduler for a rejoin as soon as it hears of the
    // loss (round two), so the monitor's 30 second look is the backstop.
    expect(hook).toContain(
      'masterBus.registerChannelFactory(channelKey, () => backoff.run(subscribeChannel));'
    );
    expect(hook).toContain('masterBus.removeChannelFactory(channelKey);');
    expect(hook).toContain('rejoinPromptly(attempt);');
    expect(hook).toMatch(
      /function rejoinPromptly[\s\S]{0,400}document\.visibilityState === 'hidden'[\s\S]{0,80}backoff\.run\(subscribeChannel\);/
    );
    expect(hook).not.toContain('setInterval');
    expect(hook).not.toContain("event: '*'");
    expect(hook).not.toContain("'DELETE'");
  });

  it('the Notes Library has a door: the hero hub opens it with no target', () => {
    const hub = read('src/components/table/HeroHubPanel.tsx');
    expect(hub).toContain(
      "item('Player Notes', 'Your Private Notes On Other Players', onOpenNotesLibrary)"
    );
    expect(table).toMatch(
      /onOpenNotesLibrary=\{\(\) => \{\s*setSelectedPlayerForNotes\(null\);\s*setShowPlayerNotes\(true\);\s*\}\}/
    );
  });

  it('every note writer announces the change through the service', () => {
    expect(service).toContain(
      'this.notifyChanged({ userId, targetUserId: targetId, hasNote: true, colorLabel });'
    );
    expect(service).toContain(
      'this.notifyChanged({ userId, targetUserId: targetId, hasNote: false });'
    );
    /* 2026-12-03, ONE WRITER: the editor and the library write through the
       service and never write the table or announce a change themselves. */
    expect(panel).not.toContain('playerNotesService.notifyChanged(');
    expect(panel).not.toMatch(/\.(?:upsert|insert|update|delete)\(/);
    expect(panel).toContain('await playerNotesService.saveNote(requestedUserId, targetUserId, {');
    expect(panel).toContain('await playerNotesService.clearNote(requestedUserId, targetUserId);');
    expect(panel).toContain(
      'await playerNotesService.deleteNote(requestedUserId, removed.targetUserId);'
    );
  });
});
