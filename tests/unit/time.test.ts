import { describe, expect, it } from 'vitest';
import {
  calendarDayDifference,
  formatDuration,
  formatGroupLabel,
  formatMinute,
  localDayKey,
  toLocalIso,
} from '../../src/shared/time';

describe('local timestamps', () => {
  it('serializes local wall time with an explicit offset', () => {
    const date = new Date(2026, 11, 17, 2, 7, 9, 45);
    const iso = toLocalIso(date);
    expect(iso).toMatch(/^2026-12-17T02:07:09\.045[+-]\d{2}:\d{2}$/);
    expect(new Date(iso).getTime()).toBe(date.getTime());
  });

  it('formats a timestamp from year to minute', () => {
    const iso = toLocalIso(new Date(2025, 0, 3, 9, 5));
    expect(formatMinute(iso)).toBe('2025-01-03 09:05');
  });

  it('groups by local calendar date rather than elapsed 24-hour slices', () => {
    const now = new Date(2026, 11, 17, 0, 5);
    const today = new Date(2026, 11, 17, 0, 1);
    const yesterday = new Date(2026, 11, 16, 23, 59);
    const older = new Date(2026, 10, 30, 12, 0);
    const priorYear = new Date(2025, 11, 31, 12, 0);
    expect(localDayKey(today)).toBe('2026-12-17');
    expect(formatGroupLabel(localDayKey(today), now)).toBe('今天');
    expect(formatGroupLabel(localDayKey(yesterday), now)).toBe('昨天');
    expect(formatGroupLabel(localDayKey(older), now)).toBe('11月30日');
    expect(formatGroupLabel(localDayKey(priorYear), now)).toBe('2025年12月31日');
    expect(calendarDayDifference('2026-12-17', now)).toBe(0);
  });

  it('formats long recording durations', () => {
    expect(formatDuration(0)).toBe('00:00');
    expect(formatDuration(65.9)).toBe('01:05');
    expect(formatDuration(3723)).toBe('01:02:03');
  });
});
