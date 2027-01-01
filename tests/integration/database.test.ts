import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import { PrismaClient } from "@prisma/client"

const authState = vi.hoisted(() => ({ userId: "" }))
vi.mock("next-auth", () => ({
  getServerSession: vi.fn(async () => ({ user: { id: authState.userId, email: "integration@example.com" } })),
}))

import { POST as createAsset } from "@/app/api/assets/route"
import { PUT as updateAsset } from "@/app/api/assets/[id]/route"
import { POST as linkDemoAccount } from "@/app/api/bank-sync/linked/route"
import { POST as approveSync } from "@/app/api/bank-sync/[id]/approve/route"
import { POST as processRecurring } from "@/app/api/recurring-transactions/process/route"
import { GET as exportData, DELETE as wipeData } from "@/app/api/account-data/route"
import { GET as getAnalytics } from "@/app/api/analytics/route"
import { GET as getDashboard } from "@/app/api/dashboard/route"
import { GET as getInsights } from "@/app/api/financial-insights/route"
import { GET as getBudgets, POST as createBudget } from "@/app/api/budgets/route"
import { POST as contribute } from "@/app/api/goals/[id]/contributions/route"
import { POST as createRecurring } from "@/app/api/recurring-transactions/route"
import { GET as listTransactions, POST as createTransaction } from "@/app/api/transactions/route"
import { PATCH as updateTransaction } from "@/app/api/transactions/[id]/route"
import { POST as exportCsv } from "@/app/api/transactions/export/route"
import { POST as importCsv } from "@/app/api/transactions/import/route"
import { POST as completeOnboarding } from "@/app/api/onboarding/complete/route"
import { PATCH as updateProfile } from "@/app/api/auth/profile/route"
import { POST as createSync } from "@/app/api/bank-sync/route"
import { db } from "@/lib/db"

const database = new PrismaClient()
const runDatabaseTests = process.env.RUN_DATABASE_TESTS === "true"

