import { NextResponse } from "next/server"
import { getServerSession } from "next-auth"
import { authOptions } from "@/lib/auth"
import { db } from "@/lib/db"
import { dateRangeConditions, getZonedDate, submittedDateToUtc } from "@/lib/dates"
import { advanceNextRunDate } from "@/lib/recurring"
import { TransactionSchema } from "@/lib/validations"
import { Prisma } from "@prisma/client"
import { z } from "zod"

const TransactionQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(10),
  search: z.string().max(200).optional(),
  type: z.enum(["INCOME", "EXPENSE"]).optional(),
  categoryId: z.string().min(1).optional(),
  accountId: z.string().min(1).optional(),
  paymentMethod: z.string().max(50).optional(),
  tag: z.string().max(100).optional(),
  startDate: z.string().refine((value) => !Number.isNaN(Date.parse(value)), "Invalid date").optional(),
  endDate: z.string().refine((value) => !Number.isNaN(Date.parse(value)), "Invalid date").optional(),
  minAmount: z.coerce.number().finite().min(0).optional(),
  maxAmount: z.coerce.number().finite().min(0).optional(),
  sortBy: z.enum(["date", "amount", "type", "category"]).default("date"),
  sortOrder: z.enum(["asc", "desc"]).default("desc"),
})

export async function GET(req: Request) {
  const session = await getServerSession(authOptions)
  if (!session?.user || !(session.user as any).id) {
    return NextResponse.json({ message: "Unauthorized" }, { status: 401 })
  }

  const userId = (session.user as any).id
  const { searchParams } = new URL(req.url)

  const parsedQuery = TransactionQuerySchema.safeParse(Object.fromEntries(searchParams.entries()))
  if (!parsedQuery.success) {
    return NextResponse.json({ message: "Invalid transaction query", errors: parsedQuery.error.flatten().fieldErrors }, { status: 400 })
  }
  const { page, limit, search, type, categoryId, accountId, paymentMethod, tag, startDate, endDate, minAmount, maxAmount, sortBy, sortOrder } = parsedQuery.data
  const skip = (page - 1) * limit

  const profile = startDate || endDate ? await db.user.findUnique({ where: { id: userId }, select: { timezone: true } }) : null

  const where: Prisma.TransactionWhereInput = {
    userId,
    ...(type ? { type } : {}),
    ...(categoryId ? { categoryId } : {}),
    ...(accountId ? { accountId } : {}),
    ...(paymentMethod ? { paymentMethod } : {}),
    ...(tag ? { tags: { has: tag } } : {}),
    AND: dateRangeConditions(startDate, endDate, profile?.timezone || "UTC"),
    ...(minAmount || maxAmount
      ? {
          amount: {
            ...(minAmount !== undefined ? { gte: minAmount } : {}),
            ...(maxAmount !== undefined ? { lte: maxAmount } : {}),
          },
        }
      : {}),
    ...(search
      ? {
          OR: [
            { description: { contains: search, mode: "insensitive" } },
            { category: { name: { contains: search, mode: "insensitive" } } },
            { paymentMethod: { contains: search, mode: "insensitive" } },
          ],
        }
      : {}),
  }

  // Determine sorting orderBy
  let orderBy: Prisma.TransactionOrderByWithRelationInput[] = [{ date: sortOrder }, { createdAt: "desc" }]
  if (sortBy === "amount") {
    orderBy = [{ amount: sortOrder }, { createdAt: "desc" }]
  } else if (sortBy === "type") {
    orderBy = [{ type: sortOrder }, { createdAt: "desc" }]
  } else if (sortBy === "category") {
    orderBy = [{ category: { name: sortOrder } }, { createdAt: "desc" }]
  }

  try {
    const [total, transactions] = await Promise.all([
      db.transaction.count({ where }),
      db.transaction.findMany({
        where,
        include: {
          category: { select: { id: true, name: true, icon: true, color: true, type: true } },
          account: { select: { id: true, name: true, type: true } },
        },
        orderBy,
        skip,
        take: limit,
      }),
    ])

    return NextResponse.json({
      transactions,
      pagination: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
      },
    })
  } catch (error) {
    console.error("Transactions GET error:", error)
    return NextResponse.json({ message: "Failed to fetch transactions" }, { status: 500 })
  }
}

export async function POST(req: Request) {
  const session = await getServerSession(authOptions)
  if (!session?.user || !(session.user as any).id) {
    return NextResponse.json({ message: "Unauthorized" }, { status: 401 })
  }

  const userId = (session.user as any).id

  try {
    const body = await req.json()
    const validated = TransactionSchema.safeParse(body)

    if (!validated.success) {
      return NextResponse.json(
        { message: "Invalid transaction data", errors: validated.error.flatten().fieldErrors },
        { status: 400 }
      )
    }

    const {
      type,
      amount,
      categoryId,
      accountId,
      date,
      description,
      paymentMethod,
      tags,
      isRecurring = false,
    } = validated.data

    // Verify category belongs to user and matches type
    const category = await db.category.findFirst({
      where: { id: categoryId, userId },
    })

    if (!category) {
      return NextResponse.json({ message: "Selected category does not exist" }, { status: 400 })
    }

    if (category.type !== type) {
      return NextResponse.json(
        { message: `Category '${category.name}' does not match transaction type ${type}` },
        { status: 400 }
      )
    }

    // Optional account ownership verification
    if (accountId) {
      const account = await db.account.findFirst({
        where: { id: accountId, userId },
      })
      if (!account) {
        return NextResponse.json({ message: "Selected account does not exist" }, { status: 400 })
      }
    }

    const now = new Date()
    const profile = await db.user.findUnique({ where: { id: userId }, select: { timezone: true } })
    const timezone = profile?.timezone || "UTC"
    let txDate = submittedDateToUtc(date, timezone, now)
    if (getZonedDate(txDate, timezone) === getZonedDate(now, timezone)) {
      txDate = now
    }
    let recurringId: string | null = null

    if (isRecurring) {
      // Schedules keep picked days at midnight UTC so that they do not shift with daylight saving time.
      const startDate = txDate === now ? now : new Date(date)
      const nextRun = advanceNextRunDate(startDate, "MONTHLY", timezone)

      const recurring = await db.recurringTransaction.create({
        data: {
          userId,
          type,
          amount,
          categoryId,
          accountId: accountId || null,
          description,
          paymentMethod: paymentMethod || "OTHER",
          frequency: "MONTHLY",
          startDate,
          nextRunDate: nextRun,
          isActive: true,
          isSubscription: true,
        },
      })
      recurringId = recurring.id
    }

    const transaction = await db.transaction.create({
      data: {
        userId,
        type,
        amount,
        categoryId,
        accountId: accountId || null,
        date: txDate,
        description,
        paymentMethod: paymentMethod || "OTHER",
        tags: tags || [],
        isRecurring: Boolean(isRecurring),
        recurringTransactionId: recurringId,
      },
      include: {
        category: true,
        account: true,
      },
    })

    return NextResponse.json(transaction, { status: 201 })
  } catch (error) {
    console.error("Transactions POST error:", error)
    return NextResponse.json({ message: "Failed to create transaction" }, { status: 500 })
  }
}
