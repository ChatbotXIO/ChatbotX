// @vitest-environment node

import { beforeEach, describe, expect, test, vi } from "vitest"

type ReconnectActionArgs = {
  bindArgsParsedInputs: [string, string] | [string, string, string]
  ctx: {
    workspace: { id: string; ownerId: string }
    workspaceMemberPermissions?: Record<string, boolean>
  }
}

type ReconnectActionHandler = (args: ReconnectActionArgs) => Promise<unknown>

const capturedActionHandlers: ReconnectActionHandler[] = []

const mockActionChain = {
  bindArgsSchemas: vi.fn(),
  action: vi.fn(),
}
mockActionChain.bindArgsSchemas.mockReturnValue(mockActionChain)
mockActionChain.action.mockImplementation((handler: ReconnectActionHandler) => {
  capturedActionHandlers.push(handler)
  return handler
})

const {
  mockFindMessengerIntegration,
  mockFindInstagramIntegration,
  mockFindZaloIntegration,
  mockFindThreadsIntegration,
  mockResolveForOwner,
  mockRedirect,
  mockGenerateMessengerAuthUrl,
  mockGenerateInstagramAuthUrl,
  mockGenerateInstagramFacebookAuthUrl,
  mockGenerateZaloAuthUrl,
  mockGenerateThreadsAuthUrl,
} = vi.hoisted(() => ({
  mockFindMessengerIntegration: vi.fn(),
  mockFindInstagramIntegration: vi.fn(),
  mockFindZaloIntegration: vi.fn(),
  mockFindThreadsIntegration: vi.fn(),
  mockResolveForOwner: vi.fn(),
  mockRedirect: vi.fn(),
  mockGenerateMessengerAuthUrl: vi.fn(() => "https://facebook.example/auth"),
  mockGenerateInstagramAuthUrl: vi.fn(() => "https://instagram.example/auth"),
  mockGenerateInstagramFacebookAuthUrl: vi.fn(
    () => "https://facebook.example/instagram-auth",
  ),
  mockGenerateZaloAuthUrl: vi.fn(() => "https://zalo.example/auth"),
  mockGenerateThreadsAuthUrl: vi.fn(() => "https://threads.example/auth"),
}))

// The browser binding of the round trip; its cookie handling is covered in oauth-state-nonce.test.ts.
const mockWithOAuthNonce = vi.hoisted(() =>
  vi.fn(async (_callbackPath: string, state: object) => ({
    ...state,
    nonce: "nonce-1",
  })),
)
vi.mock("@/lib/oauth-state-nonce", () => ({
  withOAuthNonce: mockWithOAuthNonce,
}))

vi.mock("@/lib/safe-action", () => ({
  workspaceActionClient: mockActionChain,
}))

vi.mock("@chatbotx.io/business", () => ({
  messengerIntegrationService: {
    findByIdForWorkspace: mockFindMessengerIntegration,
  },
  instagramIntegrationService: {
    findByIdForWorkspace: mockFindInstagramIntegration,
  },
  zaloIntegrationService: {
    findById: mockFindZaloIntegration,
  },
  integrationThreadsService: {
    findByIdForWorkspace: mockFindThreadsIntegration,
  },
  platformCredentialService: {
    resolveForOwner: mockResolveForOwner,
  },
  customDomainService: {
    findActiveByTenantId: mockFindActiveByTenantId,
  },
  tenantService: {
    findByOwner: mockFindByOwner,
  },
}))

vi.mock("@/lib/platform-credential-owner", () => ({
  resolveOwnerForWorkspace: vi.fn(
    async (workspace: { ownerId: string }) => workspace.ownerId,
  ),
}))

vi.mock("@chatbotx.io/business/errors", () => ({
  ChatbotXException: class ChatbotXException extends Error {},
  connectionManualTokenUpdateRequiredException: () =>
    Object.assign(new Error("pasted token"), {
      code: "connectionManualTokenUpdateRequired",
    }),
}))

