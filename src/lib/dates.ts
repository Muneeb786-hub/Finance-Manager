type ZonedParts = { year: number; month: number; day: number; hour: number; minute: number; second: number }

export function getZonedParts(date: Date, timeZone: string): ZonedParts {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date)
  const value = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((part) => part.type === type)?.value)
  return { year: value("year"), month: value("month"), day: value("day"), hour: value("hour"), minute: value("minute"), second: value("second") }
}

export function isValidTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone }).format()
    return true
  } catch {
    return false
  }
}

export function zonedDateTimeToUtc(
  year: number,
  month: number,
  day: number,
  timeZone: string,
  hour = 0,
  minute = 0,
  second = 0
): Date {
  let timestamp = Date.UTC(year, month - 1, day, hour, minute, second)
  for (let attempt = 0; attempt < 2; attempt++) {
    const observed = getZonedParts(new Date(timestamp), timeZone)
    const observedAsUtc = Date.UTC(observed.year, observed.month - 1, observed.day, observed.hour, observed.minute, observed.second)
    const desiredAsUtc = Date.UTC(year, month - 1, day, hour, minute, second)
    timestamp += desiredAsUtc - observedAsUtc
  }
  return new Date(timestamp)
}

export function getZonedMonthRange(year: number, month: number, timeZone: string) {
  const nextMonth = month === 12 ? 1 : month + 1
  const nextYear = month === 12 ? year + 1 : year
  const start = zonedDateTimeToUtc(year, month, 1, timeZone)
  const nextStart = zonedDateTimeToUtc(nextYear, nextMonth, 1, timeZone)
  return { start, end: new Date(nextStart.getTime() - 1) }
}

export function getZonedYearMonth(date: Date, timeZone: string) {
  const parts = getZonedParts(date, timeZone)
  return { year: parts.year, month: parts.month }
}


/** Calendar date in the given timezone, as YYYY-MM-DD for date inputs. */
export function getZonedDate(date: Date, timeZone: string) {
  const { year, month, day } = getZonedParts(date, timeZone)
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`
}

const DAY_MS = 24 * 60 * 60 * 1000
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/

/** Dates picked without a time are stored at exactly midnight UTC and stand for that day in every timezone. */
export function isDateOnly(date: Date) {
  return date.getTime() % DAY_MS === 0
}

/** The day a stored date belongs to, as YYYY-MM-DD. */
export function getCalendarDate(date: Date, timeZone: string) {
  return getZonedDate(date, isDateOnly(date) ? "UTC" : timeZone)
}

/** Year, month and day a stored date belongs to. */
export function getCalendarParts(date: Date, timeZone: string) {
  const { year, month, day } = getZonedParts(date, isDateOnly(date) ? "UTC" : timeZone)
  return { year, month, day }
}

/** Query conditions for stored dates that belong to a month, optionally starting some months earlier. */
export function monthConditions(year: number, month: number, timeZone: string, monthsBefore = 0) {
  const firstDay = new Date(Date.UTC(year, month - 1 - monthsBefore, 1)).toISOString().slice(0, 10)
  const lastDay = new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10)
  return dateRangeConditions(firstDay, lastDay, timeZone)
}

/** First instant of a YYYY-MM-DD day in the given timezone. */
export function startOfZonedDay(day: string, timeZone: string) {
  const [year, month, date] = day.split("-").map(Number)
  const start = zonedDateTimeToUtc(year, month, date, timeZone)
  // Where clocks skip midnight for daylight saving time, the day starts an hour later.
  return getZonedDate(start, timeZone) === day ? start : new Date(start.getTime() + 60 * 60 * 1000)
}

/**
 * UTC instant for a picked YYYY-MM-DD day that falls on that day both in UTC and in the given timezone.
 * This is midnight UTC, or local midnight where the local day starts later than that.
 */
export function pickedDayToUtc(day: string, timeZone: string) {
  return new Date(Math.max(new Date(day).getTime(), startOfZonedDay(day, timeZone).getTime()))
}

/** Turn a submitted date into the instant to store. Today is stored with the current time. */
export function submittedDateToUtc(value: string, timeZone: string, now = new Date()) {
  if (!DATE_ONLY.test(value)) return new Date(value)
  return value === getZonedDate(now, timeZone) ? now : pickedDayToUtc(value, timeZone)
}

/** Query conditions for stored dates from one day to another, both included. Full timestamps are used as they are. */
export function dateRangeConditions(from: string | undefined, to: string | undefined, timeZone: string) {
  const conditions = []
  if (from && DATE_ONLY.test(from)) {
    conditions.push({ OR: [{ date: { gte: startOfZonedDay(from, timeZone) } }, { date: new Date(from) }] })
  } else if (from) {
    conditions.push({ date: { gte: new Date(from) } })
  }
  if (to && DATE_ONLY.test(to)) {
    const nextDay = new Date(new Date(to).getTime() + DAY_MS)
    conditions.push({ date: { lt: startOfZonedDay(nextDay.toISOString().slice(0, 10), timeZone), not: nextDay } })
  } else if (to) {
    conditions.push({ date: { lte: new Date(to) } })
  }
  return conditions
}
