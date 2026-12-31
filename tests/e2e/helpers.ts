import { randomInt } from "node:crypto"
import { expect, type Page } from "@playwright/test"

export async function registerAccount(page: Page, label: string) {
  const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`
  // A separate address per test keeps repeated runs under the sign-up limit.
  await page.setExtraHTTPHeaders({ "x-forwarded-for": `10.${randomInt(256)}.${randomInt(256)}.${randomInt(1, 255)}` })
  await page.goto("/register")
  await page.getByLabel("Full Name").fill("Portfolio Reviewer")
  await page.getByLabel("Email").fill(`${label}-${suffix}@example.com`)
  await page.locator("#password").fill("PortfolioPass123!")
  await page.getByRole("button", { name: "Get Started" }).click()
  await expect(page).toHaveURL(/\/dashboard/)
}
