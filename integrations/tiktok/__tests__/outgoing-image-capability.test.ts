import { beforeEach, describe, expect, test, vi } from "vitest"

const isImageSendAllowed = vi.fn()
const sendMessageApi = vi.fn()
const uploadAttachment = vi.fn()

vi.mock("../src/apis/capability", () => ({ isImageSendAllowed }))
vi.mock("../src/apis/message", () => ({ sendMessage: sendMessageApi }))
vi.mock("../src/apis/attachment", () => ({ uploadAttachment }))
vi.mock("../src/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))

const { sendMessage } = await import("../src/handlers/message/outgoing-message")

const ctx = {
  auth: { tokens: { accessToken: "tok" }, metadata: { openId: "biz-1" } },
} as never
const contact = {
  id: "c1",
  sourceConversationId: "conv-1",
  lastIncomingMessageAt: new Date(),
} as never

const image = {
  fileType: "image",
  mimeType: "image/png",
  originPath: "x",
  size: 10,
  url: "https://cdn/a.png",
  name: "a.png",
}

const send = (message: Record<string, unknown>) =>
  sendMessage({
    ctx,
    data: { contact, message: { id: "m1", ...message }, sendFrom: "api" },
  } as never)

beforeEach(() => {
  vi.clearAllMocks()
  sendMessageApi.mockResolvedValue("tt-msg")
  uploadAttachment.mockResolvedValue("media-1")
  isImageSendAllowed.mockResolvedValue(true)
})

describe("tiktok sendMessage image capability", () => {
  test("a conversation that takes images sends the image with its file name", async () => {
    const result = await send({ attachments: [image] })

    expect(isImageSendAllowed).toHaveBeenCalledWith("tok", "biz-1", "conv-1")
    expect(uploadAttachment).toHaveBeenCalledWith(
      "tok",
      "biz-1",
      "https://cdn/a.png",
      "a.png",
    )
    expect(result.sentCount).toBe(1)
  })

  test("a conversation without image support fails with a reason and sends nothing, the text included", async () => {
    isImageSendAllowed.mockResolvedValue(false)

    await expect(
      send({ text: "hi", attachments: [image] }),
    ).rejects.toMatchObject({
      message: "TikTok does not accept images in this conversation",
    })

    expect(sendMessageApi).not.toHaveBeenCalled()
    expect(uploadAttachment).not.toHaveBeenCalled()
  })

  test("a text-only message never asks for the capability", async () => {
    await send({ text: "hi" })

    expect(isImageSendAllowed).not.toHaveBeenCalled()
  })
})