vi.mock("@chatbotx.io/integration-messenger", () => ({
  generateAuthUrl: mockGenerateMessengerAuthUrl,
  // Older fixtures in this file carry no `auth`.
  isSystemUserAuth: (auth?: { metadata?: { loginType?: string } }) =>
    auth?.metadata?.loginType === "systemUser",
}))

vi.mock("@chatbotx.io/integration-instagram", async () => ({
  generateAuthUrl: mockGenerateInstagramAuthUrl,
  resolveInstagramReconnectApp: (
    await vi.importActual<
      typeof import("@chatbotx.io/integration-instagram/apis/auth")
    >("@chatbotx.io/integration-instagram/apis/auth")
  ).resolveInstagramReconnectApp,
}))

vi.mock("@chatbotx.io/integration-instagram-facebook", () => ({
  generateAuthUrl: mockGenerateInstagramFacebookAuthUrl,
}))

vi.mock("@chatbotx.io/integration-zalo", () => ({
  generateAuthUrl: mockGenerateZaloAuthUrl,
}))

vi.mock("@chatbotx.io/integration-threads", () => ({
  generateAuthUrl: mockGenerateThreadsAuthUrl,
}))

vi.mock("next/navigation", () => ({
  redirect: mockRedirect,
}))

// The super-admin guard only reads the member's permissions here; the
// session lookup it also exports must not open the database.
vi.mock("@/lib/auth/utils", () => ({
  getCurrentUserAndTargetWorkspace: vi.fn(),
}))

vi.mock("next-intl/server", () => ({
  getTranslations: vi.fn(async () => (key: string) => key),
}))

vi.mock("@/lib/domain", () => ({
  getOriginUrlFromHeader: vi.fn(async () => "https://app.example.com"),
}))

const BROKER_ORIGIN = "https://broker.example.com"

vi.mock("@/lib/oauth-broker", () => ({
  getBrokerOrigin: () => BROKER_ORIGIN,
}))

const { mockFindActiveByTenantId, mockFindByOwner } = vi.hoisted(() => ({
  mockFindActiveByTenantId: vi.fn(),
  mockFindByOwner: vi.fn(),
}))

vi.mock("@/env", () => ({ isCloud: () => true }))

await import("../src/features/integration-messenger/actions/reconnect.action")
await import("../src/features/integration-instagram/actions/reconnect.action")
await import("../src/features/integration-zalo/actions/reconnect.action")
await import("../src/features/integration-threads/actions/reconnect.action")

const [
  reconnectMessengerHandler,
  reconnectInstagramHandler,
  reconnectZaloHandler,
  reconnectThreadsHandler,
] = capturedActionHandlers

const executeMessengerReconnect = () =>
  reconnectMessengerHandler({
    bindArgsParsedInputs: ["ws-1", "im-1"],
    ctx: { workspace: { id: "ws-1", ownerId: "owner-1" } },
  })

const executeInstagramReconnect = () =>
  reconnectInstagramHandler({
    bindArgsParsedInputs: ["ws-1", "ig-1"],
    ctx: { workspace: { id: "ws-1", ownerId: "owner-1" } },
  })

const SUPER_ADMIN = { superAdmin: true }

const executeZaloReconnect = (workspaceMemberPermissions = SUPER_ADMIN) =>
  reconnectZaloHandler({
    bindArgsParsedInputs: ["ws-1", "iz-1"],
    ctx: {
      workspace: { id: "ws-1", ownerId: "owner-1" },
      workspaceMemberPermissions,
    },
  })

const executeThreadsReconnect = (workspaceMemberPermissions = SUPER_ADMIN) =>
  reconnectThreadsHandler({
    bindArgsParsedInputs: ["ws-1", "th-1"],
    ctx: {
      workspace: { id: "ws-1", ownerId: "owner-1" },
      workspaceMemberPermissions,
    },
  })

