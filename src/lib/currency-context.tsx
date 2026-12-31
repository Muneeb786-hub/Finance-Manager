"use client"

import * as React from "react"
import { useSession } from "next-auth/react"
import { toast } from "sonner"
import { fetchJson } from "@/lib/api-client"
import { setActiveCurrency } from "@/lib/utils"

export interface CurrencyOption {
  code: string
  symbol: string
  name: string
  flag: string
}

export const SUPPORTED_CURRENCIES: CurrencyOption[] = [
  { code: "PKR", symbol: "₨", name: "Pakistani Rupee", flag: "🇵🇰" },
  { code: "USD", symbol: "$", name: "US Dollar", flag: "🇺🇸" },
  { code: "EUR", symbol: "€", name: "Euro", flag: "🇪🇺" },
  { code: "GBP", symbol: "£", name: "British Pound", flag: "🇬🇧" },
  { code: "AED", symbol: "AED", name: "UAE Dirham", flag: "🇦🇪" },
  { code: "SAR", symbol: "SAR", name: "Saudi Riyal", flag: "🇸🇦" },
  { code: "INR", symbol: "₹", name: "Indian Rupee", flag: "🇮🇳" },
  { code: "CAD", symbol: "CA$", name: "Canadian Dollar", flag: "🇨🇦" },
  { code: "AUD", symbol: "AU$", name: "Australian Dollar", flag: "🇦🇺" },
  { code: "JPY", symbol: "¥", name: "Japanese Yen", flag: "🇯🇵" },
]

interface CurrencyContextType {
  currency: string
  /** Switch currency and save the choice to the profile. */
  setCurrency: (code: string) => void
  /** Show a currency that has already been saved to the profile. */
  applyCurrency: (code: string) => void
  format: (amount: number | string) => string
}

const CurrencyContext = React.createContext<CurrencyContextType>({
  currency: "USD",
  setCurrency: () => {},
  applyCurrency: () => {},
  format: (amount) => `$${amount}`,
})

export function CurrencyProvider({ children }: { children: React.ReactNode }) {
  const [currency, setCurrencyState] = React.useState<string>("USD")

  const { data: session } = useSession()
  const userId = (session?.user as { id?: string } | undefined)?.id
  const changeCount = React.useRef(0)
  const saveQueue = React.useRef<Promise<unknown>>(Promise.resolve())

  const show = React.useCallback((code: string) => {
    setCurrencyState(code)
    setActiveCurrency(code)
    localStorage.setItem("preferredCurrency", code)
    window.dispatchEvent(new CustomEvent("currency-change", { detail: code }))
  }, [])

  const applyCurrency = React.useCallback((code: string) => {
    changeCount.current += 1
    show(code)
  }, [show])

  const loadSavedCurrency = React.useCallback(async () => {
    const startedAt = changeCount.current
    const profile = await fetchJson<{ preferredCurrency?: string }>("/api/auth/profile")
    // Ignore the response if the user picked another currency while it was loading.
    if (profile.preferredCurrency && startedAt === changeCount.current) show(profile.preferredCurrency)
  }, [show])

  // Show the last known currency straight away, then use the one saved in the profile.
  React.useEffect(() => {
    const stored = localStorage.getItem("preferredCurrency")
    if (stored) {
      setCurrencyState(stored)
      setActiveCurrency(stored)
    }
  }, [])

  React.useEffect(() => {
    if (userId) loadSavedCurrency().catch(() => {})
  }, [userId, loadSavedCurrency])

  const setCurrency = React.useCallback((newCode: string) => {
    applyCurrency(newCode)
    const change = changeCount.current
    // Save one choice at a time so that quick switches reach the server in order.
    saveQueue.current = saveQueue.current.then(async () => {
      try {
        await fetchJson("/api/auth/profile", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ preferredCurrency: newCode }),
        })
      } catch {
        if (change !== changeCount.current) return
        toast.error("Could not save your currency. Please try again.")
        await loadSavedCurrency().catch(() => {})
      }
    })
  }, [applyCurrency, loadSavedCurrency])

  const format = React.useCallback(
    (amount: number | string) => {
      const num = typeof amount === "string" ? parseFloat(amount) : amount
      if (isNaN(num)) return "0"

      const currObj = SUPPORTED_CURRENCIES.find((c) => c.code === currency)
      const symbol = currObj ? currObj.symbol : `${currency} `

      const hasDecimals = num % 1 !== 0
      const formatted = num.toLocaleString("en-US", {
        minimumFractionDigits: hasDecimals ? 2 : 0,
        maximumFractionDigits: 2,
      })

      return `${symbol}${formatted}`
    },
    [currency]
  )

  return (
    <CurrencyContext.Provider value={{ currency, setCurrency, applyCurrency, format }}>
      {children}
    </CurrencyContext.Provider>
  )
}

export function useCurrency() {
  return React.useContext(CurrencyContext)
}
