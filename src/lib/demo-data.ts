import { db } from "@/lib/db"
import { getZonedDate, getZonedParts, pickedDayToUtc } from "@/lib/dates"
import { addMoney } from "@/lib/decimal"
import { Prisma } from "@prisma/client"

export async function seedUserDemoData(userId: string, client: Prisma.TransactionClient | typeof db = db) {
  // Ensure default categories exist or retrieve them
  const categories = await client.category.findMany({
    where: { userId },
  })

  let incomeCat = categories.find((c) => c.type === "INCOME" && c.name.toLowerCase().includes("salary"))
  if (!incomeCat) incomeCat = categories.find((c) => c.type === "INCOME")
  
  let rentCat = categories.find((c) => c.name.toLowerCase().includes("rent"))
  let foodCat = categories.find((c) => c.name.toLowerCase().includes("food") || c.name.toLowerCase().includes("grocer"))
  let transportCat = categories.find((c) => c.name.toLowerCase().includes("transport"))
  let billsCat = categories.find((c) => c.name.toLowerCase().includes("bill") || c.name.toLowerCase().includes("utilit"))
  let entertainmentCat = categories.find((c) => c.name.toLowerCase().includes("entertain"))
  let subscriptionsCat = categories.find((c) => c.name.toLowerCase().includes("subscription"))
  if (!subscriptionsCat) {
    subscriptionsCat = await client.category.create({
      data: {
        userId,
        name: "Subscriptions",
        type: "EXPENSE",
        icon: "repeat",
        color: "#6366f1",
        isDefault: true,
      },
    })
  }

  // Create accounts if none exist, or fetch primary account
  let accounts = await client.account.findMany({ where: { userId } })
  if (accounts.length === 0) {
    const mainBank = await client.account.create({
      data: {
        userId,
        name: "Main Checking Account",
        type: "BANK_ACCOUNT",
        openingBalance: 3200,
      },
    })
    const cash = await client.account.create({
      data: {
        userId,
        name: "Cash Wallet",
        type: "CASH",
        openingBalance: 250,
      },
    })
    accounts = [mainBank, cash]
  }

  const primaryAccountId = accounts[0].id
  // Build the calendar from the user's timezone. The server's own timezone must not move a date.
  const { timezone } = await client.user.findUniqueOrThrow({ where: { id: userId }, select: { timezone: true } })
  const now = new Date()
  const today = getZonedDate(now, timezone)
  const { year: curYear, month } = getZonedParts(now, timezone)
  const curMonth = month - 1 // 0-indexed
  // Like picked dates, goals and schedules are stored at midnight UTC.
  const calendarDay = (year: number, monthIndex: number, day: number) => new Date(Date.UTC(year, monthIndex, day))

  // Generate transactions over past 3 months
  const demoTransactions = [
    // Current month
    {
      description: "Monthly Tech Salary",
      amount: 4200,
      type: "INCOME" as const,
      categoryId: incomeCat?.id,
      date: calendarDay(curYear, curMonth, 1),
      paymentMethod: "DIRECT_DEPOSIT",
      tags: ["salary", "primary"],
    },
    {
      description: "Apartment Rent Payment",
      amount: 1350,
      type: "EXPENSE" as const,
      categoryId: rentCat?.id,
      date: calendarDay(curYear, curMonth, 2),
      paymentMethod: "BANK_TRANSFER",
      tags: ["housing", "fixed"],
    },
    {
      description: "Weekly Grocery Restock",
      amount: 142.5,
      type: "EXPENSE" as const,
      categoryId: foodCat?.id,
      date: calendarDay(curYear, curMonth, 5),
      paymentMethod: "DEBIT_CARD",
      tags: ["food", "essentials"],
    },
    {
      description: "High-Speed Internet Fiber",
      amount: 69.99,
      type: "EXPENSE" as const,
      categoryId: billsCat?.id,
      date: calendarDay(curYear, curMonth, 7),
      paymentMethod: "CREDIT_CARD",
      tags: ["utilities"],
    },
    {
      description: "Metro Commuter Transit Card",
      amount: 85,
      type: "EXPENSE" as const,
      categoryId: transportCat?.id,
      date: calendarDay(curYear, curMonth, 3),
      paymentMethod: "DIGITAL_WALLET",
      tags: ["transit"],
    },
    {
      description: "Dinner with Friends",
      amount: 68.25,
      type: "EXPENSE" as const,
      categoryId: entertainmentCat?.id,
      date: calendarDay(curYear, curMonth, 4),
      paymentMethod: "CREDIT_CARD",
      tags: ["social", "dining"],
    },

    // Previous month
    {
      description: "Monthly Tech Salary",
      amount: 4200,
      type: "INCOME" as const,
      categoryId: incomeCat?.id,
      date: calendarDay(curYear, curMonth - 1, 1),
      paymentMethod: "DIRECT_DEPOSIT",
      tags: ["salary"],
    },
    {
      description: "Apartment Rent Payment",
      amount: 1350,
      type: "EXPENSE" as const,
      categoryId: rentCat?.id,
      date: calendarDay(curYear, curMonth - 1, 2),
      paymentMethod: "BANK_TRANSFER",
      tags: ["housing"],
    },
    {
      description: "Supermarket Groceries",
      amount: 380.4,
      type: "EXPENSE" as const,
      categoryId: foodCat?.id,
      date: calendarDay(curYear, curMonth - 1, 15),
      paymentMethod: "DEBIT_CARD",
      tags: ["food"],
    },
    {
      description: "Electric & Power Utility",
      amount: 110.2,
      type: "EXPENSE" as const,
      categoryId: billsCat?.id,
      date: calendarDay(curYear, curMonth - 1, 18),
      paymentMethod: "BANK_TRANSFER",
      tags: ["utilities"],
    },

    // 2 months ago
    {
      description: "Monthly Tech Salary",
      amount: 4200,
      type: "INCOME" as const,
      categoryId: incomeCat?.id,
      date: calendarDay(curYear, curMonth - 2, 1),
      paymentMethod: "DIRECT_DEPOSIT",
      tags: ["salary"],
    },
    {
      description: "Apartment Rent Payment",
      amount: 1350,
      type: "EXPENSE" as const,
      categoryId: rentCat?.id,
      date: calendarDay(curYear, curMonth - 2, 2),
      paymentMethod: "BANK_TRANSFER",
      tags: ["housing"],
    },
    {
      description: "Groceries & Supplies",
      amount: 340,
      type: "EXPENSE" as const,
      categoryId: foodCat?.id,
      date: calendarDay(curYear, curMonth - 2, 14),
      paymentMethod: "DEBIT_CARD",
      tags: ["food"],
    },
  ]

  for (const tx of demoTransactions) {
    if (tx.categoryId) {
      await client.transaction.create({
        data: {
          userId,
          accountId: primaryAccountId,
          categoryId: tx.categoryId,
          type: tx.type,
          amount: tx.amount,
          date: pickedDayToUtc(tx.date.toISOString().slice(0, 10), timezone),
          description: tx.description,
          paymentMethod: tx.paymentMethod,
          tags: tx.tags,
        },
      })
    }
  }

  // Create active monthly budgets for current month
  if (foodCat) {
    await client.budget.upsert({
      where: {
        userId_categoryId_month_year: {
          userId,
          categoryId: foodCat.id,
          month: curMonth + 1,
          year: curYear,
        },
      },
      update: {},
      create: {
        userId,
        categoryId: foodCat.id,
        amount: 450,
        month: curMonth + 1,
        year: curYear,
        alertThreshold: 80,
      },
    })
  }

  if (transportCat) {
    await client.budget.upsert({
      where: {
        userId_categoryId_month_year: {
          userId,
          categoryId: transportCat.id,
          month: curMonth + 1,
          year: curYear,
        },
      },
      update: {},
      create: {
        userId,
        categoryId: transportCat.id,
        amount: 150,
        month: curMonth + 1,
        year: curYear,
        alertThreshold: 85,
      },
    })
  }

  // Create savings goals with initial deposits
  const existingGoals = await client.savingsGoal.findMany({ where: { userId } })
  if (existingGoals.length === 0) {
    const emergencyGoal = await client.savingsGoal.create({
      data: {
        userId,
        title: "Emergency Rainy Day Reserve",
        targetAmount: 6000,
        currentAmount: 2400,
        targetDate: calendarDay(curYear + 1, 5, 1),
        color: "#10b981",
        icon: "shield",
        notes: "3 to 6 months of living expenses buffer",
      },
    })

    await client.goalContribution.create({
      data: {
        userId,
        goalId: emergencyGoal.id,
        amount: 2400,
        type: "CONTRIBUTION",
        note: "Initial emergency fund allocation",
      },
    })

    const vacationGoal = await client.savingsGoal.create({
      data: {
        userId,
        title: "Japan Summer Trip",
        targetAmount: 3500,
        currentAmount: 1100,
        targetDate: calendarDay(curYear + 1, 7, 15),
        color: "#3b82f6",
        icon: "plane",
        notes: "Flights, hotel, and sightseeing budget",
      },
    })

    await client.goalContribution.create({
      data: {
        userId,
        goalId: vacationGoal.id,
        amount: 1100,
        type: "CONTRIBUTION",
        note: "Early flight ticket savings",
      },
    })
  }

  // Create recurring commitments
  const existingRecurring = await client.recurringTransaction.findMany({ where: { userId } })
  if (existingRecurring.length === 0) {
    if (rentCat) {
      await client.recurringTransaction.create({
        data: {
          userId,
          categoryId: rentCat.id,
          accountId: primaryAccountId,
          type: "EXPENSE",
          amount: 1350,
          description: "Apartment Rent",
          frequency: "MONTHLY",
          startDate: calendarDay(curYear, curMonth, 1),
          nextRunDate: calendarDay(curYear, curMonth + 1, 1),
        },
      })
    }

    if (incomeCat) {
      await client.recurringTransaction.create({
        data: {
          userId,
          categoryId: incomeCat.id,
          accountId: primaryAccountId,
          type: "INCOME",
          amount: 4200,
          description: "Monthly Tech Salary",
          frequency: "MONTHLY",
          startDate: calendarDay(curYear, curMonth, 1),
          nextRunDate: calendarDay(curYear, curMonth + 1, 1),
        },
      })
    }

    // Seed realistic demo subscriptions
    const subList = [
      {
        description: "Netflix Standard",
        amount: 15.49,
        subcategory: "Streaming",
        dayOffset: 4,
      },
      {
        description: "Spotify Premium",
        amount: 11.99,
        subcategory: "Entertainment",
        dayOffset: 12,
      },
      {
        description: "YouTube Premium",
        amount: 13.99,
        subcategory: "Entertainment",
        dayOffset: 18,
      },
      {
        description: "Google One Storage",
        amount: 2.99,
        subcategory: "Cloud",
        dayOffset: 24,
      },
    ]

    for (const sub of subList) {
      const thisMonth = calendarDay(curYear, curMonth, sub.dayOffset)
      const isPastOrToday = thisMonth.toISOString().slice(0, 10) <= today
      const nextDate = isPastOrToday ? calendarDay(curYear, curMonth + 1, sub.dayOffset) : thisMonth

      await client.recurringTransaction.create({
        data: {
          userId,
          categoryId: subscriptionsCat.id,
          accountId: primaryAccountId,
          type: "EXPENSE",
          amount: sub.amount,
          description: sub.description,
          frequency: "MONTHLY",
          startDate: calendarDay(curYear, curMonth - 2, sub.dayOffset),
          nextRunDate: nextDate,
          isSubscription: true,
          paymentMethod: "CREDIT_CARD",
        },
      })
    }
  }

  // Seed helpful notifications
  await client.notification.create({
    data: {
      userId,
      type: "SYSTEM_INFO",
      title: "Welcome to your Financial Sandbox!",
      message: "Sample transactions, budgets, and savings goals have been loaded so you can explore all visual analytics.",
    },
  })

  // Mark onboarding complete
  await client.user.update({
    where: { id: userId },
    data: { onboardingComplete: true },
  })

  return { success: true }
}
