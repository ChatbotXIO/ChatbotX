// @vitest-environment node

import { ChatbotXException } from "@chatbotx.io/business/errors"
import { beforeEach, describe, expect, test, vi } from "vitest"

const { mockPeek } = vi.hoisted(() => ({ mockPeek: vi.fn() }))

vi.mock("@/lib/safe-action", () => {
  const chain: Record<string, unknown> = {}
  chain.bindArgsSchemas = () => chain
  chain.inputSchema = () => chain
  chain.action = (fn: unknown) => fn
  return { workspaceActionClient: chain }
})

vi.mock("@chatbotx.io/business/import", () => ({
  importHeaderPeekErrorCodes: {
    unableToReadHeaders: "importUnableToReadHeaders",
    unsupportedFileType: "importUnsupportedFileType",
    fileTooLarge: "importFileTooLarge",
    tooManyRows: "importTooManyRows",
  },
  peekImportHeaders: mockPeek,
}))

vi.mock("next-intl/server", () => ({
  getTranslations: async () => (key: string, values?: object) =>
    `${key}${values ? JSON.stringify(values) : ""}`,
}))

const { peekImportHeadersAction } = await import(
  "../src/features/import/actions/peek-import-headers.action"
)

type Handler = (args: {
  bindArgsParsedInputs: [string]
  parsedInput: { fileId: string }
}) => Promise<unknown>

const callAction = peekImportHeadersAction as unknown as Handler
const call = () =>
  callAction({ bindArgsParsedInputs: ["1"], parsedInput: { fileId: "2" } })

beforeEach(() => {
  vi.clearAllMocks()
})

describe("peekImportHeadersAction", () => {
  test("a file over the row cap is reported with the translated limit, not the server's English", async () => {
    const error = new ChatbotXException(
      "File exceeds the 20000 row import limit",
      "importTooManyRows",
    )
    error.data = { maxRows: 20_000 }
    mockPeek.mockRejectedValue(error)

    await expect(call()).rejects.toThrow('tooManyRows{"rows":20000}')
  })

  test("an unreadable file keeps its own translated message", async () => {
    mockPeek.mockRejectedValue(
      new ChatbotXException("Unable to read", "importUnableToReadHeaders"),
    )

    await expect(call()).rejects.toThrow("unableToReadHeaders")
  })
})
