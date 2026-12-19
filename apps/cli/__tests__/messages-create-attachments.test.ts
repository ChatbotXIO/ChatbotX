import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, afterEach, describe, expect, test, vi } from "vitest"

const home = mkdtempSync(join(tmpdir(), "cli-attachments-"))
vi.mock("node:os", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:os")>()),
  homedir: () => home,
}))

const { executeDynamicCommand } = await import("../src/dynamic-executor")
const { loadOpenApiSpecForCli } = await import("../src/openapi-loader")

afterAll(() => {
  rmSync(home, { recursive: true, force: true })
})

const apiUrl = "https://attachments.example.com/api"

// The `messages.create` body as the public spec lists it: flat properties, and
// `attachments` one plain array (see public-spec-operations.test.ts).
const attachmentsSchema = {
  type: "array",
  minItems: 1,
  maxItems: 10,
  items: {
    anyOf: [
      {
        type: "object",
        properties: { uploadId: { type: "string", pattern: "^\\d+$" } },
        required: ["uploadId"],
        additionalProperties: false,
      },
      {
        type: "object",
        properties: { mediaFileId: { type: "string", pattern: "^\\d+$" } },
        required: ["mediaFileId"],
        additionalProperties: false,
      },
    ],
  },
}

const spec = {
  servers: [{ url: apiUrl }],
  paths: {
    "/v1/conversations/{conversationId}/messages": {
      post: {
        operationId: "messages.create",
        summary: "Send a message",
        parameters: [
          {
            name: "conversationId",
            in: "path",
            required: true,
            schema: { type: "string" },
          },
        ],
        requestBody: {
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  text: { type: "string" },
                  attachments: attachmentsSchema,
                },
              },
            },
          },
        },
      },
    },
  },
}

describe("messages create --attachments", () => {
  const originalFetch = globalThis.fetch
  const originalWrite = process.stdout.write.bind(process.stdout)

  afterEach(() => {
    globalThis.fetch = originalFetch
    process.stdout.write = originalWrite
  })

  test("a JSON list flag is sent as an array, not a string", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, json: async () => spec })
      .mockResolvedValueOnce({
        headers: { get: () => "application/json" },
        json: async () => ({ data: {} }),
        ok: true,
      })
    globalThis.fetch = fetchMock as unknown as typeof fetch
    process.stdout.write = vi.fn(
      () => true,
    ) as unknown as typeof process.stdout.write

    const [tool] = await loadOpenApiSpecForCli(apiUrl, true)
    if (!tool) {
      throw new Error("messages.create was not loaded")
    }
    await executeDynamicCommand(
      tool,
      { conversationId: "5", attachments: '[{"uploadId":"1"}]' },
      { apiKey: "k", apiUrl },
    )

    const request = fetchMock.mock.calls[1]?.[1] as { body: string }
    expect(JSON.parse(request.body)).toEqual({
      attachments: [{ uploadId: "1" }],
    })
  })
})
