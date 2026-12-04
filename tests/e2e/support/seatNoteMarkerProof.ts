/**
 * THE POST-IT IS LOOKED AT ON THE DEPLOYED TABLE (2026-12-03).
 *
 * tests/e2e/gameplay-customization-runtime.spec.ts wrote a note on an
 * opponent, read it back from the database and reopened the editor. It never
 * looked at the seat. The owner's report was the seat: the post-it did not
 * show on the players he had notes on. Twice a rendering defect went past
 * that proof unseen (the post-it painted under the name plate, then dimmed
 * with a folded seat), because a stored row says nothing about what is
 * painted.
 *
 * This file is what the live proof uses to look. It answers one question
 * about one seat's post-it, in the page, from what the browser will paint:
 *
 *   ok         on screen, the topmost paint across its box, at full strength
 *   empty      it has no box (zero width or height, or not rendered)
 *   offscreen  some of its box is outside the viewport
 *   covered    something else is painted over part of it
 *   dim        an opacity below 1 or a filter between it and the page
 *
 * HOW "COVERED" IS MEASURED. `elementFromPoint` answers with the topmost
 * element that takes pointer events, and several seat layers do not take
 * them: the post-it itself while it is a picture, and the name plate of the
 * seat whose turn it is (`.seat--active .seat__info`), which is exactly the
 * layer that covered the post-it on 2026-12-02. So for the length of one
 * synchronous measurement, every element of the post-it's own seat is made
 * to take pointer events; hit testing inside the seat then follows paint
 * order. Layers outside the seat are tested as they are, so a transparent
 * animation layer over the felt is not mistaken for a cover while a dialog
 * or sheet that really is on top still counts. Nothing is dispatched and the
 * rule is removed before the function returns.
 *
 * The post-it is selected by its class (`.seat__note-marker`) and never by
 * tag or exact markup: it may be a picture or carry a button, and the
 * measurement holds either way (a hit on anything inside it is a hit on it).
 *
 * `measureSeatNoteMarkerPaint` is serialised into the page by Playwright, so
 * it must stay self-contained: no imports, no closures.
 */
import { expect, type Locator, type Page } from '@playwright/test';

export const SEAT_NOTE_MARKER = '.seat__note-marker';

/** The six colour labels a note can carry; anything else on the class is not a colour. */
export const SEAT_NOTE_COLOURS = ['red', 'orange', 'yellow', 'green', 'blue', 'purple'] as const;

/** Either accessible name the post-it may carry: as a picture, or as a control. */
export const SEAT_NOTE_LABEL = /\bNote On\b/;

export type SeatNoteMarkerVerdict = 'ok' | 'empty' | 'offscreen' | 'covered' | 'dim';

export type SeatNoteMarkerPaint = {
  verdict: SeatNoteMarkerVerdict;
  /** Every reason it is not `ok`, most serious first; empty when it is. */
  problems: string[];
  /** What was hit instead of the post-it at each covered sample point. */
  coveredBy: string[];
  /** Product of every opacity from the post-it up to the page. */
  opacity: number;
  /** Filters on the post-it's ancestors (its own drop shadow is not one). */
  ancestorFilters: string[];
  inViewport: boolean;
  box: { left: number; top: number; width: number; height: number };
  /** 'none' or one of the six colour labels, read from the class. */
  colour: string;
  /** The accessible name on the post-it or on the control inside it. */
  label: string | null;
  insideAvatarWrap: boolean;
};

