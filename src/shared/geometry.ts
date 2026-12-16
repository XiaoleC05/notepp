import type { Rect, ResizeDirection } from './types';

export const TOPBAR_HEIGHT = 52;
export const MIN_EXPANDED_SIZE = { width: 180, height: 80 };
export const DEFAULT_WINDOW_SIZE = { width: 720, height: 640 };
export const COMPACT_SIZE = { width: 224, height: 40 };
export const COLLAPSE_THRESHOLD = { width: 360, height: 240 };
export const SCREEN_MARGIN = 8;

export function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(Math.max(value, minimum), maximum);
}

export function isCollapseSize(bounds: Pick<Rect, 'width' | 'height'>): boolean {
  return bounds.width < COLLAPSE_THRESHOLD.width || bounds.height < COLLAPSE_THRESHOLD.height;
}

export function centerRect(size: { width: number; height: number }, workArea: Rect): Rect {
  return {
    x: Math.round(workArea.x + (workArea.width - size.width) / 2),
    y: Math.round(workArea.y + (workArea.height - size.height) / 2),
    width: size.width,
    height: size.height,
  };
}

/** Keeps a restored window on a connected display, including after monitor removal. */
export function clampRectToWorkArea(bounds: Rect, workArea: Rect, margin = SCREEN_MARGIN): Rect {
  const availableWidth = Math.max(120, workArea.width - margin * 2);
  const availableHeight = Math.max(40, workArea.height - margin * 2);
  const width = clamp(Math.round(bounds.width), 120, availableWidth);
  const height = clamp(Math.round(bounds.height), 40, availableHeight);
  const x = clamp(
    Math.round(bounds.x),
    Math.round(workArea.x + margin),
    Math.round(workArea.x + workArea.width - margin - width),
  );
  const y = clamp(
    Math.round(bounds.y),
    Math.round(workArea.y + margin),
    Math.round(workArea.y + workArea.height - margin - height),
  );
  return { x, y, width, height };
}

/** Resize from any edge/corner; the opposite edge stays anchored. */
export function resizeRect(
  origin: Rect,
  direction: ResizeDirection,
  dx: number,
  dy: number,
  minimum = MIN_EXPANDED_SIZE,
): Rect {
  const moveLeft = direction.includes('w');
  const moveRight = direction.includes('e');
  const moveTop = direction.includes('n');
  const moveBottom = direction.includes('s');
  let left = origin.x;
  let top = origin.y;
  let right = origin.x + origin.width;
  let bottom = origin.y + origin.height;

  // Bounds were captured after the OS minimum-size clamp, so dragging inward can
  // pass the collapse threshold without resizing the opposite edge.
  if (moveRight) right = Math.max(origin.x + minimum.width, origin.x + origin.width + dx);
  if (moveLeft) left = Math.min(origin.x + origin.width - minimum.width, origin.x + dx);
  if (moveBottom) bottom = Math.max(origin.y + minimum.height, origin.y + origin.height + dy);
  if (moveTop) top = Math.min(origin.y + origin.height - minimum.height, origin.y + dy);

  return {
    x: Math.round(left),
    y: Math.round(top),
    width: Math.round(right - left),
    height: Math.round(bottom - top),
  };
}

export function isRect(value: unknown): value is Rect {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Record<string, unknown>;
  return ['x', 'y', 'width', 'height'].every(
    (key) => typeof candidate[key] === 'number' && Number.isFinite(candidate[key] as number),
  );
}

export function rectsAlmostEqual(a: Rect, b: Rect, tolerance = 1): boolean {
  return (
    Math.abs(a.x - b.x) <= tolerance &&
    Math.abs(a.y - b.y) <= tolerance &&
    Math.abs(a.width - b.width) <= tolerance &&
    Math.abs(a.height - b.height) <= tolerance
  );
}
