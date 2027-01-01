import { afterAll, afterEach, describe, expect, it, vi } from "vitest"

const authState = vi.hoisted(() => ({ userId: "" }))
vi.mock("next-auth", () => ({
  getServerSession: vi.fn(async () => ({ user: { id: authState.userId, email: "demo-data@example.com" } })),
}))

import { GET as getDashboard } from "@/app/api/dashboard/route"
import { POST as resetDemo } from "@/app/api/onboarding/reset-demo/route"
import { getCalendarDate } from "@/lib/dates"
import { db } from "@/lib/db"

const marker = `demo-data-${Date.now()}`
const serverTimeZone = process.env.TZ

describe.runIf(process.env.RUN_DATABASE_TESTS === "true")("demo workspace dates", { timeout: 30_000 }, () => {
  afterEach(() => {
    vi.useRealTimers()
    if (serverTimeZone === undefined) delete process.env.TZ
    else process.env.TZ = serverTimeZone
  })

  afterAll(async () => {
    await db.user.deleteMany({ where: { email: { startsWith: marker } } })
    await db.$disconnect()
  })

  const cases = ["Asia/Karachi", "UTC", "America/Los_Angeles"].flatMap((server) => [
    { server, user: "America/New_York", now: "2027-01-01T12:00:00Z", months: ["2026-11", "2026-12", "2027-01"] },
    { server, user: "Asia/Karachi", now: "2027-01-01T12:00:00Z", months: ["2026-11", "2026-12", "2027-01"] },
    // Already January in UTC and Pakistan, still December for this user.
    { server, user: "America/New_York", now: "2027-01-01T02:00:00Z", months: ["2026-10", "2026-11", "2026-12"] },
  ])

  it.each(cases)("stay on the right day with the server in $server and the user in $user at $now", async ({ server, user: timezone, now, months }) => {
    process.env.TZ = server
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(now) })
    const user = await db.user.create({
      data: {
        email: `${marker}-${Math.random()}@example.com`,
        timezone,
        // The reset keeps default categories only.
        categories: { create: [{ name: "Salary", type: "INCOME", isDefault: true }, { name: "Rent", type: "EXPENSE", isDefault: true }, { name: "Food", type: "EXPENSE", isDefault: true }] },
      },
    })
    authState.userId = user.id
    expect((await resetDemo()).status).toBe(200)

    const days = async (description: string) =>
      (await db.transaction.findMany({ where: { userId: user.id, description }, orderBy: { date: "asc" } })).map(({ date }) => getCalendarDate(date, timezone))
    expect(await days("Monthly Tech Salary")).toEqual(months.map((month) => `${month}-01`))
    expect(await days("Apartment Rent Payment")).toEqual(months.map((month) => `${month}-02`))

    const [currentYear, currentMonth] = months[2].split("-").map(Number)
    expect(await db.budget.findFirstOrThrow({ where: { userId: user.id } })).toMatchObject({ year: currentYear, month: currentMonth })

    const netflix = await db.recurringTransaction.findFirstOrThrow({ where: { userId: user.id, description: "Netflix Standard" } })
    expect(netflix.nextRunDate.toISOString()).toBe("2027-01-04T00:00:00.000Z")
    const goal = await db.savingsGoal.findFirstOrThrow({ where: { userId: user.id, title: "Japan Summer Trip" } })
    expect(goal.targetDate?.toISOString()).toBe(`${currentYear + 1}-08-15T00:00:00.000Z`)

    expect(JSON.stringify(await (await getDashboard()).json())).toContain('"currentMonthIncome":4200')
  })
})