export function measureSeatNoteMarkerPaint(marker: Element): SeatNoteMarkerPaint {
  const el = marker as HTMLElement;
  const r = el.getBoundingClientRect();
  const problems: string[] = [];

  const empty = !(r.width > 0 && r.height > 0);
  if (empty) problems.push('it has no box');

  const inViewport =
    !empty &&
    r.left >= 0 &&
    r.top >= 0 &&
    r.right <= window.innerWidth &&
    r.bottom <= window.innerHeight;
  if (!empty && !inViewport) problems.push('part of it is outside the viewport');

  /* Topmost paint. Inside the post-it's own seat every layer answers the hit
     test for this one synchronous read; see the file header. */
  const coveredBy: string[] = [];
  if (!empty) {
    const seat = el.closest('.seat') ?? el.parentElement ?? el;
    const probe = 'data-note-paint-probe';
    const rule = document.createElement('style');
    rule.textContent = `[${probe}], [${probe}] * { pointer-events: auto !important; }`;
    seat.setAttribute(probe, '');
    document.head.append(rule);
    try {
      for (const fy of [0.2, 0.5, 0.8])
        for (const fx of [0.2, 0.5, 0.8]) {
          const hit = document.elementFromPoint(r.left + r.width * fx, r.top + r.height * fy);
          if (hit && (hit === el || el.contains(hit))) continue;
          const name = !hit
            ? 'nothing (off the page)'
            : (typeof hit.className === 'string' && hit.className.trim().split(/\s+/)[0]) ||
              hit.tagName.toLowerCase();
          if (!coveredBy.includes(name)) coveredBy.push(name);
        }
    } finally {
      rule.remove();
      seat.removeAttribute(probe);
    }
  }
  if (coveredBy.length) problems.push(`painted over by ${coveredBy.join(', ')}`);

  /* What reaches the screen: the product of every opacity from the post-it up
     to the page, and every filter met on the way up. */
  let opacity = 1;
  let hidden = false;
  const ancestorFilters: string[] = [];
  for (let e: Element | null = el; e; e = e.parentElement) {
    const style = getComputedStyle(e);
    const own = parseFloat(style.opacity);
    opacity *= Number.isFinite(own) ? own : 1;
    if (e === el && style.visibility !== 'visible') hidden = true;
    if (e !== el && style.filter && style.filter !== 'none') ancestorFilters.push(style.filter);
  }
  opacity = Number(opacity.toFixed(4));
  if (hidden) problems.push('it is not visible (visibility)');
  if (opacity !== 1) problems.push(`it is painted at ${opacity} strength`);
  if (ancestorFilters.length) problems.push(`filtered by ${ancestorFilters.join(' | ')}`);

  const colour =
    ['red', 'orange', 'yellow', 'green', 'blue', 'purple'].find((name) =>
      el.classList.contains(`seat__note-marker--${name}`)
    ) ?? 'none';
  const label =
    el.getAttribute('aria-label') ??
    el.querySelector('[aria-label]')?.getAttribute('aria-label') ??
    null;

  const verdict = empty
    ? 'empty'
    : !inViewport
      ? 'offscreen'
      : coveredBy.length
        ? 'covered'
        : hidden || opacity !== 1 || ancestorFilters.length
          ? 'dim'
          : 'ok';

  return {
    verdict,
    problems,
    coveredBy,
    opacity,
    ancestorFilters,
    inViewport,
    box: { left: r.left, top: r.top, width: r.width, height: r.height },
    colour,
    label,
    insideAvatarWrap: !!el.closest('.seat__avatar-wrap'),
  };
}

/** One line a failure can be read as: `ok`, or the verdict and why. */
export function describeSeatNoteMarkerPaint(paint: SeatNoteMarkerPaint): string {
  return paint.verdict === 'ok' ? 'ok' : `${paint.verdict}: ${paint.problems.join('; ')}`;
}

/** How long a seat may take to gain or lose its post-it after the cause. */
export const SEAT_NOTE_MARKER_TIMEOUT_MS = 15_000;

/**
 * The noted opponent's seat carries exactly one post-it, and it reaches the
 * screen: in the viewport, the topmost paint across its box, at full strength,
 * in the colour the saved note carries. `table` is the table root, `seat` the
 * opponent's seat wrapper inside it. Returns the measurement for the record.
 */
