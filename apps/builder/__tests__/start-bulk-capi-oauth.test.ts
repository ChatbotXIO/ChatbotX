// @vitest-environment node

import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  assertWorkspaceSuperAdmin: vi.fn(),
  findMessenger: vi.fn(),
  findInstagram: vi.fn(),
  resolveForOwner: vi.fn(),
  resolveOwnerForWorkspace: vi.fn(),
  buildProviderCallbackUrl: vi.fn(),
  getOriginUrlFromHeader: vi.fn(),
  withOAuthNonce: vi.fn(),
  putIntent: vi.fn(),
}))

class ThrownRedirect extends Error {
  url: string

  constructor(url: string) {
    super(`redirect:${url}`)
    this.url = url
  }
}

vi.mock("@/lib/auth/assert-workspace-super-admin", () => ({
  assertWorkspaceSuperAdmin: mocks.assertWorkspaceSuperAdmin,
}))
vi.mock("@chatbotx.io/business", () => ({
  messengerIntegrationService: { findByIdForWorkspace: mocks.findMessenger },
  instagramIntegrationService: { findByIdForWorkspace: mocks.findInstagram },
  platformCredentialService: { resolveForOwner: mocks.resolveForOwner },
}))
vi.mock("@chatbotx.io/business/errors", () => ({
  ChatbotXException: class ChatbotXException extends Error {},
}))
vi.mock("@/lib/platform-credential-owner", () => ({
  resolveOwnerForWorkspace: mocks.resolveOwnerForWorkspace,
}))
vi.mock("@/lib/provider-origin", () => ({
  buildProviderCallbackUrl: mocks.buildProviderCallbackUrl,
}))
vi.mock("@/lib/domain", () => ({
  getOriginUrlFromHeader: mocks.getOriginUrlFromHeader,
}))
vi.mock("@/lib/oauth-state-nonce", () => ({
  withOAuthNonce: mocks.withOAuthNonce,
}))
vi.mock("@/features/meta-conversions/lib/bulk-connect-intent", () => ({
  bulkConnectIntentStore: { put: mocks.putIntent },
}))
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new ThrownRedirect(url)
  },
}))
vi.mock("next-intl/server", () => ({
  getTranslations: vi.fn(async () => (key: string) => key),
}))

const { startBulkMetaCapiOAuth } = await import(
  "@/features/meta-conversions/lib/start-bulk-capi-oauth"
)
const { BULK_CONNECT_MAX_INTEGRATIONS } = await import(
  "@/features/meta-conversions/lib/capi-connect-result"
)

const workspace = { id: "ws-1", ownerId: "owner-1" }
const messenger = (integrationId: string) => ({
  channel: "messenger" as const,
  integrationId,
})
const instagram = (integrationId: string) => ({
  channel: "instagram" as const,
  integrationId,
})

type Selections = Parameters<typeof startBulkMetaCapiOAuth>[0]["selections"]

const start = (selections: Selections) =>
  startBulkMetaCapiOAuth({
    workspace: workspace as never,
    userId: "user-1",
    selections,
  })

const startAndCaptureRedirect = async (selections: Selections) => {
  try {
    await start(selections)
  } catch (error) {
    if (error instanceof ThrownRedirect) {
      return new URL(error.url)
    }
    throw error
  }
  throw new Error("expected a redirect")
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.assertWorkspaceSuperAdmin.mockResolvedValue(undefined)
  mocks.findMessenger.mockImplementation(async ({ id }: { id: string }) => ({
    id,
  }))
  mocks.findInstagram.mockImplementation(async ({ id }: { id: string }) => ({
    id,
    type: "facebook",
  }))
  mocks.resolveOwnerForWorkspace.mockResolvedValue("platform-owner")
  mocks.resolveForOwner.mockResolvedValue({
    config: { clientId: "app", clientSecret: "s", version: "v25.0" },
  })
  mocks.buildProviderCallbackUrl.mockImplementation(
    async (_credential: unknown, path: string) =>
      `https://broker.example.test${path}`,
  )
  mocks.getOriginUrlFromHeader.mockResolvedValue("https://builder.example.test")
  mocks.withOAuthNonce.mockImplementation(
    async (_callbackPath: string, state: object) => ({
      ...state,
      nonce: "nonce-1",
    }),
  )
  mocks.putIntent.mockResolvedValue(undefined)
})

