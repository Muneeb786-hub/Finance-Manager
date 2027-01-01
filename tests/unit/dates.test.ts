import { describe, expect, it } from "vitest"
import { formatDate } from "@/lib/utils"
import { getCalendarDate, getZonedDate, getZonedMonthRange, getZonedYearMonth, isValidTimeZone, pickedDayToUtc, submittedDateToUtc } from "@/lib/dates"

describe("timezone-aware reporting periods", () => {
  it("maps the same instant to the user's local month", () => {
    const instant = new Date("2026-09-30T20:30:00.000Z")
    expect(getZonedYearMonth(instant, "UTC")).toEqual({ year: 2026, month: 9 })
    expect(getZonedYearMonth(instant, "Asia/Karachi")).toEqual({ year: 2026, month: 10 })
  })

  it("returns UTC bounds for a local calendar month", () => {
    const range = getZonedMonthRange(2026, 9, "Asia/Karachi")
    expect(range.start.toISOString()).toBe("2026-08-31T19:00:00.000Z")
    expect(range.end.toISOString()).toBe("2026-09-30T18:59:59.999Z")
  })

  it("moves to the next day at midnight in Pakistan, not at midnight UTC", () => {
    expect(getZonedDate(new Date("2026-12-31T18:59:59.000Z"), "Asia/Karachi")).toBe("2026-12-31")
    expect(getZonedDate(new Date("2026-12-31T19:00:00.000Z"), "Asia/Karachi")).toBe("2027-01-01")
    expect(getZonedDate(new Date("2027-01-01T00:30:00.000Z"), "America/New_York")).toBe("2026-12-31")
  })

  it("validates IANA timezone names", () => {
    expect(isValidTimeZone("America/New_York")).toBe(true)
    expect(isValidTimeZone("Not/A_Zone")).toBe(false)
  })
})

describe("picked days", () => {
  it("fall on the same day in UTC and in the saved timezone all year", () => {
    const zones = ["UTC", "Asia/Karachi", "Pacific/Kiritimati", "America/New_York", "America/Los_Angeles", "America/Santiago", "America/Havana", "Pacific/Pago_Pago"]
    for (const zone of zones) {
      for (let offset = 0; offset < 365; offset++) {
        const day = new Date(Date.UTC(2026, 0, 1 + offset)).toISOString().slice(0, 10)
        const stored = pickedDayToUtc(day, zone)
        expect([zone, stored.toISOString().slice(0, 10), getZonedDate(stored, zone)]).toEqual([zone, day, day])
      }
    }
  })

  it("keep midnight UTC in Pakistan and use local midnight in New York", () => {
    expect(pickedDayToUtc("2026-09-05", "Asia/Karachi").toISOString()).toBe("2026-09-05T00:00:00.000Z")
    expect(pickedDayToUtc("2026-09-05", "America/New_York").toISOString()).toBe("2026-09-05T04:00:00.000Z")
  })

  it("store today with the current time and leave full timestamps alone", () => {
    const now = new Date("2026-10-01T00:30:00.000Z")
    expect(submittedDateToUtc("2026-09-30", "America/New_York", now)).toBe(now)
    expect(submittedDateToUtc("2026-09-12T23:15:00.000Z", "America/New_York", now).toISOString()).toBe("2026-09-12T23:15:00.000Z")
  })

  it("show dates that were stored at midnight UTC on the day that was picked", () => {
    expect(getCalendarDate(new Date("2026-09-05T00:00:00.000Z"), "America/New_York")).toBe("2026-09-05")
    expect(formatDate("2026-09-05T00:00:00.000Z", "America/New_York")).toBe("Sep 5, 2026")
    expect(formatDate("2026-09-05T04:00:00.000Z", "America/New_York")).toBe("Sep 5, 2026")
    expect(formatDate("2026-09-05T02:30:00.000Z", "America/New_York")).toBe("Sep 4, 2026")
  })
})
