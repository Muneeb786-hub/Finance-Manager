import { NextResponse } from "next/server"
import { getServerSession } from "next-auth"
import { authOptions } from "@/lib/auth"
import { db } from "@/lib/db"
import { OnboardingSetupSchema } from "@/lib/validations"
import { seedUserDemoData } from "@/lib/demo-data"

export async function POST(request: Request) {
  const session = await getServerSession(authOptions)
  if (!session?.user || !(session.user as any).id) {
    return NextResponse.json({ message: "Unauthorized" }, { status: 401 })
  }

  const userId = (session.user as any).id

  try {
    const body = await request.json()
    const validated = OnboardingSetupSchema.safeParse(body)
    if (!validated.success) {
      return NextResponse.json({ errors: validated.error.flatten().fieldErrors }, { status: 400 })
    }

    const {
      name,
      preferredCurrency,
      timezone,
      initialBalance,
      budgetCategoryId,
      budgetAmount,
      goalTitle,
      goalTargetAmount,
      seedDemoData,
    } = validated.data

    // Everything below succeeds or fails together, so a failed setup can be retried cleanly.
    const completed = await db.$transaction(async (tx) => {
      if (budgetCategoryId) {
        const category = await tx.category.findFirst({ where: { id: budgetCategoryId, userId, type: "EXPENSE" } })
        if (!category) return false
      }

      await tx.user.update({
        where: { id: userId },
        data: { name, preferredCurrency, timezone, onboardingComplete: true },
      })

      if (seedDemoData) {
        await seedUserDemoData(userId, tx)
        return true
      }

      // Update or establish primary account balance
      if (initialBalance > 0) {
        const existingAccount = await tx.account.findFirst({ where: { userId } })
        if (existingAccount) {
          await tx.account.update({
            where: { id: existingAccount.id },
            data: { openingBalance: initialBalance },
          })
        } else {
          await tx.account.create({
            data: {
              userId,
              name: "Main Account",
              type: "BANK_ACCOUNT",
              openingBalance: initialBalance,
            },
          })
        }
      }

      // Optional initial budget
      if (budgetCategoryId && budgetAmount) {
        const now = new Date()
        const period = { month: now.getMonth() + 1, year: now.getFullYear() }
        await tx.budget.upsert({
          where: { userId_categoryId_month_year: { userId, categoryId: budgetCategoryId, ...period } },
          update: { amount: budgetAmount },
          create: { userId, categoryId: budgetCategoryId, amount: budgetAmount, ...period, alertThreshold: 80 },
        })
      }

      // Optional initial savings goal
      if (goalTitle && goalTargetAmount) {
        await tx.savingsGoal.create({
          data: {
            userId,
            title: goalTitle,
            targetAmount: goalTargetAmount,
            currentAmount: 0,
            color: "#10b981",
          },
        })
      }

      // Initial welcome notification
      await tx.notification.create({
        data: {
          userId,
          type: "SYSTEM_INFO",
          title: "Setup Complete!",
          message: "Your financial profile and starting ledger have been initialized.",
        },
      })
      return true
    }, { timeout: 30_000 })

    if (!completed) {
      return NextResponse.json({ message: "Selected budget category does not exist" }, { status: 400 })
    }

    return NextResponse.json({
      message: seedDemoData ? "Onboarding complete with sandbox demo data!" : "Onboarding successfully completed!",
    })
  } catch (error) {
    console.error("Onboarding complete error:", error)
    return NextResponse.json({ message: "Failed to complete onboarding" }, { status: 500 })
  }
}
