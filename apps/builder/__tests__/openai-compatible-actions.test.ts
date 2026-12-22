import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  connect: vi.fn(),
  connectFromCredentials: vi.fn(),
  findByWorkspaceIdAndId: vi.fn(),
  isDuplicatePreset: vi.fn(() => false),
  returnValidationErrors: vi.fn(
    (_schema: unknown, errors: Record<string, unknown>) => ({
      validationErrors: errors,
    }),
  ),
  update: vi.fn(),
  validateBaseUrl: vi.fn(),
  verifyProvider: vi.fn(),
}))

vi.mock("@/lib/safe-action", () => {
  const chain: Record<string, unknown> = {}
  chain.bindArgsSchemas = () => chain
  chain.inputSchema = () => chain
  chain.action = (fn: unknown) => fn
  return { workspaceActionClient: chain }
})

vi.mock("@/features/common/schema", () => ({
  workspaceIdAndIdRequestParams: [],
  workspaceIdrequestParams: [],
}))

vi.mock("@chatbotx.io/business", () => ({
  integrationOpenaiCompatibleService: {
    connect: mocks.connect,
    findByWorkspaceIdAndId: mocks.findByWorkspaceIdAndId,
    update: mocks.update,
  },
  isOpenaiCompatiblePresetAlreadyConnectedError: mocks.isDuplicatePreset,
  validateOpenaiCompatibleBaseUrlForEnvironment: mocks.validateBaseUrl,
}))

vi.mock("@chatbotx.io/connections", () => ({
  connectionService: {
    connectFromCredentials: mocks.connectFromCredentials,
  },
}))

vi.mock("@chatbotx.io/business/errors", () => ({
  ChatbotXException: class ChatbotXException extends Error {
    code = "systemError"
    httpStatusCode = 400

    constructor(message: string, code?: string, httpStatusCode?: number) {
      super(message)
      this.name = "ChatbotXException"
      if (code) {
        this.code = code
      }
      if (httpStatusCode) {
        this.httpStatusCode = httpStatusCode
      }
    }
  },
}))

vi.mock("next-intl/server", () => ({
  getTranslations: vi.fn(async () => (key: string) => key),
}))

vi.mock("next-safe-action", () => ({
  returnValidationErrors: mocks.returnValidationErrors,
}))

vi.mock("@/features/integration-openai-compatible/lib", () => ({
  verifyOpenaiCompatibleProvider: mocks.verifyProvider,
}))

const { ChatbotXException } = await import("@chatbotx.io/business/errors")
const { connectOpenaiCompatibleAction } = await import(
  "@/features/integration-openai-compatible/actions/connect.action"
)
const { updateOpenaiCompatibleAction } = await import(
  "@/features/integration-openai-compatible/actions/update.action"
)

type ActionHandler<TParsedInput, TBindArgs extends unknown[]> = (props: {
  parsedInput: TParsedInput
  bindArgsParsedInputs: TBindArgs
}) => Promise<unknown>

const baseInput = {
  apiKey: "secret",
  autoReply: false,
  baseURL: "https://example.com/v1",
  enabled: true,
  name: "Provider",
  preset: "custom",
}

