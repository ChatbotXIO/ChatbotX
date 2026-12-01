// @vitest-environment node

/**
 * The six AI-key provider connect actions built from `createAiKeyConnectAction`
 * (apps/builder/src/lib/integration-actions.ts), now that its schema accepts
 * `credentialSource: "platform"` (via `withCredentialSource`).
 */
import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  connectFromCredentials: vi.fn(async () => ({ id: "conn-1" })),
  invalidateCache: vi.fn(async () => undefined),
  verifyAiProviderApiKey: vi.fn(async () => "valid"),
  getTranslations: vi.fn(async () => (key: string) => key),
}))

vi.mock("@/lib/safe-action", () => {
  const chain: Record<string, unknown> = {}
  chain.bindArgsSchemas = () => chain
  chain.inputSchema = () => chain
  chain.action = (fn: unknown) => fn
  return { workspaceActionClient: chain, authActionClient: chain }
})
vi.mock("@/features/common/schema", () => ({ workspaceIdrequestParams: [] }))
vi.mock("@chatbotx.io/connections", () => ({
  connectionService: { connectFromCredentials: mocks.connectFromCredentials },
}))
vi.mock("@chatbotx.io/ai/server", () => ({
  aiIntegrationService: { invalidateCache: mocks.invalidateCache },
}))
vi.mock("@chatbotx.io/business/integration-ai-provider/verify", () => ({
  verifyAiProviderApiKey: mocks.verifyAiProviderApiKey,
}))
vi.mock("@chatbotx.io/business/audit", () => ({
  dispatchAuditRecordSafely: vi.fn(async () => undefined),
}))
vi.mock("@chatbotx.io/business/connection", () => ({
  connectionStateService: {},
}))
vi.mock("next-intl/server", () => ({ getTranslations: mocks.getTranslations }))
vi.mock("next-safe-action", () => ({
  returnValidationErrors: (_schema: unknown, errors: unknown) => ({
    validationErrors: errors,
  }),
}))
vi.mock("@/lib/log", () => ({ logger: { error: vi.fn() } }))

const { connectOpenAIAction } = await import(
  "@/features/integration-openai/actions/connect.action"
)
const { connectClaudeAction } = await import(
  "@/features/integration-claude/actions/connect.action"
)
const { connectMuseAction } = await import(
  "@/features/integration-muse/actions/connect.action"
)

type Handler = (props: {
  parsedInput: Record<string, unknown>
  bindArgsParsedInputs: [string]
}) => Promise<unknown>

const workspaceId = "ws-1"

beforeEach(() => {
  vi.clearAllMocks()
  mocks.connectFromCredentials.mockResolvedValue({ id: "conn-1" })
  mocks.verifyAiProviderApiKey.mockResolvedValue("valid")
})

describe.each([
  ["openai", () => connectOpenAIAction as unknown as Handler],
  ["claude", () => connectClaudeAction as unknown as Handler],
  ["muse", () => connectMuseAction as unknown as Handler],
] as const)("%s connect action with the platform key", (provider, getAction) => {
  test("platform: no verify call, platform config, cache invalidated", async () => {
    const action = getAction()
    await action({
      bindArgsParsedInputs: [workspaceId],
      parsedInput: {
        credentialSource: "platform",
        acceptedPlatformKey: true,
        model: "m",
        temperature: 0.5,
        maxOutputTokens: 100,
      },
    })
    expect(mocks.verifyAiProviderApiKey).not.toHaveBeenCalled()
    expect(mocks.connectFromCredentials).toHaveBeenCalledWith({
      workspaceId,
      provider,
      config: {
        credentialSource: "platform",
        acceptedPlatformKey: true,
        model: "m",
        temperature: 0.5,
        maxOutputTokens: 100,
      },
      allowUpdate: true,
    })
    expect(mocks.invalidateCache).toHaveBeenCalledWith(workspaceId, provider)
  })

  test("own: verifies the key first and sends credentialSource own", async () => {
    const action = getAction()
    await action({
      bindArgsParsedInputs: [workspaceId],
      parsedInput: {
        credentialSource: "own",
        apiKey: "sk-live",
        model: "m",
        temperature: 0.5,
        maxOutputTokens: 100,
      },
    })
    expect(mocks.verifyAiProviderApiKey).toHaveBeenCalledWith(
      provider,
      "sk-live",
    )
    expect(mocks.connectFromCredentials).toHaveBeenCalledWith(
      expect.objectContaining({
        config: expect.objectContaining({
          credentialSource: "own",
          apiKey: "sk-live",
        }),
      }),
    )
  })

  test("an invalid own key is rejected without connecting", async () => {
    mocks.verifyAiProviderApiKey.mockResolvedValue("invalid")
    const action = getAction()
    const result = (await action({
      bindArgsParsedInputs: [workspaceId],
      parsedInput: {
        credentialSource: "own",
        apiKey: "bad",
        model: "m",
        temperature: 0.5,
        maxOutputTokens: 100,
      },
    })) as { validationErrors?: unknown }
    expect(result.validationErrors).toBeDefined()
    expect(mocks.connectFromCredentials).not.toHaveBeenCalled()
  })

  test("aiPlatformUnavailable is localized by reason", async () => {
    const { ChatbotXException } = await import("@chatbotx.io/business/errors")
    const error = new ChatbotXException("raw", "aiPlatformUnavailable", 409)
    error.data = { reason: "disabled" }
    mocks.connectFromCredentials.mockRejectedValueOnce(error)
    const action = getAction()
    await expect(
      action({
        bindArgsParsedInputs: [workspaceId],
        parsedInput: {
          credentialSource: "platform",
          acceptedPlatformKey: true,
          model: "m",
          temperature: 0.5,
          maxOutputTokens: 100,
        },
      }),
    ).rejects.toMatchObject({
      message: "errors.aiPlatformUnavailable.disabled",
      code: "aiPlatformUnavailable",
    })
  })
})
