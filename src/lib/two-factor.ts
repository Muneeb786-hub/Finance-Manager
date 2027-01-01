import { generateSecret, generateURI, verifySync } from "otplib"
import QRCode from "qrcode"
import crypto from "crypto"
import bcrypt from "bcryptjs"
import type { Prisma } from "@prisma/client"

export interface TwoFactorSetupData {
  secret: string
  otpauth: string
  qrCodeDataUrl: string
}

const ENCRYPTED_PREFIX = "enc:v1:"

function encryptionKey(): Buffer {
  const configured = process.env.TWO_FACTOR_ENCRYPTION_KEY || process.env.NEXTAUTH_SECRET
  if (!configured) {
    throw new Error("TWO_FACTOR_ENCRYPTION_KEY is required")
  }
  return crypto.createHash("sha256").update(configured).digest()
}

export function encryptTwoFactorSecret(secret: string): string {
  const iv = crypto.randomBytes(12)
  const cipher = crypto.createCipheriv("aes-256-gcm", encryptionKey(), iv)
  const ciphertext = Buffer.concat([cipher.update(secret, "utf8"), cipher.final()])
  const tag = cipher.getAuthTag()
  return `${ENCRYPTED_PREFIX}${iv.toString("base64")}:${tag.toString("base64")}:${ciphertext.toString("base64")}`
}

export function decryptTwoFactorSecret(value: string): string {
  if (!value.startsWith(ENCRYPTED_PREFIX)) return value // legacy plaintext; re-encrypted on next setup
  const [ivPart, tagPart, ciphertextPart] = value.slice(ENCRYPTED_PREFIX.length).split(":")
  if (!ivPart || !tagPart || !ciphertextPart) throw new Error("Invalid encrypted 2FA secret")
  const decipher = crypto.createDecipheriv("aes-256-gcm", encryptionKey(), Buffer.from(ivPart, "base64"))
  decipher.setAuthTag(Buffer.from(tagPart, "base64"))
  return Buffer.concat([
    decipher.update(Buffer.from(ciphertextPart, "base64")),
    decipher.final(),
  ]).toString("utf8")
}

/**
 * Generate a new TOTP secret and QR code for the user
 */
export async function generateTwoFactorSetup(userEmail: string): Promise<TwoFactorSetupData> {
  const secret = generateSecret()
  const appName = "Finance Manager"
  const otpauth = generateURI({
    secret,
    label: userEmail,
    issuer: appName,
  })

  const qrCodeDataUrl = await QRCode.toDataURL(otpauth, {
    margin: 1,
    width: 200,
    color: {
      dark: "#000000",
      light: "#ffffff",
    },
  })

  return {
    secret,
    otpauth,
    qrCodeDataUrl,
  }
}

// Used codes are kept for 10 minutes, well past the 90 seconds or so that a code can be accepted.
const USED_CODE_RETENTION_STEPS = 20

function cleanTwoFactorToken(token: string): string {
  return token.trim().replace(/\s+/g, "")
}

/**
 * Find the 30-second time step a 6-digit TOTP token belongs to, or null if it is not valid now.
 * This does not check for reuse. Use consumeTwoFactorToken wherever a code grants something.
 */
function matchTwoFactorTimeStep(token: string, secret: string): number | null {
  if (!token || !secret) return null
  const cleanToken = cleanTwoFactorToken(token)
  if (cleanToken.length !== 6) return null

  try {
    const result = verifySync({
      token: cleanToken,
      secret,
      // Accept one adjacent 30-second step for normal authenticator/device clock drift.
      epochTolerance: 30,
    })
    return result.valid && "timeStep" in result ? result.timeStep : null
  } catch (err) {
    return null
  }
}

/**
 * Verify a 6-digit TOTP token against a user's secret, without marking it as used
 */
export function verifyTwoFactorToken(token: string, secret: string): boolean {
  return matchTwoFactorTimeStep(token, secret) !== null
}

/**
 * Verify a TOTP token and mark it as used. Returns false if it is invalid or was already accepted.
 * The insert decides the winner, so only one of several concurrent requests can use a code.
 */
export async function consumeTwoFactorToken(
  client: Prisma.TransactionClient,
  userId: string,
  token: string,
  secret: string
): Promise<boolean> {
  const timeStep = matchTwoFactorTimeStep(token, secret)
  if (timeStep === null) return false

  const { count } = await client.usedTwoFactorCode.createMany({
    data: [{ userId, timeStep, code: cleanTwoFactorToken(token) }],
    skipDuplicates: true,
  })
  if (count !== 1) return false

  await client.usedTwoFactorCode.deleteMany({
    where: { userId, timeStep: { lt: timeStep - USED_CODE_RETENTION_STEPS } },
  })
  return true
}

/**
 * Generate 8 emergency one-time backup recovery codes
 */
export function generateBackupCodes(count: number = 8): string[] {
  const codes: string[] = []
  for (let i = 0; i < count; i++) {
    const raw = crypto.randomBytes(4).toString("hex").toUpperCase()
    // Format as XXXX-XXXX
    codes.push(`${raw.slice(0, 4)}-${raw.slice(4, 8)}`)
  }
  return codes
}

export async function hashBackupCodes(codes: string[]): Promise<string[]> {
  return Promise.all(codes.map((code) => bcrypt.hash(normalizeBackupCode(code), 10)))
}

export async function secureStoredBackupCodes(codes: string[]): Promise<string[]> {
  return Promise.all(codes.map((code) => code.startsWith("$2") ? code : bcrypt.hash(normalizeBackupCode(code), 10)))
}

function normalizeBackupCode(code: string): string {
  return code.trim().replace(/[-\s]/g, "").toUpperCase()
}

/**
 * Verify if an entered code matches one of the user's backup codes,
 * and if valid, returns the updated list of remaining codes.
 */
export async function verifyAndConsumeBackupCode(
  inputCode: string,
  backupCodes: string[]
): Promise<{ valid: boolean; remainingCodes: string[] }> {
  if (!inputCode || !backupCodes || backupCodes.length === 0) {
    return { valid: false, remainingCodes: backupCodes || [] }
  }

  const normalizedInput = normalizeBackupCode(inputCode)
  let matchIndex = -1
  for (let index = 0; index < backupCodes.length; index++) {
    const stored = backupCodes[index]
    const matches = stored.startsWith("$2")
      ? await bcrypt.compare(normalizedInput, stored)
      : normalizeBackupCode(stored) === normalizedInput
    if (matches) {
      matchIndex = index
      break
    }
  }

  if (matchIndex !== -1) {
    const remainingCodes = [...backupCodes]
    remainingCodes.splice(matchIndex, 1)
    return { valid: true, remainingCodes }
  }

  return { valid: false, remainingCodes: backupCodes }
}
