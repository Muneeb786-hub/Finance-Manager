"use client"

import * as React from "react"
import { useSession } from "next-auth/react"
import { fetchJson } from "@/lib/api-client"
import { formatDate as formatDateIn } from "@/lib/utils"

interface TimezoneContextType {
  /** Timezone saved in the profile, or null until it has loaded. */
  timezone: string | null
  /** Use a timezone that has already been saved to the profile. */
  applyTimezone: (timezone: string) => void
  /** Format a stored date as the day it belongs to in the saved timezone. */
  formatDate: (date: Date | string) => string
}

const TimezoneContext = React.createContext<TimezoneContextType>({
  timezone: null,
  applyTimezone: () => {},
  formatDate: (date) => formatDateIn(date),
})

export function TimezoneProvider({ children }: { children: React.ReactNode }) {
  const [timezone, setTimezone] = React.useState<string | null>(null)
  const { data: session } = useSession()
  const userId = (session?.user as { id?: string } | undefined)?.id

  React.useEffect(() => {
    setTimezone(null)
    if (!userId) return
    let ignore = false
    fetchJson<{ timezone?: string }>("/api/auth/profile")
      .catch(() => null)
      .then((profile) => {
        // Keep a timezone that was saved while this was loading.
        if (!ignore) setTimezone((current) => current || profile?.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone)
      })
    return () => {
      ignore = true
    }
  }, [userId])

  const value = React.useMemo(
    () => ({
      timezone,
      applyTimezone: setTimezone,
      formatDate: (date: Date | string) => formatDateIn(date, timezone || undefined),
    }),
    [timezone]
  )
  return <TimezoneContext.Provider value={value}>{children}</TimezoneContext.Provider>
}

export function useTimezone() {
  return React.useContext(TimezoneContext)
}
