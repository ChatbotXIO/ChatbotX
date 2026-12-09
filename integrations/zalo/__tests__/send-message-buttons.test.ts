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

const textMessage = (text: string) => ({
  id: "msg-1",
  contentType: "text",
  messageType: "outgoing",
  text,
})

const bookingButton = {
  id: "btn-1",
  label: "Book now",
  buttonType: "url" as const,
  url: "https://app.example.com/booking/picker?token=abc",
  messengerExtensions: true,
}

describe("zalo sendMessage with buttons", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockSendMessageToZaloOA.mockResolvedValue({
      error: 0,
      data: { message_id: "m-1" },
    })
  })

  test("sends a booking link button as an open-url template button on the text", async () => {
    await sendMessage({
      ctx,
      data: {
        contact,
        message: textMessage("Pick a time"),
        quickReplies: [bookingButton],
      },
    } as never)

    expect(mockSendMessageToZaloOA).toHaveBeenCalledTimes(1)
    expect(mockSendMessageToZaloOA.mock.calls[0]?.[1]).toEqual({
      recipient: { user_id: "zalo-uid-1" },
      message: {
        text: "Pick a time",
        attachment: {
          type: "template",
          payload: {
            buttons: [
              {
                type: "oa.open.url",
                title: "Book now",
                payload: { url: bookingButton.url },
              },
            ],
          },
        },
      },
    })
  })

  test("keeps a plain text message without an attachment", async () => {
    await sendMessage({
      ctx,
      data: { contact, message: textMessage("hello") },
    } as never)

    expect(mockSendMessageToZaloOA.mock.calls[0]?.[1]).toEqual({
      recipient: { user_id: "zalo-uid-1" },
      message: { text: "hello" },
    })
  })

  test("keeps at most five buttons", async () => {
    const buttons = Array.from({ length: 7 }, (_, index) => ({
      ...bookingButton,
      id: `btn-${index}`,
      label: `B${index}`,
    }))
    await sendMessage({
      ctx,
      data: {
        contact,
        message: textMessage("Pick"),
        quickReplies: buttons,
      },
    } as never)

    const sent = mockSendMessageToZaloOA.mock.calls[0]?.[1]
    expect(sent.message.attachment.payload.buttons).toHaveLength(5)
  })
})
