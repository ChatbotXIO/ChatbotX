import { beforeEach, describe, expect, test, vi } from "vitest"

const { mockPost } = vi.hoisted(() => ({ mockPost: vi.fn() }))

vi.mock("../src/lib/http-client", () => ({
  createTelegramClient: () => ({ post: mockPost }),
}))

vi.mock("../src/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))

const {
  sendTelegramMessage,
  sendTelegramPhoto,
  sendTelegramVideo,
  sendTelegramVoice,
} = await import("../src/apis/bot")

const auth = { secretText: "tok" } as never

const telegramError = (description: string) => ({
  httpStatus: 400,
  errorBody: { error_code: 400, description },
})

const sentJson = (call: number) => mockPost.mock.calls[call][1].json

describe("telegram formatted sends", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockPost.mockResolvedValue({ result: { message_id: 7 } })
  })

  test("sends WhatsApp-style formatting as escaped HTML", async () => {
    const messageId = await sendTelegramMessage(auth, {
      chat_id: "chat-1",
      text: "Hi *Tom & Jerry*",
    })

    expect(messageId).toBe(7)
    expect(mockPost).toHaveBeenCalledTimes(1)
    expect(mockPost.mock.calls[0][0]).toBe("sendMessage")
    expect(sentJson(0)).toEqual({
      chat_id: "chat-1",
      text: "Hi <b>Tom &amp; Jerry</b>",
      parse_mode: "HTML",
    })
  })

  test("sends plain text exactly as written, with no parse mode", async () => {
    await sendTelegramMessage(auth, { chat_id: "chat-1", text: "a < b & c" })

    expect(sentJson(0)).toEqual({ chat_id: "chat-1", text: "a < b & c" })
    expect(sentJson(0).parse_mode).toBeUndefined()
  })

  test("formats a photo caption and leaves a missing caption alone", async () => {
    await sendTelegramPhoto(auth, {
      chat_id: "chat-1",
      photo: "https://example.com/a.png",
      caption: "_New_ <arrivals>",
    })
    await sendTelegramPhoto(auth, {
      chat_id: "chat-1",
      photo: "https://example.com/b.png",
    })

    expect(mockPost.mock.calls[0][0]).toBe("sendPhoto")
    expect(sentJson(0)).toEqual({
      chat_id: "chat-1",
      photo: "https://example.com/a.png",
      caption: "<i>New</i> &lt;arrivals&gt;",
      parse_mode: "HTML",
    })
    expect(sentJson(1)).toEqual({
      chat_id: "chat-1",
      photo: "https://example.com/b.png",
    })
  })

  test("formats the caption of every captioned media send", async () => {
    await sendTelegramVideo(auth, {
      chat_id: "chat-1",
      video: "https://example.com/a.mp4",
      caption: "*Watch* & share",
    })
    await sendTelegramVoice(auth, {
      chat_id: "chat-1",
      business_connection_id: "biz-1",
      voice: "https://example.com/a.ogg",
      caption: "_note_",
    })

    expect(mockPost.mock.calls[0][0]).toBe("sendVideo")
    expect(sentJson(0)).toEqual({
      chat_id: "chat-1",
      video: "https://example.com/a.mp4",
      caption: "<b>Watch</b> &amp; share",
      parse_mode: "HTML",
    })
    expect(mockPost.mock.calls[1][0]).toBe("sendVoice")
    expect(sentJson(1)).toEqual({
      chat_id: "chat-1",
      business_connection_id: "biz-1",
      voice: "https://example.com/a.ogg",
      caption: "<i>note</i>",
      parse_mode: "HTML",
    })
  })

  test("resends the original text unformatted when Telegram refuses the HTML", async () => {
    mockPost
      .mockRejectedValueOnce(
        telegramError("Bad Request: can't parse entities: unexpected tag"),
      )
      .mockResolvedValueOnce({ result: { message_id: 9 } })

    const messageId = await sendTelegramMessage(auth, {
      chat_id: "chat-1",
      text: "*bold*",
    })

    expect(messageId).toBe(9)
    expect(mockPost).toHaveBeenCalledTimes(2)
    expect(sentJson(1)).toEqual({ chat_id: "chat-1", text: "*bold*" })
  })

  test("does not resend on any other Telegram error", async () => {
    mockPost.mockRejectedValueOnce(
      telegramError("Forbidden: bot was blocked by the user"),
    )

    await expect(
      sendTelegramMessage(auth, { chat_id: "chat-1", text: "*bold*" }),
    ).rejects.toThrow("bot was blocked")
    expect(mockPost).toHaveBeenCalledTimes(1)
  })
})
