import { Temporal } from "@js-temporal/polyfill";

export type ParsedDateInput =
  | { kind: "exact"; date: string }
  | { kind: "out_of_range"; date: string; reason: "past" | "too_far" }
  | { kind: "ambiguous"; reason: "weekday" | "vague"; candidates?: string[] }
  | { kind: "invalid" };

export type ParsedSlotInput<T> =
  | { kind: "matches"; slots: T[]; filterLabel: string }
  | { kind: "no_match"; filterLabel: string }
  | { kind: "invalid" };

const MONTHS: Record<string, number> = {
  jan: 1, january: 1,
  feb: 2, february: 2,
  mar: 3, march: 3,
  apr: 4, april: 4,
  may: 5,
  jun: 6, june: 6,
  jul: 7, july: 7,
  aug: 8, august: 8,
  sep: 9, sept: 9, september: 9,
  oct: 10, october: 10,
  nov: 11, november: 11,
  dec: 12, december: 12,
};

// ISO dayOfWeek: 1 = Monday .. 7 = Sunday
const WEEKDAYS: Record<string, number> = {
  mon: 1, monday: 1,
  tue: 2, tues: 2, tuesday: 2,
  wed: 3, wednesday: 3,
  thu: 4, thur: 4, thurs: 4, thursday: 4,
  fri: 5, friday: 5,
  sat: 6, saturday: 6,
  sun: 7, sunday: 7,
};

const VAGUE_DATE_PATTERN = /^(?:(?:this|next)\s+(?:week|weekend|morning|afternoon|evening)|tonight|soon|earliest|any\s*day|anytime|later(?:\s+this\s+week)?|sometime(?:\s+.+)?|in\s+a\s+(?:few|couple\s+of)\s+days)$/;
const WEEKDAY_PATTERN = /^(?:(?:this|next|on)\s+)?(mon(?:day)?|tue(?:s|sday)?|wed(?:nesday)?|thu(?:r|rs|rsday)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?)(?:\s+(?:morning|afternoon|evening))?$/;
const ISO_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const DAY_MONTH_PATTERN = /^(\d{1,2})(?:st|nd|rd|th)?\s+([a-z]+)(?:\s+(\d{4}))?$/;
const MONTH_DAY_PATTERN = /^([a-z]+)\s+(\d{1,2})(?:st|nd|rd|th)?(?:\s+(\d{4}))?$/;

function toPlainDate(year: number, month: number, day: number): Temporal.PlainDate | null {
  try {
    return Temporal.PlainDate.from({ year, month, day }, { overflow: "reject" });
  } catch {
    return null;
  }
}

function classifyDate(candidate: Temporal.PlainDate, today: Temporal.PlainDate, lastDate: Temporal.PlainDate): ParsedDateInput {
  const date = candidate.toString();
  if (Temporal.PlainDate.compare(candidate, today) < 0) return { kind: "out_of_range", date, reason: "past" };
  if (Temporal.PlainDate.compare(candidate, lastDate) > 0) return { kind: "out_of_range", date, reason: "too_far" };
  return { kind: "exact", date };
}

function resolveDayMonth(day: number, monthName: string, explicitYear: string | undefined, today: Temporal.PlainDate, lastDate: Temporal.PlainDate): ParsedDateInput {
  const month = MONTHS[monthName];
  if (!month) return { kind: "invalid" };
  if (explicitYear) {
    const parsed = toPlainDate(Number(explicitYear), month, day);
    return parsed ? classifyDate(parsed, today, lastDate) : { kind: "invalid" };
  }
  const sameYear = toPlainDate(today.year, month, day);
  if (!sameYear) {
    // Handle Feb 29 when the next year is a leap year within the window.
    const nextYear = toPlainDate(today.year + 1, month, day);
    return nextYear ? classifyDate(nextYear, today, lastDate) : { kind: "invalid" };
  }
  if (Temporal.PlainDate.compare(sameYear, today) < 0) {
    const nextYear = toPlainDate(today.year + 1, month, day);
    if (nextYear && Temporal.PlainDate.compare(nextYear, lastDate) <= 0) {
      return { kind: "exact", date: nextYear.toString() };
    }
  }
  return classifyDate(sameYear, today, lastDate);
}

