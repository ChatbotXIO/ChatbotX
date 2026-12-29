// @vitest-environment node

/**
 * Every connect whose callback still reads a JSON `state` must put the nonce
 * whose cookie binds the round trip to this browser into that state; the
 * callback side is covered in oauth-reconnect-callback.test.ts and the cookie
 * in oauth-state-nonce.test.ts.
 */

import type { NextRequest } from "next/server"
import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  withOAuthNonce: vi.fn(async (_callbackPath: string, state: object) => ({
    ...state,
    nonce: "nonce-1",
  })),
  resolveCreatableChannels: vi.fn(),
  resolveForOwner: vi.fn(),
  redirect: vi.fn((target: string) => {
    throw new Error(`redirect:${target}`)
  }),
  notFound: vi.fn(() => {
    throw new Error("notFound")
  }),
  getCurrentUserId: vi.fn(),
  requireWorkspacePermission: vi.fn(),
  googleCalendarHandleRequest: vi.fn(async () => "https://google.example/c"),
  googleSheetsHandleRequest: vi.fn(async () => "https://google.example/s"),
}))

vi.mock("server-only", () => ({}))
vi.mock("@/lib/oauth-state-nonce", () => ({
  withOAuthNonce: mocks.withOAuthNonce,
}))
vi.mock("@/lib/workspace/resolve-visible-channels", () => ({
  resolveCreatableChannels: mocks.resolveCreatableChannels,
}))
vi.mock("@chatbotx.io/business", () => ({
  integrationMetaCatalogService: {},
  platformCredentialService: { resolveForOwner: mocks.resolveForOwner },
}))
vi.mock("@chatbotx.io/business/errors", () => ({
  ChatbotXException: class extends Error {},
}))
vi.mock("@/features/products/lib/meta-catalog-operations", () => ({}))
vi.mock("@/lib/safe-action", () => {
  const chain = {
    bindArgsSchemas: () => chain,
    inputSchema: () => chain,
    action: (handler: unknown) => handler,
  }
  return {
    workspaceActionClient: chain,
    workspaceActionClientAllowExpired: chain,
  }
})
vi.mock("@/integration", () => ({
  integrations: {
    googleCalendar: { handleRequest: mocks.googleCalendarHandleRequest },
    googleSheets: { handleRequest: mocks.googleSheetsHandleRequest },
  },
}))
vi.mock("next/navigation", () => ({
  notFound: mocks.notFound,
  redirect: mocks.redirect,
}))
vi.mock("next-intl/server", () => ({ getTranslations: vi.fn() }))
vi.mock("@/lib/domain", () => ({
  getOriginFromHeader: vi.fn(async () => "https://app.example.com"),
  getOriginUrlFromHeader: vi.fn(async () => "https://app.example.com"),
}))
vi.mock("@/lib/log", () => ({ logger: { info: vi.fn() } }))
vi.mock("@/lib/platform-credential-owner", () => ({
  resolveOwnerForWorkspace: vi.fn(async () => "owner-1"),
  resolvePlatformOwnerId: vi.fn(async () => "owner-1"),
}))
vi.mock("@/lib/provider-origin", () => ({
  buildProviderCallbackUrl: vi.fn(
    async (_credential: unknown, path: string) =>
      `https://broker.example.com${path}`,
  ),
}))
vi.mock("@/lib/auth/utils", () => ({
  getCurrentUserId: mocks.getCurrentUserId,
}))
vi.mock("@/lib/auth/require-workspace-permission", () => ({
  requireWorkspacePermission: mocks.requireWorkspacePermission,
}))

const { connectLeadAdsAction } = await import(
  "@/features/facebook-lead-ad-automation/actions/connect-lead-ads.action"
)
const { connectMetaCatalogAction } = await import(
  "@/features/products/actions/meta-catalog.action"
)
const { connectMarketingMessagesAction } = await import(
  "@/features/facebook-marketing-messages/actions/connect.action"
)
const { connectGoogleCalendarAction } = await import(
  "@/features/external-calendars/actions/connect.action"
)
const { connectGoogleSheets } = await import(
  "@/features/integration-google-sheets/actions/connect.action"
)
const { GET: startChannelConsent } = await import(
  "@/app/(no-sidebar)/channels/create/[channel]/route"
)

const CTX = {
  user: { id: "user-1" },
  workspace: { id: "1", ownerId: "owner-1" },
}

type ActionHandler = (args: unknown) => Promise<unknown>

const REDIRECTED = /^redirect:/

/** Runs a handler that ends in `redirect()` and returns the URL it redirected to. */
const redirectTargetOf = async (run: () => Promise<unknown>) => {
  await expect(run()).rejects.toThrow(REDIRECTED)
  return new URL(mocks.redirect.mock.calls[0]?.[0] as string)
}

