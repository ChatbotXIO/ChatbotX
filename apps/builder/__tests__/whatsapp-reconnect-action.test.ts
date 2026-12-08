// @vitest-environment node

import { beforeEach, describe, expect, test, vi } from "vitest"
import { reconnectWhatsappAction } from "../src/features/integration-whatsapp/actions/reconnect.action"

type ReconnectWhatsappActionArgs = {
  bindArgsParsedInputs: readonly [string, string]
  ctx: { workspace: { id: string; ownerId: string }; user: { id: string } }
  parsedInput: { code: string }
}

type ReconnectWhatsappActionHandler = (
  args: ReconnectWhatsappActionArgs,
) => Promise<unknown>

const SENTINEL_TX = { __tx: true }
const {
  exchangeAccessTokenMock,
  findWabaMock,
  findWorkspaceIntegrationMock,
  getCurrentUserAndTargetWorkspaceMock,
  resolveOwningWabaIdMock,
  getWhatsappGrantedScopesMock,
  listPhoneNumbersMock,
  platformCredentialResolveMock,
  replaceAuthMock,
  subscribeWebhookMock,
  upsertCurrentCredentialMock,
  commitReconnectMock,
  authExpiresAtOfMock,
  recordConnectionAuthorizationMock,
} = vi.hoisted(() => ({
  exchangeAccessTokenMock: vi.fn(),
  findWabaMock: vi.fn(),
  findWorkspaceIntegrationMock: vi.fn(),
  getCurrentUserAndTargetWorkspaceMock: vi.fn(),
  resolveOwningWabaIdMock: vi.fn(),
  getWhatsappGrantedScopesMock: vi.fn(),
  listPhoneNumbersMock: vi.fn(),
  platformCredentialResolveMock: vi.fn(),
  replaceAuthMock: vi.fn(),
  subscribeWebhookMock: vi.fn(),
  upsertCurrentCredentialMock: vi.fn(),
  commitReconnectMock: vi.fn(),
  authExpiresAtOfMock: vi.fn(() => null),
  recordConnectionAuthorizationMock: vi.fn(async () => undefined),
}))

vi.mock("@/lib/safe-action", () => {
  const chain: Record<string, unknown> = {}
  chain.bindArgsSchemas = () => chain
  chain.inputSchema = () => chain
  chain.action = (handler: ReconnectWhatsappActionHandler) => handler
  return { workspaceActionClient: chain }
})

vi.mock("@/lib/auth/utils", () => ({
  getCurrentUserAndTargetWorkspace: getCurrentUserAndTargetWorkspaceMock,
}))

vi.mock("@/lib/log", () => ({
  logger: { warn: vi.fn() },
}))

vi.mock("@/lib/oauth-broker", () => ({
  buildBrokerCallbackUrl: (path: string) => `https://broker.example.com${path}`,
  getBrokerOrigin: () => "https://broker.example.com",
}))

vi.mock("@/features/integration-whatsapp/libs/capi-scope", () => ({
  getWhatsappGrantedScopes: getWhatsappGrantedScopesMock,
}))

vi.mock("@chatbotx.io/business", () => ({
  integrationWhatsappService: {
    findWorkspaceIntegration: findWorkspaceIntegrationMock,
    replaceAuth: replaceAuthMock,
  },
  platformCredentialService: {
    resolveForOwner: platformCredentialResolveMock,
  },
  whatsappBusinessAccountService: {
    upsertCurrentCredential: upsertCurrentCredentialMock,
  },
  userService: {
    recordConnectionAuthorization: recordConnectionAuthorizationMock,
  },
  connectionStateService: {
    commitReconnect: commitReconnectMock,
  },
  WHATSAPP_CAPI_SCOPE: "whatsapp_business_manage_events",
}))

vi.mock("@chatbotx.io/business/connection", () => ({
  authExpiresAtOf: authExpiresAtOfMock,
}))

vi.mock("@chatbotx.io/business/errors", () => ({
  ChatbotXException: class ChatbotXException extends Error {},
}))

vi.mock("@chatbotx.io/integration-whatsapp/api/auth", () => ({
  appAccessToken: (settings: { clientId: string; clientSecret: string }) =>
    `${settings.clientId}|${settings.clientSecret}`,
  exchangeAccessToken: exchangeAccessTokenMock,
}))

vi.mock("@chatbotx.io/integration-whatsapp/api/waba-owner", () => ({
  resolveOwningWabaId: resolveOwningWabaIdMock,
}))

vi.mock("@chatbotx.io/integration-whatsapp/api/phone-number", () => ({
  listPhoneNumbers: listPhoneNumbersMock,
}))

vi.mock("@chatbotx.io/integration-whatsapp/api/waba", () => ({
  findWaba: findWabaMock,
}))

