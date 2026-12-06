// @vitest-environment node

import { beforeEach, describe, expect, test, vi } from "vitest"
import { disconnectWhatsappCapiAction } from "../src/features/integration-whatsapp/actions/disconnect-capi.action"
import { connectCustomCapiAction } from "../src/features/meta-conversions/actions/connect-custom-capi.action"

type ConnectCustomHandler = (args: {
  parsedInput: { channel: string; datasetId: string; accessToken: string }
  bindArgsParsedInputs: readonly [string, string]
  ctx: { user: { id: string } }
}) => Promise<unknown>

type DisconnectHandler = (args: {
  bindArgsParsedInputs: readonly [string, string]
}) => Promise<unknown>

const {
  mockAssertWorkspaceSuperAdmin,
  mockWhatsappFindByIdForWorkspace,
  mockConnectCustomCapiFor,
  mockCustomConnectionBudget,
  mockSpendBudget,
  mockDisconnectCapi,
} = vi.hoisted(() => {
  const spend = vi.fn()
  return {
    mockAssertWorkspaceSuperAdmin: vi.fn(),
    mockWhatsappFindByIdForWorkspace: vi.fn(),
    mockConnectCustomCapiFor: vi.fn(),
    mockCustomConnectionBudget: vi.fn(() => spend),
    mockSpendBudget: spend,
    mockDisconnectCapi: vi.fn(),
  }
})

vi.mock("@/lib/safe-action", () => {
  const chain: Record<string, unknown> = {}
  chain.bindArgsSchemas = () => chain
  chain.inputSchema = () => chain
  chain.action = (handler: ConnectCustomHandler | DisconnectHandler) => handler
  return {
    workspaceActionClient: chain,
    workspaceActionClientAllowExpired: chain,
  }
})

vi.mock("@/lib/auth/assert-workspace-super-admin", () => ({
  assertWorkspaceSuperAdmin: mockAssertWorkspaceSuperAdmin,
}))

vi.mock("@chatbotx.io/business", () => ({
  integrationWhatsappService: {
    findByIdForWorkspace: mockWhatsappFindByIdForWorkspace,
  },
  metaConversionsService: {
    disconnectCapi: mockDisconnectCapi,
  },
}))

vi.mock("@chatbotx.io/business/errors", () => ({
  ChatbotXException: class ChatbotXException extends Error {},
}))

vi.mock("@/features/meta-conversions/lib/capi-operations", () => ({
  connectCustomCapiFor: mockConnectCustomCapiFor,
}))

vi.mock("@/features/meta-conversions/lib/custom-connection-budget", () => ({
  customConnectionBudget: mockCustomConnectionBudget,
}))

vi.mock("next-intl/server", () => ({
  getTranslations: vi.fn(async () => (key: string) => key),
}))

const call = <T>(action: unknown) => action as T

const whatsappIntegration = {
  id: "wa-1",
  workspaceId: "ws-1",
  wabaId: "waba-1",
}

describe("whatsapp CAPI connect/disconnect actions", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockWhatsappFindByIdForWorkspace.mockResolvedValue(whatsappIntegration)
    mockConnectCustomCapiFor.mockResolvedValue({
      datasetId: "123456789",
      capiConnected: true,
    })
    mockDisconnectCapi.mockResolvedValue({
      ...whatsappIntegration,
      capiDisconnectedAt: new Date("2026-08-14T00:00:00.000Z"),
    })
  })

  test("connect-custom is superadmin-gated and runs the shared operation as the signed-in member", async () => {
    await call<ConnectCustomHandler>(connectCustomCapiAction)({
      parsedInput: {
        channel: "whatsapp",
        datasetId: "123456789",
        accessToken: "manual-token",
      },
      bindArgsParsedInputs: ["ws-1", "wa-1"],
      ctx: { user: { id: "user-1" } },
    })

    expect(mockAssertWorkspaceSuperAdmin).toHaveBeenCalledWith("ws-1")
    expect(mockConnectCustomCapiFor).toHaveBeenCalledWith(
      expect.objectContaining({
        channel: "whatsapp",
        workspaceId: "ws-1",
        integrationId: "wa-1",
        accessToken: "manual-token",
        datasetId: "123456789",
        actor: { userId: "user-1" },
        messages: {
          notFound: "whatsappNotFound",
          invalidToken: "invalidToken",
          rateLimited: "customConnectionRateLimited",
        },
        surfaceProviderMessage: true,
      }),
    )
  })

  test("connect-custom words each channel's own refusals: Instagram needs Facebook login, only WhatsApp shows Meta's message", async () => {
    await call<ConnectCustomHandler>(connectCustomCapiAction)({
      parsedInput: {
        channel: "instagram",
        datasetId: "123456789",
        accessToken: "manual-token",
      },
      bindArgsParsedInputs: ["ws-1", "ig-1"],
      ctx: { user: { id: "user-1" } },
    })

    const [input] = mockConnectCustomCapiFor.mock.calls[0] ?? []
    expect(input.messages).toMatchObject({
      notFound: "instagramNotFound",
      channelUnsupported: "instagramRequiresFacebook",
    })
    expect(input.surfaceProviderMessage).toBeUndefined()
  })

  test("connect-custom spends the workspace's attempt budget through the shared operation", async () => {
    await call<ConnectCustomHandler>(connectCustomCapiAction)({
      parsedInput: {
        channel: "whatsapp",
        datasetId: "123456789",
        accessToken: "manual-token",
      },
      bindArgsParsedInputs: ["ws-1", "wa-1"],
      ctx: { user: { id: "user-1" } },
    })
    const { spendBudget } = mockConnectCustomCapiFor.mock.calls[0]?.[0] ?? {}

    await spendBudget()

    expect(mockCustomConnectionBudget).toHaveBeenCalledWith("ws-1")
    expect(mockSpendBudget).toHaveBeenCalledTimes(1)
  })

  test("connect-custom lets the shared operation's refusal reach the member", async () => {
    mockConnectCustomCapiFor.mockRejectedValueOnce(new Error("invalidToken"))

    await expect(
      call<ConnectCustomHandler>(connectCustomCapiAction)({
        parsedInput: {
          channel: "whatsapp",
          datasetId: "123456789",
          accessToken: "bad-token",
        },
        bindArgsParsedInputs: ["ws-1", "wa-1"],
        ctx: { user: { id: "user-1" } },
      }),
    ).rejects.toThrow("invalidToken")
  })

  test("disconnect is superadmin-gated, takes no input, and disconnects via disconnectCapi", async () => {
    await call<DisconnectHandler>(disconnectWhatsappCapiAction)({
      bindArgsParsedInputs: ["ws-1", "wa-1"],
    })

    expect(mockAssertWorkspaceSuperAdmin).toHaveBeenCalledWith("ws-1")
    expect(mockDisconnectCapi).toHaveBeenCalledWith({
      channel: "whatsapp",
      integration: whatsappIntegration,
    })
  })

  test("disconnect raises when the integration does not belong to the workspace", async () => {
    mockWhatsappFindByIdForWorkspace.mockResolvedValueOnce(null)

    await expect(
      call<DisconnectHandler>(disconnectWhatsappCapiAction)({
        bindArgsParsedInputs: ["ws-1", "wa-missing"],
      }),
    ).rejects.toThrow()

    expect(mockDisconnectCapi).not.toHaveBeenCalled()
  })
})