const stateOf = (target: URL): Record<string, unknown> =>
  JSON.parse(
    Buffer.from(target.searchParams.get("state") ?? "", "base64url").toString(
      "utf8",
    ),
  )

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getCurrentUserId.mockResolvedValue("user-1")
  mocks.requireWorkspacePermission.mockResolvedValue({
    targetWorkspace: { tenantId: "tenant-1" },
  })
  mocks.resolveCreatableChannels.mockResolvedValue([
    "threads",
    "zalo",
    "tiktok",
  ])
  mocks.resolveForOwner.mockResolvedValue({
    userId: null,
    config: {
      clientId: "client-1",
      clientSecret: "secret-1",
      version: "v23.0",
      marketingMessagesConfigId: "cfg-1",
    },
    publicConfig: { clientId: "client-1", features: [] },
  })
})

describe("Meta grant connects put the nonce in the state", () => {
  test.each([
    ["Lead Ads", connectLeadAdsAction, "facebookLeadAds"],
    ["Meta catalog", connectMetaCatalogAction, "metaCatalog"],
    [
      "Marketing Messages",
      connectMarketingMessagesAction,
      "facebookMarketingMessages",
    ],
  ])("%s", async (_name, action, flow) => {
    const target = await redirectTargetOf(() =>
      (action as unknown as ActionHandler)({
        ctx: CTX,
        bindArgsParsedInputs: ["1"],
      }),
    )

    expect(stateOf(target)).toMatchObject({
      workspaceId: "1",
      flow,
      nonce: "nonce-1",
    })
    expect(mocks.withOAuthNonce).toHaveBeenCalledWith(
      "/integrations/messenger/callback",
      expect.objectContaining({ workspaceId: "1", flow }),
    )
  })
})

describe("Google connects put the nonce in the state", () => {
  test.each([
    [
      "/integrations/google-calendar/callback",
      connectGoogleCalendarAction,
      mocks.googleCalendarHandleRequest,
    ],
    [
      "/integrations/google-sheets/callback",
      connectGoogleSheets,
      mocks.googleSheetsHandleRequest,
    ],
  ])("%s", async (callbackPath, action, handleRequest) => {
    await redirectTargetOf(() =>
      (action as unknown as ActionHandler)({
        ctx: CTX,
        parsedInput: { referer: "https://app.example.com/space/1" },
      }),
    )

    expect(mocks.withOAuthNonce).toHaveBeenCalledWith(
      callbackPath,
      expect.objectContaining({ workspaceId: "1" }),
    )
    expect(handleRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        config: expect.objectContaining({
          stateParams: {
            workspaceId: "1",
            referer: "https://app.example.com/space/1",
            nonce: "nonce-1",
          },
        }),
      }),
    )
  })
})

describe("Threads, Zalo and TikTok start routes", () => {
  const request = (search: string) =>
    ({
      nextUrl: new URL(`https://app.example.com/channels/create/x${search}`),
    }) as unknown as NextRequest

  const start = (channel: string, search: string) =>
    startChannelConsent(request(search), {
      params: Promise.resolve({ channel }),
    })

  test.each([
    "threads",
    "zalo",
    "tiktok",
  ])("%s redirects to the consent dialog with the nonce in the state", async (type) => {
    const target = await redirectTargetOf(() => start(type, "?workspaceId=1"))

    expect(mocks.requireWorkspacePermission).toHaveBeenCalledWith(
      "1",
      "superAdmin",
    )
    expect(mocks.resolveForOwner).toHaveBeenCalledWith({
      ownerId: "owner-1",
      type,
    })
    expect(stateOf(target)).toMatchObject({
      workspaceId: "1",
      nonce: "nonce-1",
    })
    expect(mocks.resolveCreatableChannels).toHaveBeenCalledWith("tenant-1")
    expect(mocks.withOAuthNonce).toHaveBeenCalledWith(
      `/integrations/${type}/callback`,
      expect.objectContaining({ workspaceId: "1" }),
    )
  })

  test("a missing credential is a 404, not a consent dialog", async () => {
    mocks.resolveForOwner.mockResolvedValue(undefined)

    await expect(start("threads", "?workspaceId=1")).rejects.toThrow("notFound")
    expect(mocks.redirect).not.toHaveBeenCalled()
  })

  test("a channel hidden from the tenant is a 404, like on the create page", async () => {
    mocks.resolveCreatableChannels.mockResolvedValue(["zalo"])

    await expect(start("threads", "?workspaceId=1")).rejects.toThrow("notFound")
    expect(mocks.resolveForOwner).not.toHaveBeenCalled()
  })

  test("a workspaceId that is not a numeric id is a 404", async () => {
    await expect(start("threads", "?workspaceId=abc")).rejects.toThrow(
      "notFound",
    )
    expect(mocks.requireWorkspacePermission).not.toHaveBeenCalled()
    expect(mocks.withOAuthNonce).not.toHaveBeenCalled()
  })

  test("a channel this route does not start is a 404", async () => {
    await expect(start("whatsapp", "?workspaceId=1")).rejects.toThrow(
      "notFound",
    )
    expect(mocks.requireWorkspacePermission).not.toHaveBeenCalled()
  })

  test("a signed-out request is a 404", async () => {
    mocks.getCurrentUserId.mockResolvedValue(null)

    await expect(start("threads", "")).rejects.toThrow("notFound")
    expect(mocks.resolveForOwner).not.toHaveBeenCalled()
  })
})
