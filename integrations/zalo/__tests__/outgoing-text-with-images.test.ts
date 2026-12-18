import { beforeEach, describe, expect, test, vi } from "vitest"

const { mockSendMessageToZaloOA, mockUploadAttachment } = vi.hoisted(() => ({
  mockSendMessageToZaloOA: vi.fn(),
  mockUploadAttachment: vi.fn(),
}))

vi.mock("../src/api/message", () => ({
  sendMessageToZaloOA: mockSendMessageToZaloOA,
  uploadAttachment: mockUploadAttachment,
}))

vi.mock("../src/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))

const { sendMessage } = await import("../src/handlers/message/outgoing-message")

const ctx = { auth: { tokens: { accessToken: "tok" } } } as never
const contact = { id: "contact-1", sourceId: "zalo-uid-1" } as never

const image = (url: string) => ({
  fileType: "image",
  mimeType: "image/png",
  originPath: url,
  size: 10,
  url,
})

describe("zalo sendMessage with text and images", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockSendMessageToZaloOA.mockResolvedValue({
      error: 0,
      data: { message_id: "m-1" },
    })
    mockUploadAttachment.mockResolvedValue({
      data: { attachment_id: "att-1" },
    })
  })

  test("sends the text first, then each image as its own message", async () => {
    const result = await sendMessage({
      ctx,
      data: {
        contact,
        message: {
          id: "msg-1",
          contentType: "text",
          messageType: "outgoing",
          text: "hello",
          attachments: [image("https://cdn/a.png"), image("https://cdn/b.png")],
        },
      },
    } as never)

    expect(mockSendMessageToZaloOA).toHaveBeenCalledTimes(3)
    expect(mockSendMessageToZaloOA.mock.calls[0]?.[1]).toMatchObject({
      message: { text: "hello" },
    })
    expect(mockSendMessageToZaloOA.mock.calls[1]?.[1]).toMatchObject({
      message: { attachment: { type: "template" } },
    })
    expect(result).toMatchObject({ sentCount: 3 })
  })

  test("sends nothing when an image upload fails, so a retry can't repeat the text", async () => {
    mockUploadAttachment
      .mockResolvedValueOnce({ data: { attachment_id: "att-1" } })
      .mockRejectedValueOnce(new Error("upload failed"))

    await expect(
      sendMessage({
        ctx,
        data: {
          contact,
          message: {
            id: "msg-1",
            contentType: "text",
            messageType: "outgoing",
            text: "hello",
            attachments: [
              image("https://cdn/a.png"),
              image("https://cdn/b.png"),
            ],
          },
        },
      } as never),
    ).rejects.toBeDefined()

    expect(mockSendMessageToZaloOA).not.toHaveBeenCalled()
  })

  test("still sends images when there is no text", async () => {
    await sendMessage({
      ctx,
      data: {
        contact,
        message: {
          id: "msg-1",
          contentType: "text",
          messageType: "outgoing",
          attachments: [image("https://cdn/a.png")],
        },
      },
    } as never)

    expect(mockSendMessageToZaloOA).toHaveBeenCalledTimes(1)
  })
})

describe("zalo sendMessage with a GIF", () => {
  const gif = (url: string, name?: string) => ({
    fileType: "image",
    mimeType: "image/gif",
    originPath: url,
    size: 10,
    url,
    name,
  })

  beforeEach(() => {
    vi.clearAllMocks()
    mockSendMessageToZaloOA.mockResolvedValue({
      error: 0,
      data: { message_id: "m-1" },
    })
    mockUploadAttachment.mockResolvedValue({
      data: { attachment_id: "att-1", width: 320, height: 200 },
    })
  })

  const send = (attachment: ReturnType<typeof gif>) =>
    sendMessage({
      ctx,
      data: {
        contact,
        message: {
          id: "msg-1",
          contentType: "text",
          messageType: "outgoing",
          attachments: [attachment],
        },
      },
    } as never)

  test("uses the GIF upload and sends width and height so it stays animated", async () => {
    await send(gif("https://cdn/a.gif", "a.gif"))

    expect(mockUploadAttachment).toHaveBeenCalledWith(
      ctx.auth,
      "gif",
      "https://cdn/a.gif",
      "a.gif",
    )
    expect(mockSendMessageToZaloOA.mock.calls[0]?.[1]).toMatchObject({
      message: {
        attachment: {
          payload: {
            elements: [
              {
                media_type: "gif",
                attachment_id: "att-1",
                width: 320,
                height: 200,
              },
            ],
          },
        },
      },
    })
  })

  test("a JPEG still uses the image upload", async () => {
    await send({
      ...gif("https://cdn/a.jpg", "a.jpg"),
      mimeType: "image/jpeg",
    })

    expect(mockUploadAttachment).toHaveBeenCalledWith(
      ctx.auth,
      "image",
      "https://cdn/a.jpg",
      "a.jpg",
    )
    const sent = mockSendMessageToZaloOA.mock.calls[0]?.[1]
    expect(sent.message.attachment.payload.elements).toEqual([
      { media_type: "image", attachment_id: "att-1" },
    ])
  })

  test("a document is uploaded with its name", async () => {
    mockUploadAttachment.mockResolvedValue({ data: { token: "tok-1" } })

    await sendMessage({
      ctx,
      data: {
        contact,
        message: {
          id: "msg-1",
          contentType: "text",
          messageType: "outgoing",
          attachments: [
            {
              fileType: "file",
              mimeType: "application/pdf",
              originPath: "x",
              size: 1,
              url: "https://cdn/p.pdf",
              name: "price-list.pdf",
            },
          ],
        },
      },
    } as never)

    expect(mockUploadAttachment).toHaveBeenCalledWith(
      ctx.auth,
      "file",
      "https://cdn/p.pdf",
      "price-list.pdf",
    )
  })
})
