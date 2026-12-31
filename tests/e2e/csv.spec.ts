import { expect, test } from "@playwright/test"
import { registerAccount } from "./helpers"

test("exports with default filters and imports the same file", async ({ page }) => {
  await registerAccount(page, "csv")
  const categories = await (await page.request.get("/api/categories?type=EXPENSE")).json()
  const created = await page.request.post("/api/transactions", {
    data: { type: "EXPENSE", amount: 42.125, categoryId: categories[0].id, date: "2026-09-14T18:45:10.000Z", description: "Lunch, with team", paymentMethod: "CARD" },
  })
  const { id } = await created.json()

  await page.goto("/transactions")
  await expect(page.getByText("Lunch, with team").first()).toBeVisible()
  const download = page.waitForEvent("download")
  await page.getByRole("button", { name: "CSV", exact: true }).click()
  const file = await (await download).path()

  expect((await page.request.delete(`/api/transactions/${id}`)).ok()).toBeTruthy()
  await page.reload()
  await page.getByRole("button", { name: "Import CSV" }).click()
  await page.getByLabel("CSV file").setInputFiles({ name: "transactions.csv", mimeType: "text/csv", buffer: (await import("fs")).readFileSync(file) })
  await page.getByRole("button", { name: "Preview import" }).click()
  await expect(page.getByText("1 ready · 0 duplicates skipped · 0 invalid")).toBeVisible()
  await page.getByRole("button", { name: "Confirm 1 rows" }).click()
  await expect(page.getByText("Imported 1 transactions")).toBeVisible()

  const { transactions } = await (await page.request.get("/api/transactions", { maxRetries: 3 })).json()
  expect(transactions).toHaveLength(1)
  expect(transactions[0]).toMatchObject({ amount: 42.125, date: "2026-09-14T18:45:10.000Z", description: "Lunch, with team", paymentMethod: "CARD" })
})