export async function expectSeatNoteMarkerPainted(options: {
  table: Locator;
  seat: Locator;
  /** The saved note's colour label; null or 'none' is the uncoloured brass. */
  colour: string | null | undefined;
  /** Where in the journey this is, for the failure sentence. */
  when: string;
  timeoutMs?: number;
}): Promise<SeatNoteMarkerPaint> {
  const { table, seat, when } = options;
  const timeout = options.timeoutMs ?? SEAT_NOTE_MARKER_TIMEOUT_MS;
  const marker = seat.locator(SEAT_NOTE_MARKER);

  await asSentence(
    `${when}: the noted opponent's seat should carry one post-it within ${timeout} ms`,
    () => expect(marker).toHaveCount(1, { timeout })
  );
  await asSentence(`${when}: only the noted opponent's seat should carry a post-it`, () =>
    expect(table.locator(SEAT_NOTE_MARKER)).toHaveCount(1, { timeout })
  );

  /* A closing dialog, sheet or toast may still be over the seat for a moment
     after Save; the post-it must be clear of everything within the wait. */
  let last: SeatNoteMarkerPaint | undefined;
  try {
    await expect
      .poll(
        async () => {
          last = await marker.evaluate(measureSeatNoteMarkerPaint);
          return describeSeatNoteMarkerPaint(last);
        },
        { timeout }
      )
      .toBe('ok');
  } catch (cause) {
    throw new Error(
      `${when}: the post-it should be on screen, the topmost paint across its box and at full ` +
        `strength within ${timeout} ms, but it was ${last ? describeSeatNoteMarkerPaint(last) : 'never measured'}. ` +
        `Measurement: ${JSON.stringify(last ?? null)}`,
      { cause }
    );
  }
  const paint = last!;

  const saved = options.colour && options.colour !== 'none' ? options.colour : 'none';
  const faults = [
    paint.insideAvatarWrap
      ? ''
      : "it is not on the opponent's portrait (inside .seat__avatar-wrap)",
    SEAT_NOTE_LABEL.test(paint.label ?? '')
      ? ''
      : `it does not say what it is to a screen reader (accessible name: ${JSON.stringify(paint.label)})`,
    paint.colour === saved
      ? ''
      : `it wears ${paint.colour} and the saved note's colour is ${saved}`,
  ].filter(Boolean);
  if (faults.length) throw new Error(`${when}: the post-it is painted, but ${faults.join('; ')}.`);
  return paint;
}

/** No seat at this table carries a post-it. */
export async function expectNoSeatNoteMarker(options: {
  table: Locator;
  when: string;
  timeoutMs?: number;
}): Promise<void> {
  const timeout = options.timeoutMs ?? SEAT_NOTE_MARKER_TIMEOUT_MS;
  await asSentence(
    `${options.when}: no seat should carry a post-it (waited up to ${timeout} ms for it to go)`,
    () => expect(options.table.locator(SEAT_NOTE_MARKER)).toHaveCount(0, { timeout })
  );
}

/** A failed wait reads as what was expected, then what the browser reported. */
async function asSentence(sentence: string, assertion: () => Promise<void>): Promise<void> {
  try {
    await assertion();
  } catch (cause) {
    throw new Error(`${sentence}\n${cause instanceof Error ? cause.message : String(cause)}`, {
      cause,
    });
  }
}

/**
 * The page's own read of which opponents the signed-in player has notes on
 * (src/hooks/usePlayerNoteMarkers.ts makes one per page load). Start this
 * BEFORE the navigation or reload it should witness. "No post-it" on a fresh
 * page means nothing until that read has been answered, and "a post-it" after
 * a reload means it was painted from the database: this is how the proof
 * knows which moment it is looking at.
 *
 * A set read is a GET on `player_notes` for this player that does not name
 * one opponent; the editor's read of a single note does, and is not this.
 */
export function watchNotedPlayersRead(page: Page, userId: string, timeoutMs: number) {
  const settled = page
    .waitForResponse(
      (response) => {
        const request = response.request();
        if (request.method() !== 'GET') return false;
        const url = new URL(response.url());
        if (!url.pathname.endsWith('/rest/v1/player_notes')) return false;
        const query = decodeURIComponent(url.search);
        return query.includes(userId) && !query.includes('target_user_id=eq.');
      },
      { timeout: timeoutMs }
    )
    .then(
      (response) => ({ response, error: undefined }),
      (error: unknown) => ({ response: undefined, error })
    );

  return {
    /**
     * Resolves with the opponents the database said were noted, once the read
     * has been answered and the page has had two frames to paint from it.
     */
    async answered(when: string): Promise<string[]> {
      const { response, error } = await settled;
      if (!response) {
        throw new Error(
          `${when}: the table did not read this player's noted opponents within ${timeoutMs} ms ` +
            '(expected one GET on player_notes for the signed-in player after the page loaded).',
          { cause: error }
        );
      }
      await response.finished();
      if (!response.ok()) {
        throw new Error(
          `${when}: the read of this player's noted opponents failed with HTTP ${response.status()}.`
        );
      }
      const rows = (await response.json()) as Array<{ target_user_id?: unknown }>;
      await paintedFrames(page);
      return (Array.isArray(rows) ? rows : [])
        .map((row) => row?.target_user_id)
        .filter((id): id is string => typeof id === 'string');
    },
  };
}

/** Two animation frames: what the page learned is on screen after them. */
async function paintedFrames(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

export type NotedPlayersRead = ReturnType<typeof watchNotedPlayersRead>;
