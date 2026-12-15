"use client"

import { createContext, type ReactNode, useContext } from "react"

// Defaults to false, so a tree without the provider shows no billing UI.
const BillingEnabledContext = createContext(false)

/**
 * Carries the server-resolved `isBillingEnabled()` to client components. It
 * depends on the license, so it cannot be read from env in the browser.
 */
export function BillingEnabledProvider({
  children,
  enabled,
}: {
  children: ReactNode
  enabled: boolean
}) {
  return (
    <BillingEnabledContext.Provider value={enabled}>
      {children}
    </BillingEnabledContext.Provider>
  )
}

export const useBillingEnabled = (): boolean =>
  useContext(BillingEnabledContext)
