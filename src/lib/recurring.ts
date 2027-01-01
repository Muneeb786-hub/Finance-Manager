import { MoneyValue, multiplyMoney, toDecimal } from "./decimal"
import { getZonedParts, isDateOnly, zonedDateTimeToUtc } from "./dates"

export type RecurrenceFrequency = "DAILY" | "WEEKLY" | "MONTHLY" | "YEARLY"

/**
 * Next occurrence on the user's calendar, whatever timezone the server runs in.
 * Picked days stay at midnight UTC. Timed schedules keep their local time in the saved timezone.
 */
export function advanceNextRunDate(fromDate: Date, frequency: RecurrenceFrequency, timeZone = "UTC"): Date {
  const zone = isDateOnly(fromDate) ? "UTC" : timeZone
  const { year, month, day, hour, minute, second } = getZonedParts(fromDate, zone)
  const next = new Date(Date.UTC(year, month - 1, day))
  switch (frequency) {
    case "DAILY":
      next.setUTCDate(day + 1)
      break
    case "WEEKLY":
      next.setUTCDate(day + 7)
      break
    case "MONTHLY":
      next.setUTCMonth(month)
      // Handle edge cases like Jan 31 -> Feb 28
      if (next.getUTCDate() !== day) next.setUTCDate(0)
      break
    case "YEARLY":
      next.setUTCFullYear(year + 1)
      break
  }
  const result = zonedDateTimeToUtc(next.getUTCFullYear(), next.getUTCMonth() + 1, next.getUTCDate(), zone, hour, minute, second)
  return new Date(result.getTime() + fromDate.getUTCMilliseconds())
}

export function calculateMonthlyEquivalent(amount: MoneyValue, frequency: RecurrenceFrequency): number {
  switch (frequency) {
    case "DAILY":
      return Math.round(multiplyMoney(amount, 30) * 100) / 100
    case "WEEKLY":
      return Math.round(multiplyMoney(amount, 52 / 12) * 100) / 100
    case "MONTHLY":
      return toDecimal(amount).toDecimalPlaces(2).toNumber()
    case "YEARLY":
      return Math.round(multiplyMoney(amount, 1 / 12) * 100) / 100
    default:
      return toDecimal(amount).toNumber()
  }
}
