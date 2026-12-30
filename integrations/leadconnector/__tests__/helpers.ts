import { AuthType } from "@chatbotx.io/sdk"
import { vi } from "vitest"
import { LEADCONNECTOR_SCOPES } from "../src/constants"
import type { LeadConnectorAuthValue } from "../src/schemas"

export const CREDENTIAL = {
  clientId: "app123-key456",
  clientSecret: "super-client-secret",
}
export const CALLBACK_URL = "https://example.test/integrations/crm/callback"
export const STARTED_AT = new Date("2026-12-27T10:00:00.000Z")
export const ALL_SCOPES = LEADCONNECTOR_SCOPES.join(" ")

export const installedAt = (offsetMs: number) =>
  new Date(STARTED_AT.getTime() + offsetMs).toISOString()

export const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  })

export const tokenBody = (
  prefix: string,
  extra: Record<string, unknown> = {},
) => ({
  access_token: `${prefix}-access`,
  refresh_token: `${prefix}-refresh`,
  expires_in: 86_400,
  scope: ALL_SCOPES,
  ...extra,
})

export const companyToken = (extra: Record<string, unknown> = {}) =>
  tokenBody("agency", { userType: "Company", companyId: "comp1", ...extra })

export const locationToken = (extra: Record<string, unknown> = {}) =>
  tokenBody("sub", {
    userType: "Location",
    companyId: "comp1",
    locationId: "loc1",
    ...extra,
  })

export const installedPage = (
  items: { _id: string; installedAt: string }[],
  nextPageToken?: string,
) =>
  json({
    items,
    pagination: { hasNextPage: Boolean(nextPageToken), nextPageToken },
  })

export type RecordedCall = {
  method: string
  url: URL
  headers: Headers
  body: string
}

/** Stubs `fetch`; each route is `"METHOD /path"` and answers its responses in order (the last one repeats). */
export const mockHttp = (
  routes: Record<string, (() => Response | Promise<Response>)[]>,
) => {
  const calls: RecordedCall[] = []
  const used: Record<string, number> = {}
  vi.stubGlobal("fetch", async (input: Request) => {
    const url = new URL(input.url)
    const key = `${input.method} ${url.pathname}`
    calls.push({
      method: input.method,
      url,
      headers: input.headers,
      body: await input.clone().text(),
    })
    const responses = routes[key]
    if (!responses) {
      throw new Error(`Unexpected request: ${key}`)
    }
    const index = Math.min(used[key] ?? 0, responses.length - 1)
    used[key] = index + 1
    return await responses[index]?.()
  })
  return {
    calls,
    paths: () => calls.map((call) => `${call.method} ${call.url.pathname}`),
    find: (key: string) =>
      calls.filter((call) => `${call.method} ${call.url.pathname}` === key),
  }
}

export const makeAuth = (
  overrides: Partial<LeadConnectorAuthValue["tokens"]> = {},
): LeadConnectorAuthValue => ({
  authType: AuthType.oauth2,
  ...CREDENTIAL,
  redirectUrl: CALLBACK_URL,
  tokens: {
    accessToken: "old-access",
    refreshToken: "old-refresh-token",
    expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    ...overrides,
  },
  metadata: { scope: ALL_SCOPES, locationId: "loc1", companyId: "comp1" },
})