describe("OpenAI-compatible actions", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.validateBaseUrl.mockImplementation(async (baseURL: string) =>
      baseURL.trim(),
    )
    mocks.verifyProvider.mockResolvedValue({ ok: true })
    mocks.findByWorkspaceIdAndId.mockResolvedValue({
      auth: { authType: "secretText", secretText: "existing-key" },
      baseURL: "https://example.com/v1",
    })
  })

  test("connect maps unsafe base URL errors before provider verification", async () => {
    mocks.validateBaseUrl.mockRejectedValue(
      new ChatbotXException("blocked", "ssrfBlocked", 400),
    )

    const result = await (
      connectOpenaiCompatibleAction as unknown as ActionHandler<
        typeof baseInput,
        [string]
      >
    )({
      parsedInput: baseInput,
      bindArgsParsedInputs: ["workspace-1"],
    })

    expect(result).toEqual({
      validationErrors: {
        baseURL: {
          _errors: ["openaiCompatible.validation.invalidBaseURL"],
        },
      },
    })
    expect(mocks.verifyProvider).not.toHaveBeenCalled()
    expect(mocks.connect).not.toHaveBeenCalled()
  })

  test("connect calls connectFromCredentials with the validated baseURL and no allowUpdate (always a fresh connect)", async () => {
    const result = await (
      connectOpenaiCompatibleAction as unknown as ActionHandler<
        typeof baseInput,
        [string]
      >
    )({
      parsedInput: baseInput,
      bindArgsParsedInputs: ["workspace-1"],
    })

    expect(result).toBeUndefined()
    expect(mocks.connect).not.toHaveBeenCalled()
    expect(mocks.connectFromCredentials).toHaveBeenCalledWith({
      workspaceId: "workspace-1",
      provider: "openaiCompatible",
      config: {
        ...baseInput,
        baseURL: baseInput.baseURL,
        defaultModel: "gpt-4o-mini",
      },
    })
    expect(mocks.connectFromCredentials.mock.calls[0]?.[0]).not.toHaveProperty(
      "allowUpdate",
    )
  })

  test("connect maps a connectionAlreadyConnected error from connectFromCredentials to a localized preset validation error instead of letting it propagate", async () => {
    mocks.connectFromCredentials.mockRejectedValue(
      new ChatbotXException(
        "This provider is already connected in this workspace.",
        "connectionAlreadyConnected",
        409,
      ),
    )

    const result = await (
      connectOpenaiCompatibleAction as unknown as ActionHandler<
        typeof baseInput,
        [string]
      >
    )({
      parsedInput: baseInput,
      bindArgsParsedInputs: ["workspace-1"],
    })

    expect(result).toEqual({
      validationErrors: {
        preset: {
          _errors: ["openaiCompatible.validation.presetAlreadyConnected"],
        },
      },
    })
  })

  test("update validates existing base URL before verifying an API key change", async () => {
    mocks.validateBaseUrl.mockRejectedValue(
      new ChatbotXException("blocked", "ssrfBlocked", 400),
    )

    const result = await (
      updateOpenaiCompatibleAction as unknown as ActionHandler<
        { apiKey: string },
        [string, string]
      >
    )({
      parsedInput: { apiKey: "new-key" },
      bindArgsParsedInputs: ["workspace-1", "integration-1"],
    })

    expect(mocks.findByWorkspaceIdAndId).toHaveBeenCalledWith({
      workspaceId: "workspace-1",
      id: "integration-1",
    })
    expect(result).toEqual({
      validationErrors: {
        baseURL: {
          _errors: ["openaiCompatible.validation.invalidBaseURL"],
        },
      },
    })
    expect(mocks.verifyProvider).not.toHaveBeenCalled()
    expect(mocks.update).not.toHaveBeenCalled()
  })

  test("update asks for the API key again when the base URL origin changes", async () => {
    const result = await (
      updateOpenaiCompatibleAction as unknown as ActionHandler<
        { baseURL: string },
        [string, string]
      >
    )({
      parsedInput: { baseURL: "https://other.example.com/v1" },
      bindArgsParsedInputs: ["workspace-1", "integration-1"],
    })

    expect(result).toEqual({
      validationErrors: {
        apiKey: { _errors: ["validation.form.required"] },
      },
    })
    expect(mocks.verifyProvider).not.toHaveBeenCalled()
    expect(mocks.update).not.toHaveBeenCalled()
  })

  test("update keeps the stored API key for a new path on the same origin", async () => {
    await (
      updateOpenaiCompatibleAction as unknown as ActionHandler<
        { baseURL: string },
        [string, string]
      >
    )({
      parsedInput: { baseURL: "https://example.com/v2" },
      bindArgsParsedInputs: ["workspace-1", "integration-1"],
    })

    expect(mocks.verifyProvider).toHaveBeenCalledWith({
      apiKey: "existing-key",
      baseURL: "https://example.com/v2",
    })
    expect(mocks.update).toHaveBeenCalled()
  })

  test.each([
    "http://example.com/v1",
    "https://example.com:8443/v1",
  ])("update asks for the API key again for %s", async (baseURL) => {
    const result = await (
      updateOpenaiCompatibleAction as unknown as ActionHandler<
        { baseURL: string },
        [string, string]
      >
    )({
      parsedInput: { baseURL },
      bindArgsParsedInputs: ["workspace-1", "integration-1"],
    })

    expect(result).toEqual({
      validationErrors: {
        apiKey: { _errors: ["validation.form.required"] },
      },
    })
    expect(mocks.verifyProvider).not.toHaveBeenCalled()
    expect(mocks.update).not.toHaveBeenCalled()
  })
})
