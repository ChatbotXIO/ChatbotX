"use client"

import type { InstagramLoginType } from "@chatbotx.io/integration-instagram/apis/login-type"
import { createContext, type ReactNode, useContext } from "react"

/** What a page without the Instagram credential at hand offers: Instagram Login only, as before Unified Login. */
const DEFAULT_LOGIN_TYPES: readonly InstagramLoginType[] = ["direct"]

/**
 * The Instagram logins the workspace's credential offers
 * (`availableInstagramLoginTypes`), for pages that open the Add Instagram
 * dialog several components below the server read of that credential.
 */
const InstagramLoginTypesContext =
  createContext<readonly InstagramLoginType[]>(DEFAULT_LOGIN_TYPES)

export function InstagramLoginTypesProvider({
  children,
  loginTypes,
}: {
  children: ReactNode
  loginTypes: readonly InstagramLoginType[]
}) {
  return (
    <InstagramLoginTypesContext.Provider value={loginTypes}>
      {children}
    </InstagramLoginTypesContext.Provider>
  )
}

export const useInstagramLoginTypes = (): readonly InstagramLoginType[] =>
  useContext(InstagramLoginTypesContext)
