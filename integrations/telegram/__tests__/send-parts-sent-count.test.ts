import { splitInboxMessage } from "@chatbotx.io/utils/inbox-attachment-rules"
import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  sendTelegramMediaGroup: vi.fn(),
  sendTelegramPhoto: vi.fn(),
  sendTelegramMessage: vi.fn(),
  sendTelegramDocument: vi.fn(),
}))

vi.mock("../src/apis/bot", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/apis/bot")>()),
  ...mocks,
}))

vi.mock("../src/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))

const { sendMessage } = await import("../src/handlers/message/outgoing-message")

const ctx = { auth: { secretText: "tok" } } as never
const contact = { sourceId: "chat-1" } as never

const image = (name: string) => ({
  fileType: "image",
  mimeType: "image/png",
  name,
  size: 100,
  url: `https://example.com/${name}`,
})
const pdf = {
  fileType: "file",
  mimeType: "application/pdf",
  name: "a.pdf",
  size: 100,
  url: "https://example.com/a.pdf",
}

type Attachment = ReturnType<typeof image>

const send = (text: string | null, attachments: Attachment[]) =>
  sendMessage({
    ctx,
    data: {
      contact,
      message: { id: "m", contentType: "text", text, attachments },
    },
  } as never)

/** What the composer sends: one message per part the split makes. */
const sendInParts = async (
  text: string | undefined,
  attachments: Attachment[],
) => {
  const counts: number[] = []
  for (const part of splitInboxMessage("telegram", { text, attachments })) {
    counts.push((await send(part.text ?? null, part.attachments)).sentCount)
  }
  return counts.reduce((total, count) => total + count, 0)
}

describe("telegram: sentCount of a composed message sent in parts", () => {
  let nextId = 1
  beforeEach(() => {
    vi.clearAllMocks()
    nextId = 1
    mocks.sendTelegramMessage.mockImplementation(async () => nextId++)
    mocks.sendTelegramPhoto.mockImplementation(async () => nextId++)
    mocks.sendTelegramDocument.mockImplementation(async () => nextId++)
    mocks.sendTelegramMediaGroup.mockImplementation(
      async (_auth: unknown, payload: { media: unknown[] }) =>
        payload.media.map(() => nextId++),
    )
  })

  test("text, an album of three and a document total what one send gives", async () => {
    const attachments = [image("a.png"), image("b.png"), image("c.png"), pdf]
    const whole = await send("hi", attachments)
    expect(whole.sentCount).toBe(5)
    expect(await sendInParts("hi", attachments)).toBe(whole.sentCount)
  })

  test("a captioned single photo stays one message", async () => {
    const attachments = [image("a.png")]
    const whole = await send("hi", attachments)
    expect(whole.sentCount).toBe(1)
    expect(await sendInParts("hi", attachments)).toBe(whole.sentCount)
  })
})
