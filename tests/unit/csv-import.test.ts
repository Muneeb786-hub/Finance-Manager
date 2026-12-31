import { describe, expect, it } from "vitest"
import { importFingerprint, parseCsv, parseCsvDate } from "@/lib/csv-import"

describe("CSV transaction import", () => {
  it("parses quoted commas and escaped quotes", () => {
    const rows = parseCsv('date,type,amount,category,description\n2026-09-01,EXPENSE,12.50,Food,"Coffee, large ""special"""')
    expect(rows).toHaveLength(1)
    expect(rows[0].description).toBe('Coffee, large "special"')
  })

  it("creates stable duplicate fingerprints", () => {
    const row = { type: "EXPENSE", amount: 0.1, date: new Date("2026-09-01T00:00:00Z"), description: "Coffee", categoryId: "food" }
    expect(importFingerprint("user", row)).toBe(importFingerprint("user", { ...row }))
    expect(importFingerprint("other", row)).not.toBe(importFingerprint("user", row))
  })

  it("accepts exported headers and line breaks inside quoted cells", () => {
    const rows = parseCsv('"ID","Time (UTC)","Payment Method","Description"\r\n"a1","09:30:00","CARD","Lunch\nwith team"\r\n')
    expect(rows).toEqual([{ id: "a1", timeutc: "09:30:00", paymentmethod: "CARD", description: "Lunch\nwith team" }])
  })

  it("restores the exported UTC time and still accepts dates without one", () => {
    expect(parseCsvDate("2026-09-01", "09:30:15").toISOString()).toBe("2026-09-01T09:30:15.000Z")
    expect(parseCsvDate("2026-09-01", "9:30:15").toISOString()).toBe("2026-09-01T09:30:15.000Z")
    expect(parseCsvDate("2026-09-01").toISOString()).toBe("2026-09-01T00:00:00.000Z")
    expect(Number.isNaN(parseCsvDate("2026-09-01", "soon").getTime())).toBe(true)
  })
})
