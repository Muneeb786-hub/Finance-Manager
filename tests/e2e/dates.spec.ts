import { expect, test } from "@playwright/test"
import { registerAccount } from "./helpers"

// The browser is deliberately in another timezone than the saved profile.
test.use({ timezoneId: "America/New_York" })

test("new transactions default to today in the saved timezone just after midnight in Pakistan", async ({ page }) => {
  await registerAccount(page, "midnight")
  expect((await page.request.patch("/api/auth/profile", { data: { timezone: "Asia/Karachi" } })).ok()).toBeTruthy()
  const categories = await (await page.request.get("/api/categories")).json()
  const food = categories.find((category: { name: string }) => category.name === "Food")
  const created = await page.request.post("/api/transactions", {
    data: { type: "EXPENSE", amount: 5, categoryId: food.id, date: "2026-08-31T19:30:00.000Z", description: "Late snack" },
  })
  const { id } = await created.json()

  await page.clock.setFixedTime(new Date("2026-09-30T19:30:00.000Z"))
  await page.goto("/transactions")
  await page.getByRole("button", { name: "Add Transaction" }).first().click()
  const dialog = page.getByRole("dialog")
  await expect(dialog.getByLabel("Date")).toHaveValue("2026-10-01")
  await page.keyboard.press("Escape")

  // Editing shows the same calendar and leaves the saved time alone.
  await page.getByRole("row").filter({ hasText: "Late snack" }).getByRole("button").first().click()
  await expect(dialog.getByLabel("Date")).toHaveValue("2026-09-01")
  await dialog.getByLabel("Description").fill("Midnight snack")
  await dialog.locator('button[type="submit"]').click()
  await expect(dialog).toBeHidden()
  const saved = await (await page.request.get(`/api/transactions/${id}`)).json()
  expect(saved).toMatchObject({ description: "Midnight snack", date: "2026-08-31T19:30:00.000Z" })
})

test("goal contributions and recurring payments default to today in the saved timezone", async ({ page }) => {
  await registerAccount(page, "date-defaults")
  expect((await page.request.patch("/api/auth/profile", { data: { timezone: "Asia/Karachi" } })).ok()).toBeTruthy()
  expect((await page.request.post("/api/goals", { data: { title: "New laptop", targetAmount: 500 } })).ok()).toBeTruthy()

  await page.clock.setFixedTime(new Date("2026-09-30T19:30:00.000Z"))
  const dialog = page.getByRole("dialog")
  await page.goto("/goals")
  await page.getByRole("button", { name: "Deposit" }).click()
  await expect(dialog.getByLabel("Date")).toHaveValue("2026-10-01")

  await page.goto("/recurring")
  await page.getByRole("button", { name: /(New|Add).*(Schedule|Recurring)/ }).first().click()
  await expect(dialog.getByLabel("Start / First Run Date")).toHaveValue("2026-10-01")
})

test("a past date picked west of UTC is shown and edited as the same day", async ({ page }) => {
  await registerAccount(page, "west")
  expect((await page.request.patch("/api/auth/profile", { data: { timezone: "America/New_York" } })).ok()).toBeTruthy()
  const categories = await (await page.request.get("/api/categories")).json()
  const food = categories.find((category: { name: string }) => category.name === "Food")
  // Dates picked before this fix were stored at midnight UTC.
  await page.request.post("/api/transactions", {
    data: { type: "EXPENSE", amount: 5, categoryId: food.id, date: "2026-09-05T00:00:00.000Z", description: "Older lunch" },
  })

  await page.goto("/transactions")
  await page.getByRole("button", { name: "Add Transaction" }).first().click()
  const dialog = page.getByRole("dialog")
  await dialog.getByLabel(/^Amount/).fill("8")
  await dialog.getByLabel("Date").fill("2026-09-05")
  await dialog.getByLabel("Description").fill("New lunch")
  await dialog.getByLabel("Category").selectOption({ label: "Food" })
  await dialog.locator('button[type="submit"]').click()
  await expect(dialog).toBeHidden()

  for (const description of ["Older lunch", "New lunch"]) {
    const row = page.getByRole("row").filter({ hasText: description })
    await expect(row).toContainText("Sep 5, 2026")
    await row.getByTitle("Edit transaction").click()
    await expect(dialog.getByLabel("Date")).toHaveValue("2026-09-05")
    await page.keyboard.press("Escape")
  }
})
