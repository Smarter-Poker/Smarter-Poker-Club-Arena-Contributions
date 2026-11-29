export interface SharedTableGeometry {
  width: number;
  height: number;
  seats: [number, number][];
  // Original table-container and painted felt bounds, all in CSS pixels.
  layout?: {
    w: number;
    h: number;
    x: number;
    y: number;
    feltW: number;
    feltH: number;
    viewport: number;
  };
}

export function readTableGeometry(value: unknown): SharedTableGeometry | undefined {
  if (!value || typeof value !== 'object') return;
  const { width, height, seats, layout } = value as SharedTableGeometry;
  const inRange = (n: unknown, lo: number, hi: number) =>
    typeof n === 'number' && Number.isFinite(n) && n >= lo && n <= hi;
  if (
    !inRange(width, 1, 16384) ||
    !inRange(height, 1, 16384) ||
    !Array.isArray(seats) ||
    seats.length < 2 ||
    seats.length > 10 ||
    !seats.every((p) => Array.isArray(p) && p.length === 2 && p.every((n) => inRange(n, -100, 200)))
  )
    return;
  const original =
    layout &&
    [layout.w, layout.h, layout.feltW, layout.feltH, layout.viewport].every((n) =>
      inRange(n, 1, 16384)
    ) &&
    [layout.x, layout.y].every((n) => inRange(n, -16384, 16384))
      ? {
          w: layout.w,
          h: layout.h,
          x: layout.x,
          y: layout.y,
          feltW: layout.feltW,
          feltH: layout.feltH,
          viewport: layout.viewport,
        }
      : undefined;
  return {
    width,
    height,
    seats: seats.map(([x, y]) => [x, y]),
    ...(original ? { layout: original } : {}),
  };
}

export interface FittedTableSurface {
  left: number;
  top: number;
  width: number;
  height: number;
  scaleX: number;
  scaleY: number;
  fit: number;
}

/**
 * Fits a recorded live-table layout into the replay stage without preserving
 * nonexistent live-table chrome (desktop side walls, top HUD, or bottom action
 * bar) that would otherwise shrink and offset the felt on a mobile screen.
 */
export function fitRecordedTableLayout(
  stageW: number,
  stageH: number,
  geometry: SharedTableGeometry
): FittedTableSurface | null {
  const layout = geometry.layout;
  if (!layout || stageW <= 0 || stageH <= 0) return null;
  const leftAvail = Math.max(0, layout.x);
  const rightAvail = Math.max(0, layout.w - (layout.x + layout.feltW));
  const topAvail = Math.max(0, layout.y);
  const bottomAvail = Math.max(0, layout.h - (layout.y + layout.feltH));
  const padLeft = Math.min(leftAvail, Math.max(40, layout.feltW * 0.12));
  const padRight = Math.min(rightAvail, Math.max(40, layout.feltW * 0.12));
  const padTop = Math.min(topAvail, Math.max(96, layout.feltH * 0.145));
  const padBottom = Math.min(bottomAvail, Math.max(100, layout.feltH * 0.15));
  const cropW = padLeft + layout.feltW + padRight;
  const cropH = padTop + layout.feltH + padBottom;
  const fit = Math.min(stageW / cropW, stageH / cropH);
  return {
    left: (stageW - cropW * fit) / 2 + padLeft * fit,
    top: (stageH - cropH * fit) / 2 + padTop * fit,
    width: geometry.width,
    height: geometry.height,
    scaleX: (fit * layout.feltW) / geometry.width,
    scaleY: (fit * layout.feltH) / geometry.height,
    fit,
  };
}

export function captureTableGeometry(
  element: HTMLElement | null,
  seats: { x: number; y: number }[]
) {
  if (!element) return;
  const container = element.closest('.table-container')?.getBoundingClientRect();
  const felt = element.getBoundingClientRect();
  return readTableGeometry({
    layout: container && {
      w: container.width,
      h: container.height,
      x: felt.left - container.left,
      y: felt.top - container.top,
      feltW: felt.width,
      feltH: felt.height,
      viewport: element.ownerDocument.defaultView?.innerWidth,
    },
    width: element.clientWidth,
    height: element.clientHeight,
    seats: seats.map(({ x, y }) => [Number(x.toFixed(4)), Number(y.toFixed(4))]),
  });
}
