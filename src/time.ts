/** Local-time arithmetic without a date library: only Intl, so DST follows the platform's tz data. */

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
type Wall = { y: number; mo: number; d: number; h: number; mi: number; s: number };

const formats = new Map<string, Intl.DateTimeFormat>();
const offsets = new Map<string, Map<number, number>>();
const QUARTER = 15 * MINUTE;

/** Offset from UTC in ms. Asking Intl is slow and a search asks millions of times, so answers are kept per quarter hour, the finest step any zone changes on. */
function offsetAt(at: number, timezone: string): number {
  let known = offsets.get(timezone);
  if (!known) offsets.set(timezone, known = new Map());
  const quarter = Math.floor(at / QUARTER);
  let offset = known.get(quarter);
  if (offset === undefined) {
    let format = formats.get(timezone);
    if (!format) {
      format = new Intl.DateTimeFormat('en-US', {
        timeZone: timezone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric',
      });
      formats.set(timezone, format);
    }
    const p: Record<string, number> = {};
    for (const part of format.formatToParts(quarter * QUARTER)) if (part.type !== 'literal') p[part.type] = Number(part.value);
    offset = Date.UTC(p.year!, p.month! - 1, p.day!, p.hour!, p.minute!, p.second!) - quarter * QUARTER;
    known.set(quarter, offset);
  }
  return offset;
}

export function wallClock(at: number, timezone: string): Wall {
  const local = new Date(at + offsetAt(at, timezone));
  return { y: local.getUTCFullYear(), mo: local.getUTCMonth() + 1, d: local.getUTCDate(), h: local.getUTCHours(), mi: local.getUTCMinutes(), s: local.getUTCSeconds() };
}

/** The instant a wall clock in `timezone` reads this date and time. A time skipped by DST lands just after the gap. */
export function fromWallClock(w: Wall, timezone: string): number {
  const asUtc = Date.UTC(w.y, w.mo - 1, w.d, w.h, w.mi, w.s);
  const first = asUtc - offsetAt(asUtc, timezone);
  const second = asUtc - offsetAt(first, timezone);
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
