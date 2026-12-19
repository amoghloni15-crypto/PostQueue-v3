import { DateTime } from 'luxon';

export function isValidTimezone(tz: string): boolean {
  return DateTime.local().setZone(tz).isValid;
}

/**
 * Converts a wall-clock date (YYYY-MM-DD) + time (HH:MM) in the given IANA timezone
 * into a canonical UTC ISO-8601 timestamp string.
 * Avoids JS Date local-midnight / UTC ISO bugs completely.
 */
export function localSlotToUtcIso(
  dateStr: string,
  timeStr: string,
  timezone = 'Asia/Kolkata'
): string {
  const [year, month, day] = dateStr.split('-').map(Number);
  const [hour, minute] = timeStr.split(':').map(Number);
  const dt = DateTime.fromObject(
    { year, month, day, hour, minute, second: 0, millisecond: 0 },
    { zone: timezone }
  );
  if (!dt.isValid) {
    throw new Error(`Invalid date/time/timezone: ${dateStr} ${timeStr} (${timezone})`);
  }
  return dt.toUTC().toISO()!;
}

/**
 * Adds `days` calendar days to `dateStr` (YYYY-MM-DD) in `timezone`,
 * properly crossing month, year, and leap-year boundaries without UTC shift.
 */
export function addCalendarDays(
  dateStr: string,
  days: number,
  timezone = 'Asia/Kolkata'
): string {
  const [year, month, day] = dateStr.split('-').map(Number);
  const dt = DateTime.fromObject({ year, month, day, hour: 12 }, { zone: timezone });
  if (!dt.isValid) throw new Error(`Invalid date: ${dateStr}`);
  return dt.plus({ days }).toFormat('yyyy-LL-dd');
}

/**
 * Adds `deltaMinutes` to a local (dateStr, timeStr) slot in `timezone`.
 * Properly rolls across midnight, month boundaries, year boundaries, and DST transitions.
 */
export function addMinutesToSlot(
  dateStr: string,
  timeStr: string,
  deltaMinutes: number,
  timezone = 'Asia/Kolkata'
): { date: string; time: string; utcIso: string; weekday: number } {
  const [year, month, day] = dateStr.split('-').map(Number);
  const [hour, minute] = timeStr.split(':').map(Number);
  const dt = DateTime.fromObject(
    { year, month, day, hour, minute, second: 0, millisecond: 0 },
    { zone: timezone }
  );
  if (!dt.isValid) {
    throw new Error(`Invalid slot: ${dateStr} ${timeStr} (${timezone})`);
  }
  const shifted = dt.plus({ minutes: deltaMinutes });
  return {
    date: shifted.toFormat('yyyy-LL-dd'),
    time: shifted.toFormat('HH:mm'),
    utcIso: shifted.toUTC().toISO()!,
    weekday: shifted.weekday, // 1=Mon .. 7=Sun
  };
}

export function utcIsoToLocalSlot(
  utcIso: string,
  timezone = 'Asia/Kolkata'
): { date: string; time: string; formatted: string } {
  const dt = DateTime.fromISO(utcIso, { zone: 'utc' }).setZone(timezone);
  return {
    date: dt.toFormat('yyyy-LL-dd'),
    time: dt.toFormat('HH:mm'),
    formatted: dt.toFormat('yyyy-LL-dd HH:mm'),
  };
}

export function nowUtcIso(): string {
  return DateTime.utc().toISO()!;
}

export function todayInTimezone(timezone = 'Asia/Kolkata'): string {
  return DateTime.now().setZone(timezone).toFormat('yyyy-LL-dd');
}
