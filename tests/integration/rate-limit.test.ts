import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const authState = vi.hoisted(() => ({ userId: "" }))
vi.mock("next-auth", () => ({
  getServerSession: vi.fn(async () => ({ user: { id: authState.userId, email: "rate-limit@example.com" } })),
}))

import { POST as verifySetup } from "@/app/api/auth/2fa/verify/route"
import { POST as register } from "@/app/api/auth/register/route"
import { POST as receiveSms } from "@/app/api/bank-sync/webhook/route"
import { db } from "@/lib/db"

const marker = `rate-limit-${Date.now()}`
let requestNumber = 0

// Every request claims a new address, as a caller trying to dodge the limits would.
function post(body: unknown) {
  requestNumber += 1
  return new Request("http://localhost/api", {
    method: "POST",
    headers: { "x-forwarded-for": `203.0.113.${requestNumber}`, "x-real-ip": `198.51.100.${requestNumber}` },
    body: JSON.stringify(body),
  })
}

describe.runIf(process.env.RUN_DATABASE_TESTS === "true")("rate limits ignore address headers", { timeout: 60_000 }, () => {
  beforeEach(() => {
    (globalThis as any).financeRateLimitBuckets.clear()
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.useRealTimers()
  })

  afterAll(async () => {
    await db.user.deleteMany({ where: { email: { startsWith: marker } } })
    await db.$disconnect()
  })

  const signUp = (name: string, password = "PortfolioPass123!") =>
    register(post({ name: "Reviewer", email: `${marker}-${name}@example.com`, password, confirmPassword: password }))

  it("caps sign-ups across all callers, without counting invalid forms", async () => {
    vi.stubEnv("RATE_LIMIT_REGISTRATION_MAX", "2")
    vi.useFakeTimers({ toFake: ["Date"] })
    for (let attempt = 0; attempt < 4; attempt++) expect((await signUp("invalid", "x")).status).toBe(400)

    expect((await signUp("one")).status).toBe(201)
    expect((await signUp("one")).status).toBe(409)
    const limited = await signUp("two")
    expect(limited.status).toBe(429)
    expect(Number(limited.headers.get("Retry-After"))).toBeGreaterThan(0)
    expect(await db.user.count({ where: { email: `${marker}-two@example.com` } })).toBe(0)

    vi.setSystemTime(Date.now() + 60 * 60 * 1000)
    expect((await signUp("two")).status).toBe(201)
  })

  it("limits SMS alerts per token owner, and bad tokens don't use up their allowance", async () => {
    vi.stubEnv("RATE_LIMIT_WEBHOOK_MAX", "2")
    for (const name of ["first", "second"]) {
      await db.user.create({ data: { email: `${marker}-sms-${name}@example.com`, syncWebhookToken: `${marker}-${name}` } })
    }
    const send = (token: string) => receiveSms(post({ token: `${marker}-${token}`, text: "Paid Rs. 1,250.00 at DEMO COFFEE HOUSE" }))

    for (let attempt = 0; attempt < 4; attempt++) expect((await send("unknown")).status).toBe(403)
    expect((await send("first")).status).toBe(200)
    expect((await send("first")).status).toBe(200)
    expect((await send("first")).status).toBe(429)
    expect((await send("second")).status).toBe(200)
  })

  it("limits 2FA setup attempts per signed-in user", async () => {
    const attempt = (userId: string) => {
      authState.userId = userId
      return verifySetup(post({ secret: "not a real secret", code: "000000" }))
    }
    for (let count = 0; count < 8; count++) expect((await attempt(`${marker}-a`)).status).toBe(400)
    expect((await attempt(`${marker}-a`)).status).toBe(429)
    expect((await attempt(`${marker}-b`)).status).toBe(400)
  })
})