// The Threads and Zalo callbacks re-check super admin before the code
// exchange; the start refuses anyone else so no member is sent to a dead end.
describe.each([
  ["reconnectZaloAction", executeZaloReconnect, mockGenerateZaloAuthUrl],
  [
    "reconnectThreadsAction",
    executeThreadsReconnect,
    mockGenerateThreadsAuthUrl,
  ],
])("%s", (_name, execute, generateAuthUrl) => {
  test("refuses a member who is not a super admin before any credential or dialog", async () => {
    await expect(execute({ superAdmin: false })).rejects.toThrow(
      "errors.superAdminRequired",
    )
    expect(mockResolveForOwner).not.toHaveBeenCalled()
    expect(generateAuthUrl).not.toHaveBeenCalled()
  })
})

describe("reconnectMessengerAction", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockResolveForOwner.mockResolvedValue({
      userId: null,
      config: {
        clientId: "client-1",
        clientSecret: "secret-1",
        version: "v23.0",
      },
    })
    mockFindByOwner.mockResolvedValue(undefined)
    mockFindActiveByTenantId.mockResolvedValue(undefined)
  })

  test("redirects to the Facebook dialog with reconnect state", async () => {
    mockFindMessengerIntegration.mockResolvedValue({
      id: "im-1",
      pageId: "page-1",
    })

    await executeMessengerReconnect()

    expect(mockGenerateMessengerAuthUrl).toHaveBeenCalledWith({
      clientId: "client-1",
      version: "v23.0",
      redirectUrl: "https://broker.example.com/integrations/messenger/callback",
      stateParams: {
        workspaceId: "ws-1",
        referer:
          "https://app.example.com/space/ws-1/settings/channels?channel=messenger",
        reconnectIntegrationId: "im-1",
        nonce: "nonce-1",
      },
    })
    expect(mockRedirect).toHaveBeenCalledWith("https://facebook.example/auth")
    expect(mockWithOAuthNonce).toHaveBeenCalledWith(
      "/integrations/messenger/callback",
      expect.objectContaining({
        workspaceId: "ws-1",
        reconnectIntegrationId: "im-1",
      }),
    )
  })

  test("sends a Page holding a pasted System User token to the Update token dialog instead of a login", async () => {
    mockFindMessengerIntegration.mockResolvedValue({
      id: "im-1",
      pageId: "page-1",
      auth: { metadata: { loginType: "systemUser", systemUserId: "su-1" } },
    })

    await executeMessengerReconnect()

    expect(mockGenerateMessengerAuthUrl).not.toHaveBeenCalled()
    expect(mockRedirect).toHaveBeenCalledWith(
      "/space/ws-1/settings/channels/messenger?updateToken=im-1",
    )
  })

  test("throws when the integration does not exist in the workspace", async () => {
    mockFindMessengerIntegration.mockResolvedValue(undefined)

    await expect(executeMessengerReconnect()).rejects.toThrow(
      "Integration Messenger not found",
    )
    expect(mockRedirect).not.toHaveBeenCalled()
  })

  test("throws when the messenger credential is missing", async () => {
    mockFindMessengerIntegration.mockResolvedValue({
      id: "im-1",
      pageId: "page-1",
    })
    mockResolveForOwner.mockResolvedValue(null)

    await expect(executeMessengerReconnect()).rejects.toThrow(
      "Messenger App settings not found",
    )
    expect(mockRedirect).not.toHaveBeenCalled()
  })

  test("uses the reseller's active custom domain for a tenant-owned credential", async () => {
    mockFindMessengerIntegration.mockResolvedValue({
      id: "im-1",
      pageId: "page-1",
    })
    mockResolveForOwner.mockResolvedValue({
      userId: "owner-1",
      config: {
        clientId: "client-1",
        clientSecret: "secret-1",
        version: "v23.0",
      },
    })
    mockFindByOwner.mockResolvedValue({ id: "t1", status: "active" })
    mockFindActiveByTenantId.mockResolvedValue({ domain: "chat.acme.com" })

    await executeMessengerReconnect()

    expect(mockGenerateMessengerAuthUrl).toHaveBeenCalledWith(
      expect.objectContaining({
        redirectUrl: "https://chat.acme.com/integrations/messenger/callback",
      }),
    )
  })
})

