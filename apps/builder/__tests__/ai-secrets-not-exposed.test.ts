import { beforeEach, describe, expect, test, vi } from "vitest"

const SECRET = "seeded-secret-value"

const mocks = vi.hoisted(() => ({
  findByWorkspaceId: vi.fn(),
  listOpenaiCompatible: vi.fn(),
  listAIMcpServers: vi.fn(),
  updateProvider: vi.fn(),
}))

vi.mock("@chatbotx.io/business", () => {
  const provider = {
    findByWorkspaceId: mocks.findByWorkspaceId,
    update: mocks.updateProvider,
  }
  return {
    aiMcpServerService: { listAIMcpServers: mocks.listAIMcpServers },
    integrationClaudeService: provider,
    integrationDeepSeekService: provider,
    integrationElevenLabsService: provider,
    integrationGeminiService: provider,
    integrationMuseService: provider,
    integrationOpenAIService: provider,
    integrationOpenRouterService: provider,
    integrationSeedanceService: provider,
    integrationOpenaiCompatibleService: {
      listByWorkspaceId: mocks.listOpenaiCompatible,
    },
  }
})

vi.mock("@chatbotx.io/ai/server", () => ({
  aiIntegrationService: { invalidateCache: vi.fn() },
}))

vi.mock("@/lib/auth/utils", () => ({
  assertCurrentUserCanAccessChatbot: vi.fn(),
}))

vi.mock("@/lib/safe-action", () => {
  const chain: Record<string, unknown> = {}
  chain.bindArgsSchemas = () => chain
  chain.inputSchema = () => chain
  chain.action = (fn: unknown) => fn
  return { workspaceActionClient: chain }
})

const { findIntegrationOpenAI } = await import(
  "@/features/integration-openai/queries"
)
const { findIntegrationClaude } = await import(
  "@/features/integration-claude/queries"
)
const { findIntegrationGemini } = await import(
  "@/features/integration-gemini/queries"
)
const { findIntegrationDeepSeek } = await import(
  "@/features/integration-deepseek/queries"
)
const { findIntegrationMuse } = await import(
  "@/features/integration-muse/queries"
)
const { findIntegrationOpenRouter } = await import(
  "@/features/integration-openrouter/queries"
)
const { findIntegrationElevenLabs } = await import(
  "@/features/integration-elevenlabs/queries"
)
const { findIntegrationSeedance } = await import(
  "@/features/integration-seedance/queries"
)
const { listIntegrationOpenaiCompatible } = await import(
  "@/features/integration-openai-compatible/queries"
)
const { listAIMcpServers } = await import("@/features/ai-mcp-servers/queries")
const { listAIMcpServersResponse } = await import(
  "@/features/ai-mcp-servers/schema/action"
)
const { updateIntegrationOpenAIAction } = await import(
  "@/features/integration-openai/actions/update-openai.action"
)
const { updateIntegrationClaudeAction } = await import(
  "@/features/integration-claude/actions/update.action"
)
const { updateGeminiAction } = await import(
  "@/features/integration-gemini/actions/update.action"
)
const { updateIntegrationDeepSeekAction } = await import(
  "@/features/integration-deepseek/actions/update.action"
)
const { updateIntegrationMuseAction } = await import(
  "@/features/integration-muse/actions/update.action"
)
const { updateIntegrationOpenRouterAction } = await import(
  "@/features/integration-openrouter/actions/update.action"
)

type ActionHandler = (props: {
  parsedInput: { autoReply: boolean }
  bindArgsParsedInputs: string[]
}) => Promise<unknown>

const providerRow = {
  id: "1",
  workspaceId: "1",
  autoReply: true,
  auth: { authType: "secretText", secretText: SECRET },
}

const mcpRow = (id: string, auth: unknown) => ({
  id,
  workspaceId: "1",
  name: `MCP ${id}`,
  url: "https://mcp.example.test",
  auth,
  availableTools: {},
  selectedTools: [],
  createdAt: new Date(),
  updatedAt: new Date(),
})

const mcpRows = [
  mcpRow("1", { type: "token", token: SECRET }),
  mcpRow("2", {
    type: "header",
    headers: [{ header: "X-Api-Key", value: SECRET }],
  }),
  mcpRow("3", { type: "none" }),
]

const serialized = (value: unknown) => JSON.stringify(value ?? null)

describe("AI secrets stay on the server", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.findByWorkspaceId.mockResolvedValue(providerRow)
    mocks.updateProvider.mockResolvedValue(providerRow)
    mocks.listOpenaiCompatible.mockResolvedValue([providerRow])
    mocks.listAIMcpServers.mockResolvedValue({ data: mcpRows, pageCount: 1 })
  })

  const connected = { id: "1", autoReply: true }

  test.each([
    ["OpenAI", findIntegrationOpenAI, { data: connected }],
    ["Claude", findIntegrationClaude, connected],
    ["Gemini", findIntegrationGemini, connected],
    ["DeepSeek", findIntegrationDeepSeek, connected],
    ["Muse", findIntegrationMuse, connected],
    ["OpenRouter", findIntegrationOpenRouter, connected],
  ])("%s query returns only id and autoReply", async (_name, query, expected) => {
    expect(await query({ workspaceId: "1" })).toEqual(expected)
  })

  test.each([
    ["ElevenLabs", findIntegrationElevenLabs],
    ["Seedance", findIntegrationSeedance],
    ["OpenAI-compatible", listIntegrationOpenaiCompatible],
  ])("%s query", async (_name, query) => {
    const result = await query({ workspaceId: "1" })

    expect(serialized(result)).not.toContain(SECRET)
  })

  test.each([
    ["OpenAI", updateIntegrationOpenAIAction],
    ["Claude", updateIntegrationClaudeAction],
    ["Gemini", updateGeminiAction],
    ["DeepSeek", updateIntegrationDeepSeekAction],
    ["Muse", updateIntegrationMuseAction],
    ["OpenRouter", updateIntegrationOpenRouterAction],
  ])("%s update action", async (_name, action) => {
    const result = await (action as unknown as ActionHandler)({
      parsedInput: { autoReply: true },
      bindArgsParsedInputs: ["1", "1"],
    })

    expect(serialized(result)).not.toContain(SECRET)
  })

  test("MCP server list query", async () => {
    const result = await listAIMcpServers({ workspaceId: "1" })

    expect(serialized(result)).not.toContain(SECRET)
    expect(result.data[1]?.auth).toEqual({
      type: "header",
      headers: [{ header: "X-Api-Key" }],
    })
  })

  test("MCP server private list response schema drops secret values", () => {
    const response = listAIMcpServersResponse.parse({ data: mcpRows })

    expect(serialized(response)).not.toContain(SECRET)
  })
})