vi.mock("@chatbotx.io/integration-whatsapp/api/webhook", () => ({
  subscribeWebhook: subscribeWebhookMock,
}))

vi.mock("next-intl/server", () => ({
  getTranslations: vi.fn(async () => (key: string) => key),
}))

const callReconnectWhatsappAction =
  reconnectWhatsappAction as unknown as ReconnectWhatsappActionHandler

describe("reconnectWhatsappAction", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    exchangeAccessTokenMock.mockResolvedValue({
      access_token: "access-token-1",
    })
    findWabaMock.mockResolvedValue({
      id: "waba-1",
      owner_business_info: { id: "business-1" },
    })
    findWorkspaceIntegrationMock.mockResolvedValue({
      id: "iw-1",
      inboxId: "inbox-1",
      wabaId: "waba-1",
      phoneNumberId: "phone-number-1",
      businessId: "business-1",
    })
    getCurrentUserAndTargetWorkspaceMock.mockResolvedValue({
      targetWorkspaceMember: {
        permissions: {
          superAdmin: true,
          analytics: true,
          flows: true,
          contacts: true,
          onlyAssignedContacts: false,
          emailAndPhone: true,
          broadcast: true,
          ecommerce: true,
          triggers: true,
          webhooks: true,
          conversions: true,
        },
      },
    })
    resolveOwningWabaIdMock.mockResolvedValue("waba-1")
    getWhatsappGrantedScopesMock.mockResolvedValue([
      "whatsapp_business_manage_events",
    ])
    listPhoneNumbersMock.mockResolvedValue({
      data: [
        {
          id: "phone-number-1",
          display_phone_number: "+15550001111",
        },
      ],
    })
    platformCredentialResolveMock.mockResolvedValue({
      config: {
        clientId: "client-1",
        clientSecret: "secret-1",
        systemUserId: "system-user-1",
        systemUserToken: "system-token-1",
        verifyToken: "verify-token-1",
        version: "v23.0",
      },
    })
    replaceAuthMock.mockResolvedValue(undefined)
    upsertCurrentCredentialMock.mockResolvedValue({
      id: "waba-row",
      revision: 1,
    })
    subscribeWebhookMock.mockResolvedValue(undefined)
    commitReconnectMock.mockImplementation(
      async ({ writeAuth }: { writeAuth: (tx: unknown) => Promise<void> }) =>
        await writeAuth(SENTINEL_TX),
    )
  })

  test("uses the session credential and the dialog callback for exchange", async () => {
    const { reconnectWhatsapp } = await import(
      "../src/features/integration-whatsapp/actions/reconnect-core"
    )
    const { buildProviderCallbackUrl } = await import(
      "../src/lib/provider-origin"
    )
    const credential = {
      userId: null,
      config: {
        clientId: "session-client",
        clientSecret: "secret",
        systemUserId: "system",
        systemUserToken: "token",
        verifyToken: "verify",
        version: "v23.0",
      },
    }
    platformCredentialResolveMock.mockResolvedValue(credential)
    await reconnectWhatsapp({
      code: "oauth-code",
      platformOwnerId: "session-owner",
      integrationWhatsappId: "iw-1",
      workspaceId: "ws-1",
      ctx: {
        workspace: { ownerId: "different-workspace-owner" },
        user: { id: "user-1" },
      },
    })
    expect(platformCredentialResolveMock).toHaveBeenCalledWith({
      ownerId: "session-owner",
      type: "whatsapp",
    })
    const callback = await buildProviderCallbackUrl(
      credential,
      "/integrations/whatsapp/callback",
    )
    expect(exchangeAccessTokenMock).toHaveBeenCalledWith(
      credential.config,
      "oauth-code",
      callback,
    )
  })

  test("rejects non-super-admin members before reconnecting WhatsApp auth", async () => {
    getCurrentUserAndTargetWorkspaceMock.mockResolvedValue({
      targetWorkspaceMember: {
        permissions: {
          superAdmin: false,
          analytics: true,
          flows: true,
          contacts: true,
          onlyAssignedContacts: false,
          emailAndPhone: true,
          broadcast: true,
          ecommerce: true,
          triggers: true,
          webhooks: true,
          conversions: true,
        },
      },
    })

    await expect(
      callReconnectWhatsappAction({
        bindArgsParsedInputs: ["ws-1", "iw-1"],
        ctx: {
          workspace: { id: "ws-1", ownerId: "owner-1" },
          user: { id: "user-1" },
        },
        parsedInput: { code: "oauth-code-1" },
      }),
    ).rejects.toThrow("errors.superAdminRequired")

    expect(findWorkspaceIntegrationMock).not.toHaveBeenCalled()
    expect(platformCredentialResolveMock).not.toHaveBeenCalled()
    expect(exchangeAccessTokenMock).not.toHaveBeenCalled()
    expect(replaceAuthMock).not.toHaveBeenCalled()
    expect(subscribeWebhookMock).not.toHaveBeenCalled()
  })

  test("resubscribes with automatic_events during ads reconnect", async () => {
    await callReconnectWhatsappAction({
      bindArgsParsedInputs: ["ws-1", "iw-1"],
      ctx: {
        workspace: { id: "ws-1", ownerId: "owner-1" },
        user: { id: "user-1" },
      },
      parsedInput: { code: "oauth-code-1" },
    })

    expect(subscribeWebhookMock).toHaveBeenCalledWith({
      auth: expect.objectContaining({
        metadata: expect.objectContaining({ wabaId: "waba-1" }),
      }),
      includeAutomaticEvents: true,
    })
  })

  test("creates or updates one WABA credential from the validated grant", async () => {
    await callReconnectWhatsappAction({
      bindArgsParsedInputs: ["ws-1", "iw-1"],
      ctx: {
        workspace: { id: "ws-1", ownerId: "owner-1" },
        user: { id: "user-1" },
      },
      parsedInput: { code: "oauth-code-1" },
    })

    expect(upsertCurrentCredentialMock).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      wabaId: "waba-1",
      businessId: "business-1",
      credential: { accessToken: "access-token-1", apiVersion: "v23.0" },
      grantedScopes: ["whatsapp_business_manage_events"],
      scopeCheckedAt: expect.any(Date),
    })
  })

  test("hints the WABA resolver with the number this integration already owns", async () => {
    await callReconnectWhatsappAction({
      bindArgsParsedInputs: ["ws-1", "iw-1"],
      ctx: {
        workspace: { id: "ws-1", ownerId: "owner-1" },
        user: { id: "user-1" },
      },
      parsedInput: { code: "oauth-code-1" },
    })

    expect(resolveOwningWabaIdMock).toHaveBeenCalledWith(
      expect.objectContaining({
        phoneNumberIds: ["phone-number-1"],
        systemUserToken: "system-token-1",
        systemUserId: "system-user-1",
      }),
    )
  })

  test("mirrors the Connection row's Inbox back to connected after a successful reconnect", async () => {
    await callReconnectWhatsappAction({
      bindArgsParsedInputs: ["ws-1", "iw-1"],
      ctx: {
        workspace: { id: "ws-1", ownerId: "owner-1" },
        user: { id: "user-1" },
      },
      parsedInput: { code: "oauth-code-1" },
    })

    expect(commitReconnectMock).toHaveBeenCalledWith(
      expect.objectContaining({
        inboxId: "inbox-1",
        workspaceId: "ws-1",
      }),
    )
    expect(replaceAuthMock).toHaveBeenCalledWith(
      expect.objectContaining({ tx: SENTINEL_TX }),
    )
  })

  test("records the validated auth once, before it is committed", async () => {
    await callReconnectWhatsappAction({
      bindArgsParsedInputs: ["ws-1", "iw-1"],
      ctx: {
        workspace: { id: "ws-1", ownerId: "owner-1" },
        user: { id: "user-1" },
      },
      parsedInput: { code: "oauth-code-1" },
    })

    expect(recordConnectionAuthorizationMock).toHaveBeenCalledTimes(1)
    expect(recordConnectionAuthorizationMock).toHaveBeenCalledWith({
      userId: "user-1",
      provider: "whatsapp",
      auth: expect.objectContaining({
        tokens: { accessToken: "access-token-1" },
        metadata: expect.objectContaining({ wabaId: "waba-1" }),
      }),
      phase: "reconnectValidated",
      workspaceId: "ws-1",
    })
    expect(
      recordConnectionAuthorizationMock.mock.invocationCallOrder[0],
    ).toBeLessThan(commitReconnectMock.mock.invocationCallOrder[0] as number)
  })

  test("records nothing when the authorized account does not own the connected number", async () => {
    listPhoneNumbersMock.mockResolvedValue({ data: [] })

    await expect(
      callReconnectWhatsappAction({
        bindArgsParsedInputs: ["ws-1", "iw-1"],
        ctx: {
          workspace: { id: "ws-1", ownerId: "owner-1" },
          user: { id: "user-1" },
        },
        parsedInput: { code: "oauth-code-1" },
      }),
    ).rejects.toThrow("whatsapp.reconnect.errors.phoneNumberMismatch")

    expect(replaceAuthMock).not.toHaveBeenCalled()
    expect(commitReconnectMock).not.toHaveBeenCalled()
    expect(recordConnectionAuthorizationMock).not.toHaveBeenCalled()
  })
})
