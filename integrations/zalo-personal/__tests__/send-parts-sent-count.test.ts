import { splitInboxMessage } from "@chatbotx.io/utils/inbox-attachment-rules"
import { beforeEach, describe, expect, test, vi } from "vitest"

type SendRequest = { msg: string; attachments?: unknown[] }

const mocks = vi.hoisted(() => ({ sendMessage: vi.fn() }))

vi.mock("../src/lib/with-api", () => ({
  withZaloApi: (
    _ctx: unknown,
    run: (api: { sendMessage: typeof mocks.sendMessage }) => unknown,
  ) => run({ sendMessage: mocks.sendMessage }),
}))
vi.mock("../src/lib/upload-relay", () => ({
  withUploadRelay: ({ send }: { send: () => unknown }) => send(),
}))
vi.mock("../src/lib/outgoing-media", () => ({
  loadOutgoingAttachment: async (url: string) => ({ filename: url }),
}))

const { sendMessage } = await import("../src/handlers/message/outgoing-message")

const ctx = {} as never
const contact = { sourceId: "user-1" } as never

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
  for (const part of splitInboxMessage("zaloPersonal", { text, attachments })) {
    counts.push((await send(part.text ?? null, part.attachments)).sentCount)
  }
  return counts.reduce((total, count) => total + count, 0)
}

describe("zalo personal: sentCount of a composed message sent in parts", () => {
  let nextId = 1
  beforeEach(() => {
    vi.clearAllMocks()
    nextId = 1
    mocks.sendMessage.mockImplementation(async (request: SendRequest) => ({
      message: request.attachments ? null : { msgId: nextId++ },
      attachment: (request.attachments ?? []).map(() => ({ msgId: nextId++ })),
    }))
  })

  test("text, an album of three and a document total what one send gives", async () => {
    const attachments = [image("a.png"), image("b.png"), image("c.png"), pdf]
    const whole = await send("hi", attachments)
    expect(whole.sentCount).toBe(5)
    expect(await sendInParts("hi", attachments)).toBe(whole.sentCount)
  })

  test("an album without text totals what one send gives", async () => {
    const attachments = [image("a.png"), image("b.png")]
    const whole = await send(null, attachments)
    expect(whole.sentCount).toBe(2)
    expect(await sendInParts(undefined, attachments)).toBe(whole.sentCount)
  })
})