describe("reconnectInstagramAction", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockResolveForOwner.mockResolvedValue({
      userId: null,
      config: {
        clientId: "client-1",
        clientSecret: "secret-1",
        version: "v23.0",
      },
    })
    mockFindByOwner.mockResolvedValue(undefined)
    mockFindActiveByTenantId.mockResolvedValue(undefined)
  })

  test("opens the direct Instagram dialog for type instagram", async () => {
    mockFindInstagramIntegration.mockResolvedValue({
      id: "ig-1",
      type: "instagram",
    })

    await executeInstagramReconnect()

    expect(mockResolveForOwner).toHaveBeenCalledWith({
      ownerId: "owner-1",
      type: "instagram",
    })
    expect(mockGenerateInstagramAuthUrl).toHaveBeenCalledWith({
      clientId: "client-1",
      version: "v23.0",
      redirectUrl: "https://broker.example.com/integrations/instagram/callback",
      stateParams: {
        workspaceId: "ws-1",
        referer:
          "https://app.example.com/space/ws-1/settings/channels?channel=instagram",
        reconnectIntegrationId: "ig-1",
        nonce: "nonce-1",
      },
    })
    expect(mockGenerateInstagramFacebookAuthUrl).not.toHaveBeenCalled()
    expect(mockRedirect).toHaveBeenCalledWith("https://instagram.example/auth")
  })

  test("keeps a direct-login channel on its own Instagram app under a Unified Login credential", async () => {
    mockResolveForOwner.mockResolvedValueOnce({
      userId: null,
      config: {
        clientId: "meta-app-1",
        clientSecret: "meta-secret-1",
        version: "v23.0",
        unifiedLoginConfigId: "config-1",
      },
    })
    mockFindInstagramIntegration.mockResolvedValue({
      id: "ig-1",
      type: "instagram",
      auth: {
        clientId: "ig-app-old",
        clientSecret: "ig-secret-old",
        metadata: { loginType: "direct" },
      },
    })

    await executeInstagramReconnect()

    expect(mockGenerateInstagramAuthUrl).toHaveBeenCalledWith(
      expect.objectContaining({
        clientId: "ig-app-old",
        unifiedLoginConfigId: undefined,
      }),
    )
  })

  test("reconnects a Unified Login channel through Unified Login", async () => {
    mockResolveForOwner.mockResolvedValueOnce({
      userId: null,
      config: {
        clientId: "meta-app-1",
        clientSecret: "meta-secret-1",
        version: "v23.0",
        unifiedLoginConfigId: "config-1",
      },
    })
    mockFindInstagramIntegration.mockResolvedValue({
      id: "ig-1",
      type: "instagram",
      auth: {
        clientId: "meta-app-1",
        clientSecret: "meta-secret-1",
        metadata: { loginType: "unified" },
      },
    })

    await executeInstagramReconnect()

    expect(mockGenerateInstagramAuthUrl).toHaveBeenCalledWith(
      expect.objectContaining({
        clientId: "meta-app-1",
        unifiedLoginConfigId: "config-1",
      }),
    )
  })

  test("opens the Facebook dialog for type facebook", async () => {
    mockFindInstagramIntegration.mockResolvedValue({
      id: "ig-1",
      type: "facebook",
    })

    await executeInstagramReconnect()

    expect(mockResolveForOwner).toHaveBeenCalledWith({
      ownerId: "owner-1",
      type: "instagramFacebook",
    })
    expect(mockGenerateInstagramFacebookAuthUrl).toHaveBeenCalledWith(
      expect.objectContaining({
        redirectUrl:
          "https://broker.example.com/integrations/instagram-facebook/callback",
        stateParams: expect.objectContaining({
          reconnectIntegrationId: "ig-1",
          nonce: "nonce-1",
        }),
      }),
    )
    expect(mockGenerateInstagramAuthUrl).not.toHaveBeenCalled()
    expect(mockRedirect).toHaveBeenCalledWith(
      "https://facebook.example/instagram-auth",
    )
    expect(mockWithOAuthNonce).toHaveBeenCalledWith(
      "/integrations/instagram-facebook/callback",
      expect.objectContaining({
        workspaceId: "ws-1",
        reconnectIntegrationId: "ig-1",
      }),
    )
  })

  test("throws when the integration does not exist in the workspace", async () => {
    mockFindInstagramIntegration.mockResolvedValue(undefined)

    await expect(executeInstagramReconnect()).rejects.toThrow(
      "Integration Instagram not found",
    )
    expect(mockRedirect).not.toHaveBeenCalled()
  })
})

