// @vitest-environment node
import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  assertSafeMcpEndpoint: vi.fn(),
  createMCPClient: vi.fn(),
  findBy: vi.fn(),
  resolveBotFieldVariableText: vi.fn(),
}))

vi.mock("@ai-sdk/mcp", () => ({ createMCPClient: mocks.createMCPClient }))
vi.mock("@chatbotx.io/business", async () => {
  const { aiMcpServerService } = await vi.importActual<
    typeof import("../../../packages/business/src/ai-mcp-server/service")
  >("../../../packages/business/src/ai-mcp-server/service")
  return {
    aiMcpServerService: {
      findBy: mocks.findBy,
      resolveKeptAuth:
        aiMcpServerService.resolveKeptAuth.bind(aiMcpServerService),
    },
    assertSafeMcpEndpoint: mocks.assertSafeMcpEndpoint,
  }
})
vi.mock("next-intl/server", () => ({
  getTranslations: vi.fn(async () => (key: string) => key),
}))
vi.mock("@chatbotx.io/business/errors", () => ({
  ChatbotXException: class ChatbotXException extends Error {},
}))
vi.mock("@chatbotx.io/variables/bot-field-variable-resolver", () => ({
  resolveBotFieldVariableText: mocks.resolveBotFieldVariableText,
}))
const { validateAIMcpServer } = await import(
  "../src/features/ai-mcp-servers/actions/validate-ai-mcp-server.action"
)

type ValidateInput = Parameters<typeof validateAIMcpServer>[0]["parsedInput"]

describe("validateAIMcpServer", () => {
  test("does not resolve or send an authorization header for a blocked endpoint", async () => {
    mocks.assertSafeMcpEndpoint.mockRejectedValue(new Error("blocked"))

    await expect(
      validateAIMcpServer({
        parsedInput: {
          workspaceId: "workspace-1",
          url: "http://127.0.0.1:3000/mcp",
          auth: { type: "token", token: "{{secret}}" },
        },
      }),
    ).rejects.toThrow("blocked")

    expect(mocks.resolveBotFieldVariableText).not.toHaveBeenCalled()
    expect(mocks.createMCPClient).not.toHaveBeenCalled()
  })
})

describe("validateAIMcpServer with a stored server", () => {
  const validate = (url: string, auth: ValidateInput["auth"]) =>
    validateAIMcpServer({
      parsedInput: { id: "1", workspaceId: "workspace-1", url, auth },
    })

  beforeEach(() => {
    vi.clearAllMocks()
    mocks.assertSafeMcpEndpoint.mockResolvedValue(undefined)
    mocks.findBy.mockResolvedValue({
      url: "https://mcp.example.test/v1",
      auth: {
        type: "header",
        headers: [{ header: "X-Api-Key", value: "stored-value" }],
      },
    })
    mocks.createMCPClient.mockResolvedValue({
      tools: async () => ({}),
      close: vi.fn(),
    })
  })

  test("uses the stored value of a blank header on the same origin", async () => {
    await validate("https://mcp.example.test/v2", {
      type: "header",
      headers: [{ header: "x-api-key", value: "" }],
    })

    expect(mocks.findBy).toHaveBeenCalledWith({
      where: { id: "1", workspaceId: "workspace-1" },
    })
    expect(mocks.createMCPClient).toHaveBeenCalledWith({
      transport: expect.objectContaining({
        headers: { "x-api-key": "stored-value" },
      }),
    })
  })

  test("requires the value again when the origin changes", async () => {
    await expect(
      validate("https://other.example.test/v1", {
        type: "header",
        headers: [{ header: "X-Api-Key", value: "" }],
      }),
    ).rejects.toThrow("X-Api-Key: validation.form.required")

    expect(mocks.createMCPClient).not.toHaveBeenCalled()
  })
})