describe.runIf(runDatabaseTests)("PostgreSQL-backed API integration", () => {
  const marker = `integration-${Date.now()}`
  let firstUserId: string
  let secondUserId: string
  let firstCategoryId: string
  let secondCategoryId: string
  let firstAccountId: string
  let secondAccountId: string

  beforeAll(async () => {
    const first = await database.user.create({ data: { email: `${marker}-one@example.com`, name: "One" } })
    const second = await database.user.create({ data: { email: `${marker}-two@example.com`, name: "Two" } })
    firstUserId = first.id
    secondUserId = second.id
    firstCategoryId = (await database.category.create({ data: { userId: first.id, name: "Food", type: "EXPENSE" } })).id
    secondCategoryId = (await database.category.create({ data: { userId: second.id, name: "Other", type: "EXPENSE", isDefault: true } })).id
    firstAccountId = (await database.account.create({ data: { userId: first.id, name: "Cash", type: "CASH", openingBalance: "10.1000" } })).id
    secondAccountId = (await database.account.create({ data: { userId: second.id, name: "Other Cash", type: "CASH" } })).id
  })

  afterAll(async () => {
    await database.user.deleteMany({ where: { email: { startsWith: marker } } })
    await database.$disconnect()
  })

  it("persists fixed-precision money and rejects cross-user relations", async () => {
    authState.userId = firstUserId
    const createdResponse = await createAsset(new Request("http://localhost/api/assets", {
      method: "POST",
      body: JSON.stringify({ name: "Gold", category: "GOLD", value: 0.1, quantity: 0.00000001 }),
    }))
    expect(createdResponse.status).toBe(201)
    const asset = await createdResponse.json()
    expect((await database.asset.findUniqueOrThrow({ where: { id: asset.id } })).value.toFixed(4)).toBe("0.1000")

    authState.userId = secondUserId
    const updateResponse = await updateAsset(new Request(`http://localhost/api/assets/${asset.id}`, {
      method: "PUT",
      body: JSON.stringify({ name: "Stolen", category: "OTHER", value: 100 }),
    }), { params: Promise.resolve({ id: asset.id }) })
    expect(updateResponse.status).toBe(404)

    const linkResponse = await linkDemoAccount(new Request("http://localhost/api/bank-sync/linked", {
      method: "POST",
      body: JSON.stringify({ provider: "CARD", identifier: "4242", accountId: firstAccountId }),
    }))
    expect(linkResponse.status).toBe(400)

    authState.userId = firstUserId
    const budgetResponse = await createBudget(new Request("http://localhost/api/budgets", {
      method: "POST",
      body: JSON.stringify({ categoryId: secondCategoryId, amount: 100, month: 9, year: 2026 }),
    }))
    expect(budgetResponse.status).toBe(404)

    const recurringResponse = await createRecurring(new Request("http://localhost/api/recurring-transactions", {
      method: "POST",
      body: JSON.stringify({ type: "EXPENSE", amount: 10, categoryId: secondCategoryId, description: "Foreign category", frequency: "MONTHLY", startDate: "2026-09-14" }),
    }))
    expect(recurringResponse.status).toBe(404)

    const transaction = await database.transaction.create({
      data: { userId: firstUserId, type: "EXPENSE", amount: 1, categoryId: firstCategoryId, description: "Ownership edit", date: new Date() },
    })
    const transactionUpdate = await updateTransaction(new Request("http://localhost", {
      method: "PATCH",
      body: JSON.stringify({ type: "EXPENSE", amount: 1, categoryId: firstCategoryId, accountId: secondAccountId, description: "Ownership edit", date: new Date().toISOString() }),
    }), { params: Promise.resolve({ id: transaction.id }) })
    expect(transactionUpdate.status).toBe(400)
  })

  it("approves a simulated charge exactly once under concurrency", async () => {
    authState.userId = firstUserId
    const pending = await database.pendingSyncTransaction.create({
      data: { userId: firstUserId, merchant: "Demo Merchant", amount: "12.3400", currency: "USD", suggestedCategoryId: firstCategoryId, accountId: firstAccountId },
    })
    const request = () => new Request(`http://localhost/api/bank-sync/${pending.id}/approve`, {
      method: "POST",
      body: JSON.stringify({ categoryId: firstCategoryId, accountId: firstAccountId }),
    })
    const responses = await Promise.all([
      approveSync(request(), { params: Promise.resolve({ id: pending.id }) }),
      approveSync(request(), { params: Promise.resolve({ id: pending.id }) }),
    ])
    expect(responses.every((response) => response.ok)).toBe(true)
    expect(await database.transaction.count({ where: { userId: firstUserId, description: "Demo Merchant" } })).toBe(1)

    const rejected = await database.pendingSyncTransaction.create({
      data: { userId: firstUserId, merchant: "Ownership Check", amount: 5, currency: "USD", suggestedCategoryId: firstCategoryId },
    })
    const rejectedResponse = await approveSync(new Request("http://localhost", {
      method: "POST",
      body: JSON.stringify({ categoryId: secondCategoryId }),
    }), { params: Promise.resolve({ id: rejected.id }) })
    expect(rejectedResponse.status).toBe(400)
  })

  it("processes a recurring occurrence once and exports then wipes every financial model", async () => {
    authState.userId = firstUserId
    const recurring = await database.recurringTransaction.create({
      data: {
        userId: firstUserId,
        categoryId: firstCategoryId,
        accountId: firstAccountId,
        type: "EXPENSE",
        amount: "25.0000",
        description: "Monthly demo",
        frequency: "MONTHLY",
        startDate: new Date("2026-01-01T00:00:00.000Z"),
        nextRunDate: new Date("2026-01-01T00:00:00.000Z"),
      },
    })
    const results = await Promise.all([processRecurring(), processRecurring()])
    expect(results.every((response) => response.ok)).toBe(true)
    expect(await database.transaction.count({ where: { recurringTransactionId: recurring.id } })).toBe(1)

    await database.linkedAccountSync.create({
      data: { userId: firstUserId, accountId: firstAccountId, provider: "CARD", accountName: "Demo Card", identifier: "4242" },
    })
    const exported = await exportData()
    const backup = await exported.json()
    expect(backup.version).toBe(2)
    expect(backup.assets.length).toBeGreaterThan(0)
    expect(backup.pendingSyncTransactions.length).toBeGreaterThan(0)
    expect(backup.linkedAccountSyncs.length).toBeGreaterThan(0)

    const wiped = await wipeData(new Request("http://localhost/api/account-data", {
      method: "DELETE",
      body: JSON.stringify({ confirmationPhrase: "DELETE MY DATA" }),
    }))
    expect(wiped.ok).toBe(true)
    expect(await database.user.findUnique({ where: { id: firstUserId } })).not.toBeNull()
    expect(await database.transaction.count({ where: { userId: firstUserId } })).toBe(0)
    expect(await database.asset.count({ where: { userId: firstUserId } })).toBe(0)
    expect(await database.pendingSyncTransaction.count({ where: { userId: firstUserId } })).toBe(0)
    expect(await database.linkedAccountSync.count({ where: { userId: firstUserId } })).toBe(0)
  })

  it("exports with blank filters and re-imports the same transactions", async () => {
    const user = await database.user.create({ data: { email: `${marker}-csv@example.com`, name: "CSV" } })
    authState.userId = user.id
    const category = await database.category.create({ data: { userId: user.id, name: "Food", type: "EXPENSE" } })
    const account = await database.account.create({ data: { userId: user.id, name: "Cash", type: "CASH" } })
    const shared = { userId: user.id, categoryId: category.id, type: "EXPENSE" as const, date: new Date("2026-09-14T18:45:10.000Z") }
    await database.transaction.createMany({
      data: [
        { ...shared, amount: "42.1255", description: 'Lunch, "special"\nsecond line', accountId: account.id, paymentMethod: "CARD", tags: ["work", "team"] },
        { ...shared, amount: "3.5000", description: "Coffee" },
        { ...shared, amount: "3.5000", description: "Coffee" },
      ],
    })
    const fields = { amount: true, date: true, description: true, accountId: true, categoryId: true, paymentMethod: true, tags: true, type: true } as const
    const ledger = () => database.transaction.findMany({ where: { userId: user.id }, select: fields, orderBy: [{ description: "asc" }] })
    const original = await ledger()

    const exported = await exportCsv(new Request("http://localhost/api/transactions/export", {
      method: "POST",
      body: JSON.stringify({ search: "", type: "", categoryId: "", paymentMethod: "", startDate: "", endDate: "", minAmount: "", maxAmount: "", sortBy: "date", sortOrder: "desc" }),
    }))
    expect(exported.status).toBe(200)
    const csv = await exported.text()
    const submit = async (confirm: boolean) => {
      const response = await importCsv(new Request("http://localhost/api/transactions/import", { method: "POST", body: JSON.stringify({ csv, confirm }) }))
      expect(response.status).toBe(200)
      return response.json()
    }

    expect((await submit(false)).counts).toEqual({ total: 3, ready: 0, invalid: 0, duplicates: 3 })

    await database.transaction.deleteMany({ where: { userId: user.id } })
    expect((await submit(true)).imported).toBe(3)
    expect(await ledger()).toEqual(original)
    expect((await submit(true)).imported).toBe(0)
    expect(await database.transaction.count({ where: { userId: user.id } })).toBe(3)
  })

  it("rejects foreign onboarding categories and rolls back a failed setup", async () => {
    const user = await database.user.create({ data: { email: `${marker}-setup@example.com`, name: "Before" } })
    authState.userId = user.id
    const category = await database.category.create({ data: { userId: user.id, name: "Food", type: "EXPENSE" } })
    await database.account.create({ data: { userId: user.id, name: "Cash", type: "CASH", openingBalance: 5 } })
    const setup = {
      name: "After", preferredCurrency: "PKR", timezone: "Asia/Karachi", initialBalance: 900,
      budgetCategoryId: category.id, budgetAmount: 100, goalTitle: "Reserve", goalTargetAmount: 3000,
    }
    const submit = (changes: Partial<typeof setup> & { seedDemoData?: boolean } = {}) =>
      completeOnboarding(new Request("http://localhost/api/onboarding/complete", { method: "POST", body: JSON.stringify({ ...setup, ...changes }) }))
    const state = async () => ({
      user: await database.user.findUniqueOrThrow({ where: { id: user.id }, select: { name: true, preferredCurrency: true, timezone: true, onboardingComplete: true } }),
      accounts: await database.account.findMany({ where: { userId: user.id } }),
      categories: await database.category.count({ where: { userId: user.id } }),
      transactions: await database.transaction.count({ where: { userId: user.id } }),
      budgets: await database.budget.count({ where: { userId: user.id } }),
      goals: await database.savingsGoal.count({ where: { userId: user.id } }),
      notifications: await database.notification.count({ where: { userId: user.id } }),
    })
    const before = await state()

    expect((await submit({ budgetCategoryId: secondCategoryId })).status).toBe(400)
    expect(await state()).toEqual(before)
    expect((await submit({ budgetCategoryId: secondCategoryId, seedDemoData: true })).status).toBe(400)
    expect(await state()).toEqual(before)

    // The goal is written after the profile, account and budget, and this target overflows its column.
    expect((await submit({ goalTargetAmount: 1e18 })).status).toBe(500)
    expect(await state()).toEqual(before)

    expect((await submit()).status).toBe(200)
    const after = await state()
    expect(after.user).toEqual({ name: "After", preferredCurrency: "PKR", timezone: "Asia/Karachi", onboardingComplete: true })
    expect(after.accounts[0].openingBalance.toNumber()).toBe(900)
    expect(after).toMatchObject({ budgets: 1, goals: 1, notifications: 1 })

    expect((await submit({ seedDemoData: true })).status).toBe(200)
    expect((await state()).transactions).toBeGreaterThan(0)
  })

  it("saves a currency choice without changing the rest of the profile", async () => {
    const user = await database.user.create({ data: { email: `${marker}-currency@example.com`, name: "Keep Me", timezone: "Asia/Karachi" } })
    authState.userId = user.id
    const patch = (body: unknown) => updateProfile(new Request("http://localhost/api/auth/profile", { method: "PATCH", body: JSON.stringify(body) }))
    expect((await patch({ preferredCurrency: "PKR" })).status).toBe(200)
    expect((await patch({ preferredCurrency: "rupees" })).status).toBe(400)
    expect((await patch({})).status).toBe(400)
    expect(await database.user.findUniqueOrThrow({ where: { id: user.id } })).toMatchObject({ preferredCurrency: "PKR", name: "Keep Me", timezone: "Asia/Karachi" })
  })

  it("never records a PKR charge as the same number of dollars", async () => {
    const user = await database.user.create({ data: { email: `${marker}-sync@example.com`, preferredCurrency: "USD" } })
    authState.userId = user.id
    await database.category.create({ data: { userId: user.id, name: "Subscriptions", type: "EXPENSE" } })
    const receive = async (rawText: string) => {
      const response = await createSync(new Request("http://localhost/api/bank-sync", { method: "POST", body: JSON.stringify({ rawText }) }))
      expect(response.status).toBe(201)
      return response.json()
    }
    const approve = (id: string, body: unknown) =>
      approveSync(new Request("http://localhost", { method: "POST", body: JSON.stringify(body) }), { params: Promise.resolve({ id }) })
    const rupeeAlert = "Paid Rs. 5,600.00 at NETFLIX using Meezan Visa Debit Card ending 4242 on 06-09-2026."

    const charge = await receive(rupeeAlert)
    expect(charge.currency).toBe("PKR")
    for (const body of [{}, { isRecurring: true }, { amount: 5600 }, { currency: "USD" }, { amount: 5600, currency: "PKR" }]) {
      const response = await approve(charge.id, body)
      expect(response.status).toBe(409)
      expect((await response.json()).code).toBe("CURRENCY_MISMATCH")
    }
    expect(await database.transaction.count({ where: { userId: user.id } })).toBe(0)
    expect(await database.recurringTransaction.count({ where: { userId: user.id } })).toBe(0)
    expect((await database.pendingSyncTransaction.findUniqueOrThrow({ where: { id: charge.id } })).status).toBe("PENDING")

    expect((await approve(charge.id, { amount: 20.15, currency: "USD" })).status).toBe(200)
    const dollarCharge = await receive("Paid $15.49 at SPOTIFY using Visa Card ending 4242 on 06-09-2026.")
    expect(dollarCharge.currency).toBe("USD")
    expect((await approve(dollarCharge.id, {})).status).toBe(200)

    await database.user.update({ where: { id: user.id }, data: { preferredCurrency: "PKR" } })
    expect((await approve((await receive(rupeeAlert)).id, {})).status).toBe(200)
    const amounts = await database.transaction.findMany({ where: { userId: user.id }, select: { amount: true }, orderBy: { amount: "asc" } })
    expect(amounts.map((row) => row.amount.toNumber())).toEqual([15.49, 20.15, 5600])
  })

  it("retries write conflicts and never reports an unrecorded charge as added", async () => {
    const user = await database.user.create({ data: { email: `${marker}-conflict@example.com` } })
    authState.userId = user.id
    const category = await database.category.create({ data: { userId: user.id, name: "Food", type: "EXPENSE" } })
    const pending = await database.pendingSyncTransaction.create({
      data: { userId: user.id, merchant: "Conflict", amount: 5, currency: "USD", suggestedCategoryId: category.id },
    })
    const approve = () => approveSync(new Request("http://localhost", { method: "POST", body: "{}" }), { params: Promise.resolve({ id: pending.id }) })
    const conflict = Object.assign(new Error("write conflict"), { code: "P2034" })
    const transaction = vi.spyOn(db, "$transaction")

    transaction.mockRejectedValue(conflict)
    expect((await approve()).status).toBe(409)
    expect(await database.transaction.count({ where: { userId: user.id } })).toBe(0)

    transaction.mockRestore()
    vi.spyOn(db, "$transaction").mockRejectedValueOnce(conflict)
    const response = await approve()
    expect(response.status).toBe(200)
    expect((await response.json()).transaction.amount).toBe(5)
    expect(await database.transaction.count({ where: { userId: user.id } })).toBe(1)
    vi.restoreAllMocks()
  })

  it("records today's transactions at the current time in the saved timezone", async () => {
    const user = await database.user.create({ data: { email: `${marker}-midnight@example.com`, timezone: "Asia/Karachi" } })
    authState.userId = user.id
    const category = await database.category.create({ data: { userId: user.id, name: "Food", type: "EXPENSE" } })
    const createOn = async (date: string) => {
      const response = await createTransaction(new Request("http://localhost", {
        method: "POST",
        body: JSON.stringify({ type: "EXPENSE", amount: 5, categoryId: category.id, date, description: "Late snack" }),
      }))
      expect(response.status).toBe(201)
      return (await response.json()).date
    }

    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-09-30T19:30:00.000Z") })
    try {
      // It is 00:30 on 1 October in Karachi.
      expect(await createOn("2026-10-01")).toBe("2026-09-30T19:30:00.000Z")
      expect(await createOn("2026-09-30")).toBe("2026-09-30T00:00:00.000Z")

      await database.user.update({ where: { id: user.id }, data: { timezone: "America/New_York" } })
      vi.setSystemTime(new Date("2026-10-01T00:30:00.000Z"))
      expect(await createOn("2026-09-30")).toBe("2026-10-01T00:30:00.000Z")
    } finally {
      vi.useRealTimers()
    }
  })

  it("keeps picked days on their own date west of UTC without changing stored times", async () => {
    const user = await database.user.create({ data: { email: `${marker}-west@example.com`, timezone: "America/New_York" } })
    authState.userId = user.id
    const category = await database.category.create({ data: { userId: user.id, name: "Rent", type: "EXPENSE" } })
    const fields = { type: "EXPENSE" as const, amount: 5, categoryId: category.id }
    const post = (body: unknown) => new Request("http://localhost", { method: "POST", body: JSON.stringify(body) })

    const created = await (await createTransaction(post({ ...fields, date: "2026-09-01", description: "Picked" }))).json()
    expect(created.date).toBe("2026-09-01T04:00:00.000Z")
    const evening = await database.transaction.create({ data: { ...fields, userId: user.id, description: "Evening", date: new Date("2026-09-02T02:30:00.000Z") } })
    await database.transaction.create({ data: { ...fields, userId: user.id, description: "Older", date: new Date("2026-09-01T00:00:00.000Z") } })
    await database.transaction.create({ data: { ...fields, userId: user.id, description: "Next day", date: new Date("2026-09-02T00:00:00.000Z") } })

    const listed = await (await listTransactions(new Request("http://localhost/api/transactions?startDate=2026-09-01&endDate=2026-09-01"))).json()
    expect(listed.transactions.map((row: { description: string }) => row.description).sort()).toEqual(["Evening", "Older", "Picked"])
    const csv = await (await exportCsv(post({ startDate: "2026-09-01", endDate: "2026-09-01" }))).text()
    expect(csv).toContain("Older")
    expect(csv).not.toContain("Next day")

    const edit = async (date: string) =>
      (await (await updateTransaction(post({ ...fields, date, description: "Edited" }), { params: Promise.resolve({ id: evening.id }) })).json()).date
    expect(await edit("2026-09-01")).toBe("2026-09-02T02:30:00.000Z")
    expect(await edit("2026-08-20")).toBe("2026-08-20T04:00:00.000Z")

    const goal = await database.savingsGoal.create({ data: { userId: user.id, title: "Laptop", targetAmount: 500 } })
    const deposit = await (await contribute(post({ amount: 5, date: "2026-09-01" }), { params: Promise.resolve({ id: goal.id }) })).json()
    expect(deposit.contribution.date).toBe("2026-09-01T04:00:00.000Z")

    const schedule = await (await createRecurring(post({ ...fields, description: "Rent", frequency: "YEARLY", startDate: "2026-09-01" }))).json()
    expect(schedule.nextRunDate).toBe("2026-09-01T00:00:00.000Z")
    await processRecurring()
    const posted = await database.transaction.findFirstOrThrow({ where: { recurringTransactionId: schedule.id } })
    expect(posted.date.toISOString()).toBe("2026-09-01T04:00:00.000Z")
  })

  it("counts picked days in their own month west of UTC and keeps real timestamps in the local month", async () => {
    const user = await database.user.create({ data: { email: `${marker}-months@example.com`, timezone: "America/New_York" } })
    authState.userId = user.id
    const category = await database.category.create({ data: { userId: user.id, name: "Food", type: "EXPENSE" } })
    const rows = [
      ["2026-09-01T00:00:00.000Z", 10], // picked 1 September
      ["2026-09-01T02:30:00.000Z", 20], // evening of 31 August
      ["2026-10-01T00:00:00.000Z", 40], // picked 1 October
      ["2026-10-01T02:30:00.000Z", 80], // evening of 30 September
    ] as const
    await database.transaction.createMany({
      data: rows.map(([date, amount]) => ({ userId: user.id, categoryId: category.id, type: "EXPENSE" as const, amount, date: new Date(date), description: date })),
    })

    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-09-15T12:00:00.000Z") })
    try {
      const get = (path: string) => new Request(`http://localhost/api/${path}`)
      const dashboard = await (await getDashboard()).json()
      expect(dashboard.monthlyTrends.slice(-2).map((row: { expenses: number }) => row.expenses)).toEqual([20, 90])
      expect(dashboard.spendingByCategory[0].value).toBe(90)

      const analytics = await (await getAnalytics(get("analytics?months=3"))).json()
      expect(analytics.trends.map((row: { expenses: number }) => row.expenses)).toEqual([0, 20, 90])
      expect(analytics.metrics.totalPeriodExpenses).toBe(110)
      expect(analytics.dailySpending.filter((row: { amount: number }) => row.amount > 0)).toEqual([
        { day: 1, date: "Sep 1", amount: 10 },
        { day: 30, date: "Sep 30", amount: 80 },
      ])

      const spent = async (month: number) => {
        const { unbudgetedCategories } = await (await getBudgets(get(`budgets?month=${month}&year=2026`))).json()
        return unbudgetedCategories[0].spent
      }
      expect([await spent(8), await spent(9), await spent(10)]).toEqual([20, 90, 40])

      const insights = await (await getInsights(get("financial-insights?month=9&year=2026"))).json()
      expect(insights.metrics.monthlyExpenses).toBe(90)
      expect(insights.period.monthName).toBe("September")
    } finally {
      vi.useRealTimers()
    }
    const stored = await database.transaction.findMany({ where: { userId: user.id }, orderBy: { date: "asc" } })
    expect(stored.map((row) => row.date.toISOString())).toEqual(rows.map(([date]) => date))
  })
})
