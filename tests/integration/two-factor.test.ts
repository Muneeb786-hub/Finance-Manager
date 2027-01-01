import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import bcrypt from "bcryptjs"
import { generateSecret, generateSync } from "otplib"

const authState = vi.hoisted(() => ({ userId: "" }))
vi.mock("next-auth", () => ({
  getServerSession: vi.fn(async () => ({ user: { id: authState.userId, email: "two-factor@example.com" } })),
}))

import { POST as enableTwoFactor } from "@/app/api/auth/2fa/verify/route"
import { POST as disableTwoFactor } from "@/app/api/auth/2fa/disable/route"
import { authOptions } from "@/lib/auth"
import { db } from "@/lib/db"
import { encryptTwoFactorSecret } from "@/lib/two-factor"

const password = "PortfolioPass123!"
const marker = `two-factor-${Date.now()}`

const post = (body: unknown) => new Request("http://localhost/api/auth/2fa", { method: "POST", body: JSON.stringify(body) })
const codeAt = (secret: string, offsetSeconds = 0) =>
  generateSync({ secret, epoch: Math.floor(Date.now() / 1000) + offsetSeconds })

// Resolves to the user's id, or to the reason the sign-in was refused.
async function signIn(email: string, twoFactorCode: string): Promise<string> {
  const { authorize } = (authOptions.providers[0] as any).options
  try {
    return (await authorize({ email, password, twoFactorCode }, { headers: {} }))?.id ?? "REFUSED"
  } catch (error) {
    return (error as Error).message
  }
}

// Each setup hashes eight recovery codes, which is slow on a busy machine.
describe.runIf(process.env.RUN_DATABASE_TESTS === "true")("single-use authenticator codes", { timeout: 60_000 }, () => {
  let passwordHash: string
  let email: string
  let userId: string
  let secret: string
  let userNumber = 0

  async function createUser(withTwoFactor: boolean) {
    email = `${marker}-${++userNumber}@example.com`
    secret = generateSecret()
    const user = await db.user.create({
      data: {
        email,
        passwordHash,
        ...(withTwoFactor && { twoFactorEnabled: true, twoFactorSecret: encryptTwoFactorSecret(secret) }),
      },
    })
    userId = authState.userId = user.id
  }

  beforeAll(async () => {
    process.env.TWO_FACTOR_ENCRYPTION_KEY ||= "integration-test-key-at-least-32-characters"
    process.env.RATE_LIMIT_LOGIN_MAX = "1000"
    passwordHash = await bcrypt.hash(password, 4)
  })

  // Hold the clock mid-step so a code never changes between being generated and being checked.
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"], now: Math.floor(Date.now() / 30_000) * 30_000 + 15_000 })
  })

  afterAll(async () => {
    vi.useRealTimers()
    await db.user.deleteMany({ where: { email: { startsWith: marker } } })
    await db.$disconnect()
  })

  it("does not accept the setup code again at sign-in", async () => {
    await createUser(false)
    const code = codeAt(secret)
    expect((await enableTwoFactor(post({ secret, code }))).status).toBe(200)

    expect(await signIn(email, code)).toBe("INVALID_2FA_CODE")
    expect(await signIn(email, codeAt(secret, 30))).toBe(userId)
  })

  it("lets only one of several concurrent sign-ins use a code", async () => {
    await createUser(true)
    const code = codeAt(secret)
    const results = await Promise.all(Array.from({ length: 8 }, () => signIn(email, code)))

    expect(results.filter((result) => result === userId)).toHaveLength(1)
    expect(results.filter((result) => result === "INVALID_2FA_CODE")).toHaveLength(7)
    expect(await signIn(email, ` ${code.slice(0, 3)} ${code.slice(3)} `)).toBe("INVALID_2FA_CODE")
  })

  it("lets only one of several concurrent setup requests use a code", async () => {
    await createUser(false)
    const code = codeAt(secret)
    const responses = await Promise.all(Array.from({ length: 5 }, () => enableTwoFactor(post({ secret, code }))))

    expect(responses.filter((response) => response.status === 200)).toHaveLength(1)
  })

  it("keeps a code used after 2FA is turned off and set up again", async () => {
    await createUser(true)
    const code = codeAt(secret)
    expect((await disableTwoFactor(post({ password, code }))).status).toBe(200)
    expect((await enableTwoFactor(post({ secret, code }))).status).toBe(400)
    expect((await db.user.findUniqueOrThrow({ where: { id: userId } })).twoFactorEnabled).toBe(false)
  })

  it("does not accept a sign-in code again to turn 2FA off", async () => {
    await createUser(true)
    const code = codeAt(secret)
    expect(await signIn(email, code)).toBe(userId)
    expect((await disableTwoFactor(post({ password, code }))).status).toBe(400)
    expect((await db.user.findUniqueOrThrow({ where: { id: userId } })).twoFactorEnabled).toBe(true)
  })

  it("still accepts each different valid code, in any order, and only for its own user", async () => {
    await createUser(true)
    expect(await signIn(email, codeAt(secret, 30))).toBe(userId)
    expect(await signIn(email, codeAt(secret))).toBe(userId)
    expect(await signIn(email, codeAt(secret, -30))).toBe(userId)

    const sharedSecret = secret
    await createUser(true)
    await db.user.update({ where: { id: userId }, data: { twoFactorSecret: encryptTwoFactorSecret(sharedSecret) } })
    expect(await signIn(email, codeAt(sharedSecret))).toBe(userId)
  })

  it("does not use up a code when the password is wrong, and clears out old codes", async () => {
    await createUser(true)
    await db.usedTwoFactorCode.create({ data: { userId, timeStep: 1, code: "123456" } })
    const code = codeAt(secret)
    const { authorize } = (authOptions.providers[0] as any).options
    expect(await authorize({ email, password: "wrong", twoFactorCode: code }, { headers: {} })).toBeNull()
    expect(await signIn(email, code)).toBe(userId)
    expect(await db.usedTwoFactorCode.findMany({ where: { userId } })).toMatchObject([{ code }])
  })
})
