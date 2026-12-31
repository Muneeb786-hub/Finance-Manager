import { expect, type Page } from "@playwright/test"

export async function registerAccount(page: Page, label: string) {
  const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`
  await page.goto("/register")
  await page.getByLabel("Full Name").fill("Portfolio Reviewer")
  await page.getByLabel("Email").fill(`${label}-${suffix}@example.com`)
  await page.locator("#password").fill("PortfolioPass123!")
  await page.getByRole("button", { name: "Get Started" }).click()
  // The dev server compiles these routes on first use, which can take a while.
  await expect(page).toHaveURL(/\/dashboard/, { timeout: 60_000 })
}
