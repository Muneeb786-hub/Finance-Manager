import { expect, test } from "@playwright/test"
import { registerAccount } from "./helpers"

test("currency choice is saved and PKR charges need a converted amount", async ({ page }) => {
  await registerAccount(page, "currency")
  const switcher = page.getByTitle("Switch currency")
  const savedCurrency = async () => (await (await page.request.get("/api/auth/profile", { maxRetries: 3 })).json()).preferredCurrency

  await expect(switcher).toContainText("USD")
  await page.request.post("/api/bank-sync", {
    data: { rawText: "Paid Rs. 5,600.00 at NETFLIX using Meezan Visa Debit Card ending 4242 on 06-09-2026." },
  })
  await page.reload()
  await page.getByRole("button", { name: "Add to Expenses" }).click()
  const amount = page.getByLabel("Amount in USD")
  await expect(amount).toHaveValue("")
  await page.getByRole("button", { name: "Save & Add" }).click()
  await expect(page.getByText("Enter the amount in USD", { exact: true })).toBeVisible()
  await amount.fill("20.15")
  const approval = page.waitForResponse((response) => response.url().endsWith("/approve"))
  await page.getByRole("button", { name: "Save & Add" }).click()
  expect((await approval).status()).toBe(200)
  await expect(page.getByText(/Recorded \$20\.15 for Netflix/)).toBeVisible()
  const { transactions } = await (await page.request.get("/api/transactions", { maxRetries: 3 })).json()
  expect(transactions.map((row: { amount: number }) => row.amount)).toEqual([20.15])

  await switcher.click()
  await page.getByRole("menuitem", { name: /Pakistani Rupee/ }).click()
  await expect(switcher).toContainText("PKR")
  await expect.poll(savedCurrency).toBe("PKR")

  // The profile decides, not whatever this browser remembered.
  await page.evaluate(() => localStorage.setItem("preferredCurrency", "EUR"))
  await page.reload()
  await expect(switcher).toContainText("PKR")

  await page.route("**/api/auth/profile", (route) =>
    route.request().method() === "PATCH" ? route.fulfill({ status: 500, json: { message: "Failed" } }) : route.continue()
  )
  await switcher.click()
  await page.getByRole("menuitem", { name: /US Dollar/ }).click()
  await expect(page.getByText("Could not save your currency. Please try again.")).toBeVisible()
  await expect(switcher).toContainText("PKR")
})