export function parseDateInput(raw: string, window: { today: string; lastDate: string }): ParsedDateInput {
  const cleaned = raw.trim().toLowerCase().replace(/[,.!?]+/g, " ").replace(/\s+/g, " ").trim();
  if (!cleaned) return { kind: "invalid" };

  const today = Temporal.PlainDate.from(window.today);
  const lastDate = Temporal.PlainDate.from(window.lastDate);

  if (cleaned === "today") return classifyDate(today, today, lastDate);
  if (cleaned === "tomorrow") return classifyDate(today.add({ days: 1 }), today, lastDate);
  if (cleaned === "yesterday") return classifyDate(today.subtract({ days: 1 }), today, lastDate);

  const iso = ISO_DATE_PATTERN.exec(cleaned);
  if (iso) {
    const parsed = toPlainDate(Number(iso[1]), Number(iso[2]), Number(iso[3]));
    return parsed ? classifyDate(parsed, today, lastDate) : { kind: "invalid" };
  }

  const dayMonth = DAY_MONTH_PATTERN.exec(cleaned);
  if (dayMonth && MONTHS[dayMonth[2]]) {
    return resolveDayMonth(Number(dayMonth[1]), dayMonth[2], dayMonth[3], today, lastDate);
  }

  const monthDay = MONTH_DAY_PATTERN.exec(cleaned);
  if (monthDay && MONTHS[monthDay[1]]) {
    return resolveDayMonth(Number(monthDay[2]), monthDay[1], monthDay[3], today, lastDate);
  }

  const weekdayMatch = WEEKDAY_PATTERN.exec(cleaned);
  if (weekdayMatch) {
    const targetDay = WEEKDAYS[weekdayMatch[1]];
    const delta = (targetDay - today.dayOfWeek + 7) % 7;
    const candidates: string[] = [];
    for (const offset of [delta, delta + 7]) {
      const candidate = today.add({ days: offset });
      if (Temporal.PlainDate.compare(candidate, lastDate) <= 0) {
        candidates.push(candidate.toString());
      }
    }
    return { kind: "ambiguous", reason: "weekday", candidates };
  }

  if (VAGUE_DATE_PATTERN.test(cleaned)) {
    return { kind: "ambiguous", reason: "vague" };
  }

  return { kind: "invalid" };
}

const PERIOD_PATTERN = /^(?:in\s+the\s+|any\s+)?(morning|afternoon|evening)(?:\s+(?:slot|slots|time|times|please))?$/;
const CLOCK_PATTERN = /^(?:(around|about|near|at|after|before)\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?(?:\s+please)?$/;
const OUT_OF_RANGE_NUMBER_PATTERN = /^(?:#?\d{1,3}|(\d{1,2}):(\d{2}))$/;

function to24HourCandidates(hour: number, meridiem: string | undefined): number[] | null {
  if (meridiem) {
    if (hour < 1 || hour > 12) return null;
    if (meridiem === "am") return [hour === 12 ? 0 : hour];
    return [hour === 12 ? 12 : hour + 12];
  }
  if (hour > 23) return null;
  if (hour >= 1 && hour <= 11) return [hour, hour + 12];
  return [hour];
}

export function parseSlotInput<T extends { startsAt: string; label: string }>(
  raw: string,
  available: T[],
  timezone: string,
): ParsedSlotInput<T> {
  const cleaned = raw.trim().toLowerCase().replace(/[,.!?]+/g, " ").replace(/\s+/g, " ").trim();
  if (!cleaned) return { kind: "invalid" };

  const localSlots = available.map((slot) => {
    const local = Temporal.Instant.from(slot.startsAt).toZonedDateTimeISO(timezone);
    return { slot, hour: local.hour, totalMinutes: local.hour * 60 + local.minute };
  });

  const periodMatch = PERIOD_PATTERN.exec(cleaned);
  if (periodMatch) {
    const period = periodMatch[1];
    const matches = localSlots
      .filter(({ totalMinutes }) =>
        period === "morning" ? totalMinutes < 12 * 60
          : period === "afternoon" ? totalMinutes >= 12 * 60 && totalMinutes < 17 * 60
            : totalMinutes >= 17 * 60,
      )
      .map(({ slot }) => slot);
    return matches.length
      ? { kind: "matches", slots: matches, filterLabel: period }
      : { kind: "no_match", filterLabel: period };
  }

  const clockMatch = CLOCK_PATTERN.exec(cleaned);
  if (clockMatch) {
    const [, qualifier, rawHour, rawMinute, meridiem] = clockMatch;
    const hour = Number(rawHour);
    const minute = rawMinute === undefined ? undefined : Number(rawMinute);
    const hours = to24HourCandidates(hour, meridiem);
    if (!hours || (minute !== undefined && minute > 59)) {
      return { kind: "no_match", filterLabel: raw.trim() };
    }

    const matches = localSlots.filter((entry) => {
      if (qualifier === "around" || qualifier === "about" || qualifier === "near") {
        const targetMinute = minute ?? 0;
        return hours.some((h) => Math.abs(entry.totalMinutes - (h * 60 + targetMinute)) <= 45);
      }
      if (qualifier === "after") {
        const targetMinute = minute ?? 0;
        return hours.some((h) => entry.totalMinutes >= h * 60 + targetMinute);
      }
      if (qualifier === "before") {
        const targetMinute = minute ?? 0;
        return hours.some((h) => entry.totalMinutes <= h * 60 + targetMinute);
      }
      if (minute !== undefined) {
        return hours.some((h) => entry.totalMinutes === h * 60 + minute);
      }
      return hours.includes(entry.hour);
    }).map(({ slot }) => slot);

    return matches.length
      ? { kind: "matches", slots: matches, filterLabel: raw.trim() }
      : { kind: "no_match", filterLabel: raw.trim() };
  }

  if (OUT_OF_RANGE_NUMBER_PATTERN.test(cleaned)) {
    return { kind: "no_match", filterLabel: raw.trim() };
  }

  return { kind: "invalid" };
}

export function isStaleInteractiveId(input: string): boolean {
  return (
    input.startsWith("VT:") ||
    input.startsWith("D:") ||
    input.startsWith("S:") ||
    input.startsWith("C:SELECT:") ||
    input.startsWith("C:CONFIRM:") ||
    input === "C:MORE" ||
    input === "confirm_updates" ||
    input === "confirm_no_updates" ||
    input === "replace_number" ||
    input === "keep_number"
  );
}
