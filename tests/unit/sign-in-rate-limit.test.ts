import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const findUnique = vi.hoisted(() => vi.fn())
vi.mock("@/lib/db", () => ({ db: { user: { findUnique } } }))

import bcrypt from "bcryptjs"
import { authOptions } from "@/lib/auth"

const password = "PortfolioPass123!"
const passwordHash = bcrypt.hashSync(password, 4)

async function signIn(email: string, attemptPassword: string, headers: Record<string, string> = {}) {
  const { authorize } = (authOptions.providers[0] as any).options
  try {
    return (await authorize({ email, password: attemptPassword }, { headers })) ? "SIGNED_IN" : "REFUSED"
  } catch (error) {
    return (error as Error).message
  }
}

describe("sign-in rate limit", () => {
  beforeEach(() => {
    vi.stubEnv("RATE_LIMIT_LOGIN_MAX", "3")
    ;(globalThis as any).financeRateLimitBuckets.clear()
    findUnique.mockImplementation(async ({ where }) =>
      where.email.startsWith("missing") ? null : { id: where.email, email: where.email, passwordHash, twoFactorEnabled: false }
    )
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.useRealTimers()
  })

  it("does not give more attempts to a caller who changes address headers", async () => {
    for (let attempt = 0; attempt < 3; attempt++) {
      expect(await signIn("owner@example.com", "wrong", {
        "x-forwarded-for": `203.0.113.${attempt}`,
        "x-real-ip": `198.51.100.${attempt}`,
      })).toBe("REFUSED")
    }
    expect(await signIn("owner@example.com", password, { "x-forwarded-for": "203.0.113.99", "x-real-ip": "198.51.100.99" })).toBe("RATE_LIMITED")
    expect(await signIn("OWNER@Example.com", password)).toBe("RATE_LIMITED")
  })

  it("does not let attempts on one account block another, even from the same address", async () => {
    const headers = { "x-forwarded-for": "203.0.113.1" }
    for (let attempt = 0; attempt < 4; attempt++) await signIn("target@example.com", "wrong", headers)
    expect(await signIn("target@example.com", password, headers)).toBe("RATE_LIMITED")
    expect(await signIn("other@example.com", password, headers)).toBe("SIGNED_IN")
  })

  it("limits unknown emails the same way as real accounts", async () => {
    for (let attempt = 0; attempt < 3; attempt++) expect(await signIn("missing@example.com", "wrong")).toBe("REFUSED")
    expect(await signIn("missing@example.com", "wrong")).toBe("RATE_LIMITED")
  })

  it("allows sign-in again once the window has passed", async () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    for (let attempt = 0; attempt < 4; attempt++) await signIn("owner@example.com", "wrong")
    expect(await signIn("owner@example.com", password)).toBe("RATE_LIMITED")
    vi.setSystemTime(Date.now() + 15 * 60 * 1000)
    expect(await signIn("owner@example.com", password)).toBe("SIGNED_IN")
  })
})
