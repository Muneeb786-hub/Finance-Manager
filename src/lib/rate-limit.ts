import { NextResponse } from "next/server"

type Bucket = { count: number; resetAt: number }

const globalBuckets = globalThis as unknown as {
  financeRateLimitBuckets?: Map<string, Bucket>
}

const buckets = globalBuckets.financeRateLimitBuckets ?? new Map<string, Bucket>()
globalBuckets.financeRateLimitBuckets = buckets

const SWEEP_THRESHOLD = 10_000

export function configuredLimit(
  name: "RATE_LIMIT_LOGIN_MAX" | "RATE_LIMIT_REGISTRATION_MAX" | "RATE_LIMIT_WEBHOOK_MAX",
  fallback: number
) {
  const value = Number(process.env[name])
  return Number.isInteger(value) && value > 0 ? value : fallback
}

// The identity must be something the caller can't change to get a fresh allowance, such as a user id.
// Address headers like X-Forwarded-For are set by the caller, so they don't qualify.
export function checkRateLimit(
  namespace: string,
  identity: string,
  limit: number,
  windowMs: number
): { allowed: boolean; retryAfterSeconds: number } {
  const now = Date.now()
  const key = `${namespace}:${identity}`
  const current = buckets.get(key)

  if (!current || current.resetAt <= now) {
    // Callers choose the identity, so drop expired entries before the map grows too large.
    if (buckets.size >= SWEEP_THRESHOLD) {
      buckets.forEach((bucket, bucketKey) => {
        if (bucket.resetAt <= now) buckets.delete(bucketKey)
      })
    }
    buckets.set(key, { count: 1, resetAt: now + windowMs })
    return { allowed: true, retryAfterSeconds: 0 }
  }

  if (current.count >= limit) {
    return {
      allowed: false,
      retryAfterSeconds: Math.max(1, Math.ceil((current.resetAt - now) / 1000)),
    }
  }

  current.count += 1
  return { allowed: true, retryAfterSeconds: 0 }
}

export function rateLimitResponse(retryAfterSeconds: number) {
  return NextResponse.json(
    { message: "Too many requests. Please try again shortly." },
    { status: 429, headers: { "Retry-After": String(retryAfterSeconds) } }
  )
}