describe("reconnectZaloAction", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockResolveForOwner.mockResolvedValue({
      userId: null,
      config: {
        clientId: "client-1",
        clientSecret: "secret-1",
        verifyToken: "verify-1",
        version: "v4",
      },
    })
    mockFindByOwner.mockResolvedValue(undefined)
    mockFindActiveByTenantId.mockResolvedValue(undefined)
  })

  test("redirects to the Zalo dialog with reconnect state", async () => {
    mockFindZaloIntegration.mockResolvedValue({ id: "iz-1", oaId: "oa-1" })

    await executeZaloReconnect()

    expect(mockResolveForOwner).toHaveBeenCalledWith({
      ownerId: "owner-1",
      type: "zalo",
    })
    expect(mockGenerateZaloAuthUrl).toHaveBeenCalledWith({
      clientId: "client-1",
      clientSecret: "",
      redirectUrl: "https://broker.example.com/integrations/zalo/callback",
      stateParams: {
        workspaceId: "ws-1",
        referer:
          "https://app.example.com/space/ws-1/settings/channels?channel=zalo",
        reconnectIntegrationId: "iz-1",
        nonce: "nonce-1",
      },
    })
    expect(mockRedirect).toHaveBeenCalledWith("https://zalo.example/auth")
    expect(mockWithOAuthNonce).toHaveBeenCalledWith(
      "/integrations/zalo/callback",
      expect.objectContaining({
        workspaceId: "ws-1",
        reconnectIntegrationId: "iz-1",
      }),
    )
  })

  test("throws when the integration does not exist in the workspace", async () => {
    mockFindZaloIntegration.mockRejectedValue(
      new Error("Integration Zalo not found"),
    )

    await expect(executeZaloReconnect()).rejects.toThrow(
      "Integration Zalo not found",
    )
    expect(mockRedirect).not.toHaveBeenCalled()
  })

  test("throws when the zalo credential is missing", async () => {
    mockFindZaloIntegration.mockResolvedValue({ id: "iz-1", oaId: "oa-1" })
    mockResolveForOwner.mockResolvedValue(null)

    await expect(executeZaloReconnect()).rejects.toThrow(
      "Zalo App settings not found",
    )
    expect(mockRedirect).not.toHaveBeenCalled()
  })

  test("uses the reseller's active custom domain for a tenant-owned credential", async () => {
    mockFindZaloIntegration.mockResolvedValue({ id: "iz-1", oaId: "oa-1" })
    mockResolveForOwner.mockResolvedValue({
      userId: "owner-1",
      config: {
        clientId: "client-1",
        clientSecret: "secret-1",
        verifyToken: "verify-1",
        version: "v4",
      },
    })
    mockFindByOwner.mockResolvedValue({ id: "t1", status: "active" })
    mockFindActiveByTenantId.mockResolvedValue({ domain: "chat.acme.com" })

    await executeZaloReconnect()

    expect(mockGenerateZaloAuthUrl).toHaveBeenCalledWith(
      expect.objectContaining({
        redirectUrl: "https://chat.acme.com/integrations/zalo/callback",
      }),
    )
  })
})

