import { randomInt, randomUUID } from "node:crypto"
import { expect, test, type Page } from "@playwright/test"
import { generateSync } from "otplib"

// New users report in UTC, so keep the browser on the same calendar day and month.
test.use({ timezoneId: "UTC" })

const password = "PortfolioPass123!"

async function registerFromUi(page: Page) {
  // Registration and sign-in are rate limited per address. A separate address per test keeps
  // retries and repeated local runs from using up each other's allowance.
  await page.setExtraHTTPHeaders({ "x-forwarded-for": `10.${randomInt(256)}.${randomInt(256)}.${randomInt(1, 255)}` })

  const email = `e2e-${randomUUID()}@example.com`
  await page.goto("/register")
  await page.getByLabel("Full Name").fill("Demo Reviewer")
  await page.getByLabel("Email").fill(email)
  await page.locator("#password").fill(password)
  await page.getByRole("button", { name: "Get Started" }).click()
  await expect(page).toHaveURL(/\/dashboard/)
  await expect(page.getByRole("heading", { name: "Welcome back, Demo" })).toBeVisible()
  return email
}

async function openFromSidebar(page: Page, name: string, url: RegExp) {
  await page.getByRole("complementary").getByRole("link", { name, exact: true }).click()
  await expect(page).toHaveURL(url)
}

test("adds a transaction and tracks it against a new budget", async ({ page }) => {
  await registerFromUi(page)

  await openFromSidebar(page, "Transactions", /\/transactions/)
  await expect(page.getByText("No transactions found")).toBeVisible()
  await page.getByRole("button", { name: "Add Transaction" }).first().click()

  const transactionDialog = page.getByRole("dialog", { name: "New Transaction" })
  await transactionDialog.getByLabel(/^Amount/).fill("42.50")
  await transactionDialog.getByLabel("Description").fill("Weekly groceries")
  await transactionDialog.getByLabel("Category").selectOption({ label: "Food" })
  await transactionDialog.getByLabel("Payment Method").selectOption("DEBIT_CARD")
  await transactionDialog.getByLabel(/^Tags/).fill("groceries, essential")
  await transactionDialog.getByRole("button", { name: "Add Transaction" }).click()

  await expect(transactionDialog).toBeHidden()
  const row = page.getByRole("row").filter({ hasText: "Weekly groceries" })
  await expect(row).toHaveCount(1)
  await expect(row).toContainText("Food")
  await expect(row).toContainText("DEBIT CARD")
  await expect(row).toContainText("#groceries")
  await expect(row).toContainText("-$42.50")

  await openFromSidebar(page, "Budgets", /\/budgets/)
  await expect(page.getByText("Unbudgeted Spending Detected")).toBeVisible()
  await page.getByRole("button", { name: "Set First Budget" }).click()

  const budgetDialog = page.getByRole("dialog", { name: "Set Category Budget" })
  await budgetDialog.getByLabel("Expense Category").click()
  await page.getByRole("option", { name: "Food" }).click()
  await budgetDialog.getByLabel(/^Monthly Budget Limit/).fill("170")
  await budgetDialog.locator('button[type="submit"]').click()

  await expect(budgetDialog).toBeHidden()
  await expect(page.getByRole("heading", { name: "Food", exact: true })).toBeVisible()
  await expect(page.getByText("Limit: $170 / month")).toBeVisible()
  await expect(page.getByText("$42.50 spent of $170")).toBeVisible()
  await expect(page.getByText("$127.50 left")).toBeVisible()
  await expect(page.getByText("Unbudgeted Spending Detected")).toBeHidden()

  await page.reload()
  await expect(page.getByText("$42.50 spent of $170")).toBeVisible()
})

