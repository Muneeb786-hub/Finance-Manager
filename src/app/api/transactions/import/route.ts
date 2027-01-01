import { NextResponse } from "next/server"
import { getServerSession } from "next-auth"
import { z } from "zod"
import { db } from "@/lib/db"
import { authOptions } from "@/lib/auth"
import { importFingerprint, parseCsv, parseCsvDate } from "@/lib/csv-import"

const ImportRequestSchema = z.object({
  csv: z.string().min(1).max(1_000_000),
  confirm: z.boolean().default(false),
})

// The import preview shows these messages.
const requiredText = () => z.string("Required")
const filledText = () => requiredText().trim().min(1, "String must contain at least 1 character(s)")

const RowSchema = z.object({
  id: z.string().trim().optional(),
  type: requiredText().transform((value) => value.toUpperCase()).pipe(z.enum(["INCOME", "EXPENSE"], {
    error: (issue) => `Invalid enum value. Expected 'INCOME' | 'EXPENSE', received '${issue.input}'`,
  })),
  amount: z.coerce.number({
    error: (issue) => Number.isNaN(issue.input) ? "Expected number, received nan" : "Number must be finite",
  }).positive("Number must be greater than 0"),
  date: requiredText(),
  timeutc: z.string().trim().optional(),
  category: filledText(),
  description: filledText(),
  account: z.string().trim().optional(),
  paymentmethod: z.string().trim().optional(),
  tags: z.string().optional(),
}).refine((row) => !Number.isNaN(parseCsvDate(row.date, row.timeutc).getTime()), {
  message: "Invalid date",
  path: ["date"],
})

export async function POST(request: Request) {
  const session = await getServerSession(authOptions)
  const userId = (session?.user as { id?: string } | undefined)?.id
  if (!userId) return NextResponse.json({ message: "Unauthorized" }, { status: 401 })

  const body = ImportRequestSchema.safeParse(await request.json().catch(() => null))
  if (!body.success) return NextResponse.json({ message: "Invalid CSV import request" }, { status: 400 })
  const rows = parseCsv(body.data.csv)
  if (!rows.length || rows.length > 500) {
    return NextResponse.json({ message: "CSV must contain between 1 and 500 data rows" }, { status: 400 })
  }

  const [categories, accounts] = await Promise.all([
    db.category.findMany({ where: { userId } }),
    db.account.findMany({ where: { userId } }),
  ])
  const prepared = rows.map((raw, index) => {
    const parsed = RowSchema.safeParse(raw)
    if (!parsed.success) return { row: index + 2, status: "INVALID" as const, errors: parsed.error.issues.map((issue) => issue.message), raw }
    const category = categories.find((candidate) => candidate.type === parsed.data.type && candidate.name.toLowerCase() === parsed.data.category.toLowerCase())
    // Exports made before accounts could be blank used "N/A" for unassigned rows.
    const accountName = parsed.data.account?.toLowerCase()
    const account = accountName
      ? accounts.find((candidate) => candidate.name.toLowerCase() === accountName)
      : undefined
    const errors = [
      !category ? `Unknown ${parsed.data.type.toLowerCase()} category: ${parsed.data.category}` : null,
      accountName && accountName !== "n/a" && !account ? `Unknown account: ${parsed.data.account}` : null,
    ].filter((value): value is string => Boolean(value))
    if (errors.length || !category) return { row: index + 2, status: "INVALID" as const, errors, raw }
    const transaction = {
      userId,
      type: parsed.data.type,
      amount: parsed.data.amount,
      date: parseCsvDate(parsed.data.date, parsed.data.timeutc),
      categoryId: category.id,
      accountId: account?.id || null,
      description: parsed.data.description,
      paymentMethod: parsed.data.paymentmethod || "OTHER",
      tags: parsed.data.tags ? parsed.data.tags.split(/[;|]/).map((tag) => tag.trim()).filter(Boolean) : [],
    }
    return { row: index + 2, status: "READY" as const, errors: [], raw, transaction, sourceId: parsed.data.id, fingerprint: importFingerprint(userId, transaction) }
  })

  const readyRows = prepared.flatMap((row) => row.status === "READY" ? [row] : [])
  const sourceIds = readyRows.flatMap((row) => row.sourceId ? [row.sourceId] : [])
  const fingerprints = readyRows.flatMap((row) => [
    row.fingerprint,
    ...(row.sourceId ? [importFingerprint(userId, row.transaction, row.sourceId)] : []),
  ])
  const existing = await db.transaction.findMany({
    where: { userId, OR: [{ importFingerprint: { in: fingerprints } }, { id: { in: sourceIds } }] },
    select: { id: true, importFingerprint: true },
  })
  const existingIds = new Set(existing.map((row) => row.id))
  const existingFingerprints = new Set(existing.flatMap((row) => row.importFingerprint ? [row.importFingerprint] : []))
  const seenIds = new Set<string>()
  const seenFingerprints = new Set<string>()
  const preview = prepared.map((row) => {
    if (row.status !== "READY") return row
    const { sourceId } = row
    if ((sourceId && (existingIds.has(sourceId) || seenIds.has(sourceId))) || existingFingerprints.has(row.fingerprint)) {
      return { ...row, status: "DUPLICATE" as const }
    }
    // Two exported transactions can match in every field, so their IDs tell them apart.
    const fingerprint = sourceId && seenFingerprints.has(row.fingerprint)
      ? importFingerprint(userId, row.transaction, sourceId)
      : row.fingerprint
    if (existingFingerprints.has(fingerprint) || seenFingerprints.has(fingerprint)) {
      return { ...row, status: "DUPLICATE" as const }
    }
    if (sourceId) seenIds.add(sourceId)
    seenFingerprints.add(fingerprint)
    return { ...row, fingerprint }
  })
  const counts = {
    total: preview.length,
    ready: preview.filter((row) => row.status === "READY").length,
    invalid: preview.filter((row) => row.status === "INVALID").length,
    duplicates: preview.filter((row) => row.status === "DUPLICATE").length,
  }

  if (!body.data.confirm) return NextResponse.json({ preview, counts })
  if (counts.invalid > 0) return NextResponse.json({ message: "Resolve invalid rows before importing", preview, counts }, { status: 400 })

  const ready = preview.flatMap((row) => row.status === "READY" ? [{ ...row.transaction, importFingerprint: row.fingerprint }] : [])
  const result = await db.transaction.createMany({ data: ready, skipDuplicates: true })
  return NextResponse.json({ message: `Imported ${result.count} transactions`, imported: result.count, skipped: counts.total - result.count })
}