describe("reconnectThreadsAction", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockResolveForOwner.mockResolvedValue({
      config: {
        clientId: "client-1",
        clientSecret: "secret-1",
        version: "v23.0",
      },
    })
  })

  test("redirects to the Threads dialog with reconnect state", async () => {
    mockFindThreadsIntegration.mockResolvedValue({
      id: "th-1",
      threadsUserId: "threads-user-1",
    })

    await executeThreadsReconnect()

    expect(mockGenerateThreadsAuthUrl).toHaveBeenCalledWith({
      clientId: "client-1",
      redirectUrl: "https://broker.example.com/integrations/threads/callback",
      stateParams: {
        workspaceId: "ws-1",
        referer:
          "https://app.example.com/space/ws-1/settings/channels?channel=threads",
        reconnectIntegrationId: "th-1",
        nonce: "nonce-1",
      },
    })
    expect(mockRedirect).toHaveBeenCalledWith("https://threads.example/auth")
    expect(mockWithOAuthNonce).toHaveBeenCalledWith(
      "/integrations/threads/callback",
      expect.objectContaining({
        workspaceId: "ws-1",
        reconnectIntegrationId: "th-1",
      }),
    )
  })

  test("throws a translated not-found error when the integration is missing", async () => {
    mockFindThreadsIntegration.mockResolvedValue(undefined)

    await expect(executeThreadsReconnect()).rejects.toThrow(
      "channels.reconnect.errors.notFound",
    )
    expect(mockRedirect).not.toHaveBeenCalled()
  })

  test("throws a translated app-settings error when the credential is missing", async () => {
    mockFindThreadsIntegration.mockResolvedValue({
      id: "th-1",
      threadsUserId: "threads-user-1",
    })
    mockResolveForOwner.mockResolvedValue(null)

    await expect(executeThreadsReconnect()).rejects.toThrow(
      "messages.needToAddSettings",
    )
    expect(mockRedirect).not.toHaveBeenCalled()
  })
})

describe("reconnect actions — returnTo", () => {
  const POSTS_CONNECT = "https://app.example.com/space/ws-1/posts/connect"
  const refererOf = (generate: { mock: { calls: unknown[][] } }): unknown =>
    (
      generate.mock.calls.at(-1)?.[0] as {
        stateParams: { referer: string }
      }
    ).stateParams.referer

  beforeEach(() => {
    vi.clearAllMocks()
    mockResolveForOwner.mockResolvedValue({
      userId: null,
      config: { clientId: "c", clientSecret: "s", version: "v23.0" },
    })
    mockFindByOwner.mockResolvedValue(undefined)
    mockFindActiveByTenantId.mockResolvedValue(undefined)
    mockFindMessengerIntegration.mockResolvedValue({ id: "im-1", pageId: "p" })
    mockFindInstagramIntegration.mockResolvedValue({
      id: "ig-1",
      type: "instagram",
    })
    mockFindThreadsIntegration.mockResolvedValue({ id: "th-1" })
  })

  test("postsConnect sends every Meta reconnect back to the Posts Connect tab", async () => {
    const ctx = {
      workspace: { id: "ws-1", ownerId: "owner-1" },
      workspaceMemberPermissions: SUPER_ADMIN,
    }

    await reconnectMessengerHandler({
      bindArgsParsedInputs: ["ws-1", "im-1", "postsConnect"],
      ctx,
    })
    await reconnectInstagramHandler({
      bindArgsParsedInputs: ["ws-1", "ig-1", "postsConnect"],
      ctx,
    })
    await reconnectThreadsHandler({
      bindArgsParsedInputs: ["ws-1", "th-1", "postsConnect"],
      ctx,
    })

    expect(refererOf(mockGenerateMessengerAuthUrl)).toBe(POSTS_CONNECT)
    expect(refererOf(mockGenerateInstagramAuthUrl)).toBe(POSTS_CONNECT)
    expect(refererOf(mockGenerateThreadsAuthUrl)).toBe(POSTS_CONNECT)
  })
})
