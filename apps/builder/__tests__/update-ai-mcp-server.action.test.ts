// @vitest-environment node
import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  findBy: vi.fn(),
  update: vi.fn(),
}))

vi.mock("@/lib/safe-action", () => {
  const chain: Record<string, unknown> = {}
  chain.bindArgsSchemas = () => chain
  chain.inputSchema = () => chain
  chain.action = (fn: unknown) => fn
  return { workspaceActionClient: chain }
})

vi.mock("@chatbotx.io/business", async () => {
  const { aiMcpServerService } = await vi.importActual<
    typeof import("../../../packages/business/src/ai-mcp-server/service")
  >("../../../packages/business/src/ai-mcp-server/service")
  return {
    aiMcpServerService: {
      findBy: mocks.findBy,
      resolveKeptAuth:
        aiMcpServerService.resolveKeptAuth.bind(aiMcpServerService),
      update: mocks.update,
    },
  }
})

vi.mock("@chatbotx.io/variables", () => ({
  resolveBotFieldVariableText: vi.fn(async ({ text }: { text: string }) => ({
    status: "resolved",
    value: text,
  })),
}))

vi.mock("next-intl/server", () => ({
  getTranslations: vi.fn(async () => (key: string) => key),
}))

vi.mock("next-safe-action", () => ({
  returnValidationErrors: (_schema: unknown, validationErrors: unknown) => ({
    validationErrors,
  }),
}))

const { updateAIMcpServerAction } = await import(
  "@/features/ai-mcp-servers/actions/update-ai-mcp-server.action"
)

type ActionHandler = (props: {
  parsedInput: Record<string, unknown>
  bindArgsParsedInputs: [string, string]
}) => Promise<unknown>

const required = { _errors: ["validation.form.required"] }

const storedUrl = "https://mcp.example.test/v1"

const run = (url: string, auth: Record<string, unknown>) =>
  (updateAIMcpServerAction as unknown as ActionHandler)({
    parsedInput: {
      name: "MCP server",
      url,
      auth,
      availableTools: {},
      selectedTools: [],
    },
    bindArgsParsedInputs: ["workspace-1", "1"],
  })

describe("updateAIMcpServerAction blank secrets", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.findBy.mockResolvedValue({
      url: storedUrl,
      auth: { type: "token", token: "stored-token" },
    })
  })

  test("saves the stored token on the same origin", async () => {
    await run("https://mcp.example.test/v2", { type: "token", token: "" })

    expect(mocks.update).toHaveBeenCalledWith(
      { workspaceId: "workspace-1", id: "1" },
      expect.objectContaining({
        auth: { type: "token", token: "stored-token" },
      }),
    )
  })

  test("requires the token again on a new origin", async () => {
    const result = await run("https://other.example.test/v1", {
      type: "token",
      token: "",
    })

    expect(result).toEqual({
      validationErrors: { auth: { token: required } },
    })
    expect(mocks.update).not.toHaveBeenCalled()
  })

  test("marks each blank header value on a new origin", async () => {
    mocks.findBy.mockResolvedValue({
      url: storedUrl,
      auth: {
        type: "header",
        headers: [{ header: "X-Api-Key", value: "stored-value" }],
      },
    })

    const result = await run("https://other.example.test/v1", {
      type: "header",
      headers: [
        { header: "X-New", value: "new-value" },
        { header: "X-Api-Key", value: "" },
      ],
    })

    expect(result).toEqual({
      validationErrors: { auth: { headers: { 1: { value: required } } } },
    })
    expect(mocks.update).not.toHaveBeenCalled()
  })
})