test("approves a fictional SMS charge into expenses", async ({ page }) => {
  await registerFromUi(page)

  await page.getByRole("button", { name: "Demo SMS Sync" }).click()
  const syncDialog = page.getByRole("dialog", { name: "Demo SMS Sync" })
  await syncDialog.getByRole("button", { name: "Paste Bank SMS" }).click()
  await syncDialog
    .getByLabel("Bank / Easypaisa SMS Text")
    .fill("Paid Rs. 1,250.00 at DEMO COFFEE HOUSE using Meezan Visa Debit Card ending 0000.")
  await syncDialog.getByRole("button", { name: "Parse SMS & Simulate" }).click()
  await expect(syncDialog).toBeHidden()

  const charge = page.getByText(/1,250 at DEMO COFFEE HOUSE/)
  await expect(charge).toBeVisible()

  // A detected charge must stay out of the ledger until it is approved.
  await openFromSidebar(page, "Transactions", /\/transactions/)
  await expect(charge).toBeVisible()
  await expect(page.getByText("No transactions found")).toBeVisible()

  // The charge is in PKR and the ledger is in USD, so approving it asks for the USD amount first.
  await expect(page.getByText(/in PKR\. Enter what it cost in USD to add it\./)).toBeVisible()
  await page.getByRole("button", { name: "Add to Expenses" }).click()
  const amountInput = page.getByLabel("Amount in USD")
  await expect(amountInput).toHaveValue("")
  await page.getByRole("button", { name: "Save & Add" }).click()
  await expect(page.getByText("Enter the amount in USD", { exact: true })).toBeVisible()
  await expect(page.getByText("No transactions found")).toBeVisible()

  await amountInput.fill("4.50")
  await page.getByRole("button", { name: "Save & Add" }).click()
  await expect(page.getByText("New Charge Detected")).toBeHidden()

  const row = page.getByRole("row").filter({ hasText: "DEMO COFFEE HOUSE" })
  await expect(row).toHaveCount(1)
  await expect(row).toContainText("#demo-sync")
  await expect(row).toContainText("-$4.50")

  await page.reload()
  await expect(row).toHaveCount(1)
  await expect(page.getByText("New Charge Detected")).toBeHidden()
})

test("enables 2FA and signs back in with an authenticator code", async ({ page }) => {
  const email = await registerFromUi(page)

  await openFromSidebar(page, "Settings", /\/settings/)
  await page.getByRole("button", { name: "Enable 2FA" }).click()

  const setupDialog = page.getByRole("dialog", { name: "Set Up Two-Factor Authentication" })
  await expect(setupDialog.getByAltText("2FA QR Code")).toBeVisible()
  const secret = await setupDialog.locator("input[readonly]").inputValue()
  expect(secret).toMatch(/^[A-Z2-7]{16,}$/)

  const setupEpoch = Math.floor(Date.now() / 1000)
  const setupCode = generateSync({ secret, epoch: setupEpoch })
  await setupDialog.getByLabel("Enter 6-Digit Code from App").fill(setupCode)
  await setupDialog.getByRole("button", { name: "Activate 2FA" }).click()
  await expect(setupDialog.getByText("2FA is now active!")).toBeVisible()
  await expect(setupDialog.getByText(/^[0-9A-F]{4}-[0-9A-F]{4}$/)).toHaveCount(8)
  await setupDialog.getByRole("button", { name: "I Have Saved My Backup Codes" }).click()
  await expect(page.getByRole("button", { name: "Disable 2FA" })).toBeVisible()

  await page.getByRole("button", { name: "Sign out" }).click()
  await expect(page).toHaveURL(/\/login/)
  await page.goto("/dashboard")
  await expect(page).toHaveURL(/\/login/)

  await page.getByLabel("Email").fill(email)
  await page.locator("#password").fill(password)
  await page.getByRole("button", { name: "Sign In", exact: true }).click()

  // The password alone must not create a session.
  const codeInput = page.getByLabel("6-Digit Authenticator Code")
  await expect(codeInput).toBeVisible()
  expect(await (await page.request.get("/api/auth/session")).json()).toEqual({})

  // The code that turned 2FA on must not work a second time.
  await codeInput.fill(setupCode)
  await page.getByRole("button", { name: "Verify & Sign In" }).click()
  await expect(page.getByText("Invalid 6-digit verification code.")).toBeVisible()

  // The following code is already accepted, as it would be from a clock running slightly fast.
  await codeInput.fill(generateSync({ secret, epoch: setupEpoch + 30 }))
  await page.getByRole("button", { name: "Verify & Sign In" }).click()
  await expect(page).toHaveURL(/\/dashboard/)
  await expect(page.getByText(email)).toBeVisible()
})
