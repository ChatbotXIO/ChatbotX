// @vitest-environment node

import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  resolveForOwner: vi.fn(),
  findByInboxIdForWorkspace: vi.fn(),
}))

vi.mock("@chatbotx.io/business", () => ({
  platformCredentialService: { resolveForOwner: mocks.resolveForOwner },
  instagramIntegrationService: {
    findByInboxIdForWorkspace: mocks.findByInboxIdForWorkspace,
  },
}))
vi.mock("@chatbotx.io/connections", () => ({
  CONNECTION_REGISTRY: {
    instagram: { credentialType: "instagram" },
    messenger: { credentialType: "messenger" },
  },
}))
vi.mock("@/lib/provider-origin", () => ({
  buildProviderCallbackUrl: vi.fn(
    async (_credential: unknown, path: string) => `https://app.test${path}`,
  ),
}))

const {
  resolveOAuthCredential,
  resolveReconnectOAuthCredential,
  sessionInstagramLoginType,
} = await import("@/features/connections/lib/resolve-connect-credential")

const META_APP = {
  clientId: "meta-app",
  clientSecret: "meta-secret",
  unifiedLoginConfigId: "config-1",
  version: "v25.0",
  verifyToken: "verify",
}
const WITH_INSTAGRAM_APP = {
  ...META_APP,
  legacyClientId: "ig-app",
  legacyClientSecret: "ig-secret",
}

const resolveInstagram = (instagramLoginType?: "direct" | "unified") =>
  resolveOAuthCredential({
    provider: "instagram",
    ownerId: "owner-1",
    instagramLoginType,
  })

describe("resolveOAuthCredential for Instagram", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test("direct connects with the Instagram app the credential keeps", async () => {
    mocks.resolveForOwner.mockResolvedValue({ config: WITH_INSTAGRAM_APP })

    const resolved = await resolveInstagram("direct")

    expect(resolved?.credential).toMatchObject({
      clientId: "ig-app",
      clientSecret: "ig-secret",
      unifiedLoginConfigId: undefined,
    })
    expect(resolved?.callbackUrl).toBe(
      "https://app.test/integrations/instagram/callback",
    )
  })

  test.each([
    ["unified", "unified" as const],
    ["no login (the default)", undefined],
  ])("%s connects with the Meta app", async (_label, loginType) => {
    mocks.resolveForOwner.mockResolvedValue({ config: WITH_INSTAGRAM_APP })

    const resolved = await resolveInstagram(loginType)

    expect(resolved?.credential).toBe(WITH_INSTAGRAM_APP)
  })

  test("a login the credential does not offer resolves to nothing", async () => {
    mocks.resolveForOwner.mockResolvedValue({ config: META_APP })

    await expect(resolveInstagram("direct")).resolves.toBeNull()
  })

  test("other providers ignore the Instagram login", async () => {
    const messenger = { clientId: "fb-app", clientSecret: "fb-secret" }
    mocks.resolveForOwner.mockResolvedValue({ config: messenger })

    const resolved = await resolveOAuthCredential({
      provider: "messenger",
      ownerId: "owner-1",
      instagramLoginType: "direct",
    })

    expect(resolved?.credential).toBe(messenger)
  })
})

describe("sessionInstagramLoginType", () => {
  test.each([
    [
      "https://business.facebook.com/v22.0/dialog/oauth?client_id=meta-app",
      "unified",
    ],
    ["https://www.facebook.com/dialog/oauth?client_id=meta-app", "unified"],
    ["https://www.instagram.com/oauth/authorize?client_id=ig-app", "direct"],
  ])("reads the login back from the stored authorize URL %s", (url, expected) => {
    expect(
      sessionInstagramLoginType({
        provider: "instagram",
        nextAction: { type: "open_url", url },
      }),
    ).toBe(expected)
  })

  test.each([
    [
      "another provider",
      {
        provider: "messenger" as const,
        nextAction: {
          type: "open_url" as const,
          url: "https://www.facebook.com/dialog/oauth",
        },
      },
    ],
    [
      "a session without an authorize URL",
      { provider: "instagram" as const, nextAction: { type: "wait" as const } },
    ],
    [
      "a session with no next action",
      { provider: "instagram" as const, nextAction: null },
    ],
  ])("%s has none", (_label, session) => {
    expect(sessionInstagramLoginType(session)).toBeUndefined()
  })
})

describe("resolveReconnectOAuthCredential for Instagram", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.resolveForOwner.mockResolvedValue({ config: WITH_INSTAGRAM_APP })
  })

  const reconnect = () =>
    resolveReconnectOAuthCredential({
      connection: {
        provider: "instagram",
        inboxId: "inbox-1",
        workspaceId: "ws-1",
      },
      ownerId: "owner-1",
    })

  test("a channel connected with Login with Instagram reconnects with the Instagram app", async () => {
    mocks.findByInboxIdForWorkspace.mockResolvedValue({
      auth: {
        clientId: "ig-app",
        clientSecret: "ig-secret",
        metadata: { loginType: "direct" },
      },
    })

    const resolved = await reconnect()

    expect(resolved?.credential).toMatchObject({
      clientId: "ig-app",
      unifiedLoginConfigId: undefined,
    })
  })

  test("a channel connected with Meta Business reconnects with the Meta app", async () => {
    mocks.findByInboxIdForWorkspace.mockResolvedValue({
      auth: {
        clientId: "meta-app",
        clientSecret: "meta-secret",
        metadata: { loginType: "unified" },
      },
    })

    expect((await reconnect())?.credential).toBe(WITH_INSTAGRAM_APP)
  })

  test("a direct channel falls back to the default login once the credential has no Instagram app", async () => {
    mocks.resolveForOwner.mockResolvedValue({ config: META_APP })
    mocks.findByInboxIdForWorkspace.mockResolvedValue({
      auth: {
        clientId: "old-ig-app",
        clientSecret: "old-ig-secret",
        metadata: { loginType: "direct" },
      },
    })

    expect((await reconnect())?.credential).toBe(META_APP)
  })
})
