/*
 * "When active" column of an alert rule.
 *   "Always" / empty        → always
 *   "Sun–Thu 08:00–18:00"   → those days, those hours
 *   "Daily 22:00–05:00"     → every day, overnight window
 *   "Mon-Fri" / "Sat, Sun"  → those days, all day
 * Times are the building's local time.
 */

const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
export type Schedule = { days: Set<number> | null; start: number | null; end: number | null };

const dayIndex = (token: string) => DAYS.indexOf(token.trim().toLowerCase().slice(0, 3));

export function parseSchedule(text: string | null | undefined): Schedule | null {
  if (!text || /^\s*(always|24\/7)\s*$/i.test(text)) return { days: null, start: null, end: null };
  const t = text.replace(/[–—]/g, '-').toLowerCase();
  const times = [...t.matchAll(/(\d{1,2})[:.](\d{2})/g)].map((m) => Number(m[1]) * 60 + Number(m[2]));
  let start: number | null = null;
  let end: number | null = null;
  if (times.length >= 2) [start, end] = times;
  else if (times.length === 1) return null;

  const dayPart = t.replace(/\d{1,2}[:.]\d{2}\s*-?\s*/g, ' ').trim();
  let days: Set<number> | null = null;
  if (dayPart && !/daily|every\s*day|all\s*days/.test(dayPart)) {
    days = new Set<number>();
    for (const piece of dayPart.split(/[,&]|\band\b/)) {
      const range = piece.split('-').map((p) => p.trim()).filter(Boolean);
      if (range.length === 2) {
        const a = dayIndex(range[0]);
        const b = dayIndex(range[1]);
        if (a < 0 || b < 0) return null;
        for (let d = a; ; d = (d + 1) % 7) {
          days.add(d);
          if (d === b) break;
        }
      } else if (range.length === 1) {
        if (/weekday/.test(range[0])) [1, 2, 3, 4, 5].forEach((d) => days!.add(d));
        else if (/weekend/.test(range[0])) [0, 6].forEach((d) => days!.add(d));
        else {
          const d = dayIndex(range[0]);
          if (d < 0) return null;
          days.add(d);
        }
      }
    }
    if (!days.size) return null;
  }
  return { days, start, end };
}

/** Is the rule active now, in the building's time zone? Unreadable schedules count as always. */
export function isActiveNow(text: string | null | undefined, timeZone: string, now = new Date()) {
  const schedule = parseSchedule(text);
  if (!schedule) return true;
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
      .formatToParts(now)
      .map((p) => [p.type, p.value]),
  );
  const day = dayIndex(parts.weekday);
  const minute = Number(parts.hour) * 60 + Number(parts.minute);
  if (schedule.start === null || schedule.end === null) return !schedule.days || schedule.days.has(day);
  if (schedule.start <= schedule.end) return (!schedule.days || schedule.days.has(day)) && minute >= schedule.start && minute < schedule.end;
  // Overnight (22:00–05:00): the evening belongs to the listed day, the early hours to the day after.
  if (minute >= schedule.start) return !schedule.days || schedule.days.has(day);
  if (minute < schedule.end) return !schedule.days || schedule.days.has((day + 6) % 7);
  return false;
}
