import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  assertOwnAiKeyAllowed: vi.fn(async (_workspaceId: string) => undefined),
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

vi.mock("@chatbotx.io/database/client", () => ({}))

// The real key-or-address rule runs; the calls around it are doubles.
vi.mock("@chatbotx.io/business", async () => ({
  replacesOpenaiCompatibleKey: (
    await vi.importActual<
      typeof import("@chatbotx.io/business/integration-openai-compatible/service")
    >("@chatbotx.io/business/integration-openai-compatible/service")
  ).replacesOpenaiCompatibleKey,
  integrationOpenaiCompatibleService: {
    connect: mocks.connect,
    findByWorkspaceIdAndId: mocks.findByWorkspaceIdAndId,
    update: mocks.update,
  },
  isOpenaiCompatiblePresetAlreadyConnectedError: mocks.isDuplicatePreset,
  validateOpenaiCompatibleBaseUrlForEnvironment: mocks.validateBaseUrl,
}))

vi.mock("@chatbotx.io/business/user-quota", () => ({
  userQuotaService: { assertOwnAiKeyAllowed: mocks.assertOwnAiKeyAllowed },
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
    mocks.assertOwnAiKeyAllowed.mockResolvedValue(undefined)
    mocks.validateBaseUrl.mockImplementation(async (baseURL: string) =>
      baseURL.trim(),
    )
    mocks.verifyProvider.mockResolvedValue({ ok: true })
    mocks.findByWorkspaceIdAndId.mockResolvedValue({
      auth: { authType: "secretText", secretText: "existing-key" },
      baseURL: "https://example.com/v1",
    })
  })

  test("connect never sends the key to the provider when the plan blocks own AI keys", async () => {
    const blocked = new Error("ownAiKeyBlocked")
    mocks.assertOwnAiKeyAllowed.mockRejectedValueOnce(blocked)

    await expect(
      (
        connectOpenaiCompatibleAction as unknown as ActionHandler<
          typeof baseInput,
          [string]
        >
      )({ parsedInput: baseInput, bindArgsParsedInputs: ["workspace-1"] }),
    ).rejects.toBe(blocked)

    expect(mocks.verifyProvider).not.toHaveBeenCalled()
    expect(mocks.connectFromCredentials).not.toHaveBeenCalled()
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
    ["a new key", { apiKey: "new-key" }],
    [
      "a new key with the same address",
      { apiKey: "new-key", baseURL: "https://example.com/v1" },
    ],
    ["the stored key to a new address", { baseURL: "https://example.com/v2" }],
    [
      "the stored key to a new origin",
      { baseURL: "https://other.example.com/v1" },
    ],
  ])("update never sends %s to the provider when the plan blocks own AI keys", async (_label, parsedInput) => {
    const blocked = new Error("ownAiKeyBlocked")
    mocks.assertOwnAiKeyAllowed.mockRejectedValueOnce(blocked)

    await expect(
      (
        updateOpenaiCompatibleAction as unknown as ActionHandler<
          typeof parsedInput,
          [string, string]
        >
      )({
        parsedInput,
        bindArgsParsedInputs: ["workspace-1", "integration-1"],
      }),
    ).rejects.toBe(blocked)

    expect(mocks.assertOwnAiKeyAllowed).toHaveBeenCalledWith("workspace-1")
    expect(mocks.verifyProvider).not.toHaveBeenCalled()
    expect(mocks.update).not.toHaveBeenCalled()
  })

  test.each([
    ["alone", { defaultModel: "model-2" }],
    [
      "with the unchanged address the form resends",
      { defaultModel: "model-2", baseURL: "https://example.com/v1" },
    ],
  ])("update still changes the model %s when the plan blocks own AI keys", async (_label, parsedInput) => {
    mocks.assertOwnAiKeyAllowed.mockRejectedValue(new Error("ownAiKeyBlocked"))

    await (
      updateOpenaiCompatibleAction as unknown as ActionHandler<
        typeof parsedInput,
        [string, string]
      >
    )({
      parsedInput,
      bindArgsParsedInputs: ["workspace-1", "integration-1"],
    })

    expect(mocks.update).toHaveBeenCalledWith(
      "workspace-1",
      "integration-1",
      expect.objectContaining({ defaultModel: "model-2" }),
    )
  })

  test("update still changes the model when the stored address comes back without its trailing slash", async () => {
    mocks.assertOwnAiKeyAllowed.mockRejectedValue(new Error("ownAiKeyBlocked"))
    mocks.findByWorkspaceIdAndId.mockResolvedValue({
      auth: { authType: "secretText", secretText: "existing-key" },
      baseURL: "https://example.com/",
    })

    await (
      updateOpenaiCompatibleAction as unknown as ActionHandler<
        { baseURL: string; defaultModel: string },
        [string, string]
      >
    )({
      parsedInput: { baseURL: "https://example.com", defaultModel: "model-2" },
      bindArgsParsedInputs: ["workspace-1", "integration-1"],
    })

    expect(mocks.update).toHaveBeenCalledOnce()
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
