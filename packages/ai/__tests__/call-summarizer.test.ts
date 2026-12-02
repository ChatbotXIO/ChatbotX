import { beforeEach, describe, expect, test, vi } from "vitest"
import { z } from "zod"

const mocks = vi.hoisted(() => ({
  generateText: vi.fn(),
  outputObject: vi.fn((options: { schema: unknown }) => ({
    kind: "object",
    ...options,
  })),
  findRuntimeAIIntegration: vi.fn(),
  createAIModelInstance: vi.fn(),
}))

vi.mock("ai", () => ({
  generateText: mocks.generateText,
  Output: { object: mocks.outputObject },
}))

vi.mock("../src/server/factory", () => ({
  createAIModelInstance: mocks.createAIModelInstance,
}))
vi.mock("../src/server/runtime-integration", () => ({
  findRuntimeAIIntegration: mocks.findRuntimeAIIntegration,
  findAIIntegrationForDisplay: mocks.findRuntimeAIIntegration,
}))

vi.mock("../src/logger", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}))

const { generateCallSummary } = await import(
  "../src/server/services/call-summarizer"
)

const summarize = () =>
  generateCallSummary({
    workspaceId: "workspace-1",
    provider: "openai",
    transcriptText: "[Business] hello",
  })

describe("generateCallSummary", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.findRuntimeAIIntegration.mockResolvedValue({ id: "integration-1" })
    mocks.createAIModelInstance.mockReturnValue("model")
  })

  test("sends a schema OpenAI strict mode accepts: every property is required", async () => {
    mocks.generateText.mockResolvedValue({
      output: { summary: "s", keyPoints: null, actionItems: null },
    })

    await summarize()

    const { schema } = mocks.outputObject.mock.calls[0]?.[0] as {
      schema: z.ZodType
    }
    expect(mocks.generateText).toHaveBeenCalledWith(
      expect.objectContaining({ output: expect.objectContaining({ schema }) }),
    )
    const jsonSchema = z.toJSONSchema(schema) as {
      properties: Record<string, unknown>
      required?: string[]
    }
    // OpenAI rejects the request outright (invalid_json_schema) when any
    // property is missing from `required` - the production failure this pins.
    expect(jsonSchema.required?.sort()).toEqual(
      Object.keys(jsonSchema.properties).sort(),
    )
  })

  test("drops a field the model returned as null, keeping the stored shape", async () => {
    mocks.generateText.mockResolvedValue({
      output: { summary: "s", keyPoints: null, actionItems: null },
    })

    await expect(summarize()).resolves.toEqual({ summary: "s" })
  })

  test("keeps the lists the model did return", async () => {
    mocks.generateText.mockResolvedValue({
      output: {
        summary: "s",
        keyPoints: ["asked about pricing"],
        actionItems: ["send a quote"],
      },
    })

    await expect(summarize()).resolves.toEqual({
      summary: "s",
      keyPoints: ["asked about pricing"],
      actionItems: ["send a quote"],
    })
  })

  test("rethrows when the response does not match the schema", async () => {
    const schemaError = new Error("No output generated")
    mocks.generateText.mockResolvedValue({
      get output() {
        throw schemaError
      },
    })

    await expect(summarize()).rejects.toBe(schemaError)
  })
})
