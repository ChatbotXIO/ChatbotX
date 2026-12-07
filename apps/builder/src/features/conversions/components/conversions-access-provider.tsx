"use client"

import { createContext, type ReactNode, useContext } from "react"
import type { ConversionsAccess } from "../lib/access"

const ConversionsAccessContext = createContext<ConversionsAccess | null>(null)

export function ConversionsAccessProvider({
  access,
  children,
}: {
  access: ConversionsAccess
  children: ReactNode
}) {
  return (
    <ConversionsAccessContext.Provider value={access}>
      {children}
    </ConversionsAccessContext.Provider>
  )
}

export function useConversionsAccess(): ConversionsAccess {
  const access = useContext(ConversionsAccessContext)
  if (!access) {
    throw new Error("useConversionsAccess needs a ConversionsAccessProvider")
  }
  return access
}
