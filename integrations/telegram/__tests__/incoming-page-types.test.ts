import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({ getTelegramFileUrl: vi.fn() }))

vi.mock("../src/apis/bot", () => ({
  getTelegramFileUrl: mocks.getTelegramFileUrl,
}))

const { receiveMessage } = await import(
  "../src/handlers/message/incoming-message"
)

// The real storeIncomingImage and toStoredMediaFields run here; only the
// storage write is replaced.
const putObject = vi.fn(async () => undefined)

const receive = async (media: Record<string, unknown>) => {
  const result = await receiveMessage({
    ctx: {
      auth: { secretText: "telegram-token" },
      storagePrefix: "workspace-1",
      mediaStoragePrefix: "public/telegram/ws-1/int-1/2026/10/06",
      uploader: { putObject },
    } as never,
    data: {
      integrationType: "telegram",
      integrationIdentifier: "bot-1",
      payload: {
        update_id: 1,
        message: {
          message_id: 10,
          from: { id: 100, is_bot: false, first_name: "Ada" },
          chat: { id: 100, type: "private" },
          date: 1_765_440_000,
          ...media,
        },
      },
    },
  })
  return result.message?.attachments?.[0]
}

const SVG_KEY = /\.svg$/

describe("telegram attachments — what the stored type does to the classification", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.getTelegramFileUrl.mockResolvedValue("https://api.telegram.org/f/x")
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(new Uint8Array([1, 2, 3]))),
    )
  })

  test("an SVG sent as a document becomes a plain file", async () => {
    const attachment = await receive({
      document: {
        file_id: "d",
        file_unique_id: "du",
        mime_type: "image/svg+xml",
        file_name: "logo.svg",
      },
    })

    expect(attachment).toMatchObject({
      fileType: "file",
      mimeType: "application/octet-stream",
      originPath: expect.stringMatching(SVG_KEY),
    })
  })
})