describe("startBulkMetaCapiOAuth", () => {
  test("stores the chosen ids in the intent bound to the nonce and keeps every id out of the URL and the state", async () => {
    const url = await startAndCaptureRedirect([
      messenger("101"),
      messenger("102"),
    ])

    expect(mocks.putIntent).toHaveBeenCalledWith("nonce-1", {
      workspaceId: "ws-1",
      userId: "user-1",
      channel: "messenger",
      integrationIds: ["101", "102"],
    })
    const state = JSON.parse(
      Buffer.from(url.searchParams.get("state") ?? "", "base64").toString(),
    )
    expect(state).toEqual({
      workspaceId: "ws-1",
      referer:
        "https://builder.example.test/space/ws-1/conversions/destinations",
      flow: "metaCapi",
      capiChannel: "messenger",
      nonce: "nonce-1",
    })
    expect(url.toString()).not.toContain("101")
    expect(url.toString()).not.toContain("102")
    expect(url.searchParams.get("scope")).toBe("page_events,pages_show_list")
  })

  test("binds the intent before the dialog URL exists", async () => {
    mocks.putIntent.mockRejectedValueOnce(new Error("redis down"))

    await expect(start([messenger("101")])).rejects.toThrow("redis down")
  })

  test("collapses duplicate ids", async () => {
    await startAndCaptureRedirect([
      messenger("101"),
      messenger("101"),
      messenger("102"),
    ])

    expect(mocks.putIntent.mock.calls[0]?.[1].integrationIds).toEqual([
      "101",
      "102",
    ])
    expect(mocks.findMessenger).toHaveBeenCalledTimes(2)
  })

  test("sends Instagram accounts to the Instagram dialog", async () => {
    const url = await startAndCaptureRedirect([instagram("201")])

    expect(url.searchParams.get("redirect_uri")).toBe(
      "https://broker.example.test/integrations/instagram-facebook/callback",
    )
    expect(mocks.putIntent.mock.calls[0]?.[1].channel).toBe("instagram")
  })

  test("refuses a mixed selection before any lookup, nonce or intent", async () => {
    await expect(start([messenger("101"), instagram("201")])).rejects.toThrow(
      "bulkMixedChannels",
    )

    expect(mocks.findMessenger).not.toHaveBeenCalled()
    expect(mocks.withOAuthNonce).not.toHaveBeenCalled()
    expect(mocks.putIntent).not.toHaveBeenCalled()
  })

  test("refuses more integrations than one confirmation may connect", async () => {
    const ids = Array.from(
      { length: BULK_CONNECT_MAX_INTEGRATIONS + 1 },
      (_, index) => messenger(String(index + 1)),
    )

    await expect(start(ids)).rejects.toThrow("bulkTooMany")

    expect(mocks.putIntent).not.toHaveBeenCalled()
  })

  test("refuses the whole batch when an id is not an integration of this workspace", async () => {
    mocks.findMessenger.mockImplementation(async ({ id }: { id: string }) =>
      id === "999" ? null : { id },
    )

    await expect(start([messenger("101"), messenger("999")])).rejects.toThrow(
      "messengerNotFound",
    )

    expect(mocks.findMessenger).toHaveBeenCalledWith({
      id: "999",
      workspaceId: "ws-1",
    })
    expect(mocks.putIntent).not.toHaveBeenCalled()
  })

  test("refuses an Instagram Business Login account", async () => {
    mocks.findInstagram.mockResolvedValue({ id: "201", type: "instagram" })

    await expect(start([instagram("201")])).rejects.toThrow("instagramNotFound")

    expect(mocks.putIntent).not.toHaveBeenCalled()
  })

  test("refuses a caller who is not a super admin before touching anything", async () => {
    mocks.assertWorkspaceSuperAdmin.mockRejectedValueOnce(new Error("nope"))

    await expect(start([messenger("101")])).rejects.toThrow("nope")

    expect(mocks.findMessenger).not.toHaveBeenCalled()
    expect(mocks.withOAuthNonce).not.toHaveBeenCalled()
    expect(mocks.putIntent).not.toHaveBeenCalled()
  })

  test("refuses when the platform app is not configured", async () => {
    mocks.resolveForOwner.mockResolvedValue(null)

    await expect(start([messenger("101")])).rejects.toThrow("appNotConfigured")

    expect(mocks.putIntent).not.toHaveBeenCalled()
  })
})
