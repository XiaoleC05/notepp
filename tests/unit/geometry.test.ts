import { describe, expect, it } from 'vitest';
import {
  COMPACT_SIZE,
  DEFAULT_WINDOW_SIZE,
  centerRect,
  clampRectToWorkArea,
  isCollapseSize,
  isRect,
  rectsAlmostEqual,
  resizeRect,
} from '../../src/shared/geometry';

describe('window geometry', () => {
  const workArea = { x: 0, y: 0, width: 1920, height: 1040 };

  it('detects the compact threshold in either dimension', () => {
    expect(isCollapseSize({ width: 359, height: 500 })).toBe(true);
    expect(isCollapseSize({ width: 500, height: 239 })).toBe(true);
    expect(isCollapseSize({ width: 360, height: 240 })).toBe(false);
    expect(isCollapseSize(COMPACT_SIZE)).toBe(true);
  });

  it('centres the initial window', () => {
    expect(centerRect(DEFAULT_WINDOW_SIZE, workArea)).toEqual({
      x: Math.round((1920 - 720) / 2),
      y: Math.round((1040 - 640) / 2),
      width: 720,
      height: 640,
    });
  });

  it('clamps off-screen or oversized rectangles onto the connected display', () => {
    const leftOff = clampRectToWorkArea({ x: -500, y: 100, width: 720, height: 640 }, workArea);
    expect(leftOff.x).toBe(8);
    expect(leftOff.y).toBe(100);
    const bottomRightOff = clampRectToWorkArea({ x: 5000, y: 5000, width: 720, height: 640 }, workArea);
    expect(bottomRightOff.x + bottomRightOff.width).toBeLessThanOrEqual(workArea.width - 8);
    expect(bottomRightOff.y + bottomRightOff.height).toBeLessThanOrEqual(workArea.height - 8);
    const tooBig = clampRectToWorkArea({ x: 10, y: 10, width: 4000, height: 3000 }, workArea);
    expect(tooBig.width).toBe(1904);
    expect(tooBig.height).toBe(1024);
  });

  it('resizes from every edge and corner with the opposite edge anchored', () => {
    const origin = { x: 100, y: 100, width: 500, height: 400 };
    expect(resizeRect(origin, 'e', 50, 99)).toEqual({ x: 100, y: 100, width: 550, height: 400 });
    expect(resizeRect(origin, 'w', 50, 0)).toEqual({ x: 150, y: 100, width: 450, height: 400 });
    expect(resizeRect(origin, 'n', 0, 20)).toEqual({ x: 100, y: 120, width: 500, height: 380 });
    expect(resizeRect(origin, 's', 0, -30)).toEqual({ x: 100, y: 100, width: 500, height: 370 });
    expect(resizeRect(origin, 'se', 40, 30)).toEqual({ x: 100, y: 100, width: 540, height: 430 });
    expect(resizeRect(origin, 'nw', -10, -20)).toEqual({ x: 90, y: 80, width: 510, height: 420 });
    const shrunk = resizeRect(origin, 'sw', 999, -999);
    expect(shrunk.width).toBe(180);
    expect(shrunk.height).toBe(80);
    expect(shrunk.x + shrunk.width).toBe(origin.x + origin.width);
    expect(shrunk.y).toBe(origin.y);
  });

  it('validates persisted rectangles and compares restored bounds', () => {
    expect(isRect({ x: 1, y: 2, width: 3, height: 4 })).toBe(true);
    expect(isRect({ x: 1, y: 2, width: NaN, height: 4 })).toBe(false);
    expect(isRect(null)).toBe(false);
    expect(rectsAlmostEqual({ x: 10, y: 10, width: 720, height: 640 }, { x: 10, y: 11, width: 720, height: 640 })).toBe(true);
  });
});
