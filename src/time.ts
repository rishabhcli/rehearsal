/** Local-time arithmetic without a date library: only Intl, so DST follows the platform's tz data. */

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const formats = new Map<string, Intl.DateTimeFormat>();

type Wall = { y: number; mo: number; d: number; h: number; mi: number; s: number };

export function wallClock(at: number, timezone: string): Wall {
  let format = formats.get(timezone);
  if (!format) {
    format = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric',
      hour: 'numeric', minute: 'numeric', second: 'numeric',
    });
    formats.set(timezone, format);
  }
  const part: Record<string, number> = {};
  for (const p of format.formatToParts(at)) if (p.type !== 'literal') part[p.type] = Number(p.value);
  return { y: part.year!, mo: part.month!, d: part.day!, h: part.hour!, mi: part.minute!, s: part.second! };
}

/** The instant a wall clock in `timezone` reads this date and time. A time skipped by DST lands just after the gap. */
export function fromWallClock(w: Wall, timezone: string): number {
  const asUtc = Date.UTC(w.y, w.mo - 1, w.d, w.h, w.mi, w.s);
  const offsetAt = (at: number) => {
    const c = wallClock(at, timezone);
    return Date.UTC(c.y, c.mo - 1, c.d, c.h, c.mi, c.s) - Math.floor(at / 1000) * 1000;
  };
  const first = asUtc - offsetAt(asUtc);
  const second = asUtc - offsetAt(first);
  if (first === second) return first;
  const c = wallClock(second, timezone);
  return c.h === w.h && c.mi === w.mi ? second : Math.max(first, second);
}

export function weekday(at: number, timezone: string): string {
  const w = wallClock(at, timezone);
  return WEEKDAYS[new Date(Date.UTC(w.y, w.mo - 1, w.d)).getUTCDay()]!;
}

export function addCalendarDays(at: number, days: number, timezone: string): number {
  const w = wallClock(at, timezone);
  const moved = new Date(Date.UTC(w.y, w.mo - 1, w.d + days));
  return fromWallClock({ ...w, y: moved.getUTCFullYear(), mo: moved.getUTCMonth() + 1, d: moved.getUTCDate() }, timezone);
}

export function atTimeOfDay(at: number, time: string, timezone: string): number {
  const [h = 0, mi = 0, s = 0] = time.split(':').map(Number);
  return fromWallClock({ ...wallClock(at, timezone), h, mi, s }, timezone);
}

type Delay = {
  unit?: 'minutes' | 'hours' | 'days'; value?: number; secondary_value?: number | null;
  timezone?: string; delay_until_time?: string | null; delay_until_weekdays?: string[] | null;
};

/**
 * When a time delay ends, following https://help.klaviyo.com/hc/en-us/articles/115003885212:
 * days are 24 hours each, unless a time of day is set, in which case they are calendar days.
 * Weekday limits then push the result to the next allowed day.
 */
export function endOfDelay(start: number, delay: Delay, profileZone: string, accountZone: string): number {
  const zone = !delay.timezone || delay.timezone === 'profile' ? profileZone
    : delay.timezone === 'company' ? accountZone : delay.timezone;
  const value = delay.value ?? 0;
  const extra = delay.secondary_value ?? 0;
  if (delay.unit === 'minutes') return start + value * MINUTE;
  if (delay.unit === 'hours') return start + value * HOUR + extra * MINUTE;

  let end: number;
  if (delay.delay_until_time) {
    end = atTimeOfDay(addCalendarDays(start, value, zone), delay.delay_until_time, zone);
    if (end < start) end = addCalendarDays(end, 1, zone);
  } else {
    end = start + value * DAY + extra * HOUR;
  }
  const allowed = delay.delay_until_weekdays;
  if (allowed && allowed.length > 0 && allowed.length < 7) {
    for (let i = 0; i < 7 && !allowed.includes(weekday(end, zone)); i++) end = addCalendarDays(end, 1, zone);
  }
  return end;
}
