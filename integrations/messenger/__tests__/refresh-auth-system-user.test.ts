import type { AuthValue, Context } from "@chatbotx.io/sdk"
import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  exchangeLongLivedToken: vi.fn(),
}))

vi.mock("../src/apis/page", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/apis/page")>()),
  exchangeLongLivedToken: mocks.exchangeLongLivedToken,
}))

vi.mock("../src/lib/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() },
}))

const { integration } = await import("../src/integration")

const baseAuth = {
  authType: "oauth2" as const,
  clientId: "app-1",
  clientSecret: "secret",
  redirectUrl: "https://app.example.test/callback",
  tokens: { accessToken: "page-token" },
}

const systemUserAuth = {
  ...baseAuth,
  metadata: {
    pageId: "p-1",
    pageName: "Page",
    version: "v23.0",
    loginType: "systemUser" as const,
    systemUserId: "su-1",
  },
}

describe("Messenger refreshAuth", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.exchangeLongLivedToken.mockResolvedValue("fresh-token")
  })

  test("a System User page is returned unchanged, without a Meta call or an expiry", async () => {
    const refreshed = await integration.refreshAuth?.({ auth: systemUserAuth })

    expect(refreshed).toBe(systemUserAuth)
    expect(refreshed?.tokens.expiresAt).toBeUndefined()
    expect(mocks.exchangeLongLivedToken).not.toHaveBeenCalled()
  })

  test("a forced refresh of a System User page never marks the connection offline", async () => {
    const markOffline = vi.fn()
    const save = vi.fn()
    const ctx = {
      auth: systemUserAuth,
      authStore: {
        load: vi.fn().mockResolvedValue(systemUserAuth),
        save,
        markOffline,
      },
    } as unknown as Context<AuthValue>

    await integration.ensureFreshAuth(ctx, { force: true })

    expect(markOffline).not.toHaveBeenCalled()
    expect(mocks.exchangeLongLivedToken).not.toHaveBeenCalled()
  })

  test.each([
    undefined,
    "facebookLogin" as const,
  ])("OAuth pages (loginType %s) still exchange for a long-lived token", async (loginType) => {
    const refreshed = await integration.refreshAuth?.({
      auth: {
        ...baseAuth,
        metadata: {
          pageId: "p-1",
          pageName: "Page",
          version: "v23.0",
          ...(loginType ? { loginType } : {}),
        },
      },
    })

    expect(refreshed?.tokens.accessToken).toBe("fresh-token")
    expect(mocks.exchangeLongLivedToken).toHaveBeenCalledTimes(1)
  })
})
