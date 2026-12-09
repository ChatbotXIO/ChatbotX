"use client"

import { createContext, type ReactNode, useContext } from "react"

/**
 * Whether the Instagram credential the workspace connects with holds a Meta
 * Unified Login configuration. For pages that open the Instagram connect
 * dialog several components below the server read of that credential.
 */
const InstagramUnifiedLoginContext = createContext(false)

export function InstagramUnifiedLoginProvider({
  children,
  unifiedLogin,
}: {
  children: ReactNode
  unifiedLogin: boolean
}) {
  return (
    <InstagramUnifiedLoginContext.Provider value={unifiedLogin}>
      {children}
    </InstagramUnifiedLoginContext.Provider>
  )
}

export const useInstagramUnifiedLogin = (): boolean =>
  useContext(InstagramUnifiedLoginContext)
