import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  sendTelegramAudio: vi.fn(),
  sendTelegramMessage: vi.fn(),
  sendTelegramPhoto: vi.fn(),
  sendTelegramVideo: vi.fn(),
  sendTelegramVideoNote: vi.fn(),
  sendTelegramVoice: vi.fn(),
  sendTelegramMediaGroup: vi.fn(),
  sendTelegramDocument: vi.fn(),
  sendChatAction: vi.fn(),
}))

vi.mock("../src/apis/bot", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/apis/bot")>()),
  ...mocks,
}))
vi.mock("../src/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))

const { sendFlowStep, sendMessage } = await import(
  "../src/handlers/message/outgoing-message"
)
const { conversationHandlers } = await import("../src/handlers/conversation")

const ctx = { auth: { secretText: "tok" } } as never
const botContact = { sourceId: "chat-1" }
const businessContact = {
  sourceId: "chat-1",
  sourceConversationId: "business:conn-1",
}

const flowStep = (
  step: Record<string, unknown>,
  contact: Record<string, unknown> = botContact,
) =>
  sendFlowStep({
    ctx,
    data: {
      contact,
      flowId: "flow-1",
      step: { id: "s1", mode: "url", buttons: [], ...step },
    },
  } as never)

const payloadOf = (mock: ReturnType<typeof vi.fn>, call = 0) =>
  mock.mock.calls[call]?.[1]

beforeEach(() => {
  vi.clearAllMocks()
  let id = 100
  for (const mock of Object.values(mocks)) {
    mock.mockImplementation(async () => id++)
  }
  mocks.sendTelegramMediaGroup.mockResolvedValue([1, 2])
})

describe("flow media captions", () => {
  test("an image step sends its caption on the photo", async () => {
    await flowStep({
      stepType: "sendImage",
      url: "https://x/a.png",
      caption: "Hi",
    })
    expect(payloadOf(mocks.sendTelegramPhoto)).toEqual({
      chat_id: "chat-1",
      photo: "https://x/a.png",
      caption: "Hi",
    })
  })

  test("a blank caption is not sent", async () => {
    await flowStep({
      stepType: "sendImage",
      url: "https://x/a.png",
      caption: " ",
    })
    expect(payloadOf(mocks.sendTelegramPhoto)).toEqual({
      chat_id: "chat-1",
      photo: "https://x/a.png",
    })
  })

  test("a caption grown past 1024 by variables is cut, not refused", async () => {
    await flowStep({
      stepType: "sendVideo",
      url: "https://x/a.mp4",
      caption: "a".repeat(1100),
    })
    expect(payloadOf(mocks.sendTelegramVideo).caption).toHaveLength(1024)
  })
})

describe("flow media notes", () => {
  test("an audio step with asNote goes out as a voice message", async () => {
    const result = await flowStep({
      stepType: "sendAudio",
      url: "https://x/a.ogg",
      asNote: true,
    })
    expect(mocks.sendTelegramAudio).not.toHaveBeenCalled()
    expect(payloadOf(mocks.sendTelegramVoice)).toEqual({
      chat_id: "chat-1",
      voice: "https://x/a.ogg",
    })
    expect(result.sentCount).toBe(1)
  })

  test("an audio step without asNote stays an audio file", async () => {
    await flowStep({ stepType: "sendAudio", url: "https://x/a.mp3" })
    expect(mocks.sendTelegramVoice).not.toHaveBeenCalled()
    expect(mocks.sendTelegramAudio).toHaveBeenCalledTimes(1)
  })

  test("a video note sends its caption as a text after it, with the buttons", async () => {
    const result = await sendFlowStep({
      ctx,
      data: {
        contact: botContact,
        flowId: "flow-1",
        step: {
          id: "s1",
          stepType: "sendVideo",
          mode: "url",
          url: "https://x/round.mp4",
          asNote: true,
          caption: "Watch this",
          buttons: [],
        },
        quickReplies: [{ id: "q1", label: "Yes", type: "flow" }],
      },
    } as never)
    expect(payloadOf(mocks.sendTelegramVideoNote)).toEqual({
      chat_id: "chat-1",
      video_note: "https://x/round.mp4",
    })
    expect(payloadOf(mocks.sendTelegramMessage)).toMatchObject({
      chat_id: "chat-1",
      text: "Watch this",
      reply_markup: { inline_keyboard: expect.any(Array) },
    })
    expect(mocks.sendTelegramVideo).not.toHaveBeenCalled()
    expect(result.sentCount).toBe(2)
  })

  test("a video note without a caption is one message", async () => {
    await flowStep({
      stepType: "sendVideo",
      url: "https://x/r.mp4",
      asNote: true,
    })
    expect(mocks.sendTelegramVideoNote).toHaveBeenCalledTimes(1)
    expect(mocks.sendTelegramMessage).not.toHaveBeenCalled()
  })
})

describe("inbox text with one image", () => {
  const send = (message: Record<string, unknown>, contact = botContact) =>
    sendMessage({
      ctx,
      data: {
        contact,
        message: { id: "m1", contentType: "text", ...message },
      },
    } as never)

  test("becomes one captioned photo", async () => {
    const result = await send({
      text: "Here it is",
      attachments: [
        { fileType: "image", mimeType: "image/png", url: "https://x/a.png" },
      ],
    })
    expect(mocks.sendTelegramMessage).not.toHaveBeenCalled()
    expect(payloadOf(mocks.sendTelegramPhoto)).toEqual({
      chat_id: "chat-1",
      photo: "https://x/a.png",
      caption: "Here it is",
    })
    expect(result).toEqual({ messageIds: ["100"], sentCount: 1 })
  })

  test("text too long for a caption still goes as text, then the photo", async () => {
    await send({
      text: "a".repeat(1025),
      attachments: [
        { fileType: "image", mimeType: "image/png", url: "https://x/a.png" },
      ],
    })
    expect(mocks.sendTelegramMessage).toHaveBeenCalledTimes(1)
    expect(payloadOf(mocks.sendTelegramPhoto)).toEqual({
      chat_id: "chat-1",
      photo: "https://x/a.png",
    })
  })

  test("text with two images stays text plus an album", async () => {
    await send({
      text: "Two",
      attachments: [
        { fileType: "image", mimeType: "image/png", url: "https://x/a.png" },
        { fileType: "image", mimeType: "image/png", url: "https://x/b.png" },
      ],
    })
    expect(mocks.sendTelegramMessage).toHaveBeenCalledTimes(1)
    expect(mocks.sendTelegramMediaGroup).toHaveBeenCalledTimes(1)
    expect(mocks.sendTelegramPhoto).not.toHaveBeenCalled()
  })
})

describe("business route on sends", () => {
  test("a flow step in a business chat passes the connection", async () => {
    await flowStep({ stepType: "sendText", text: "Hi" }, businessContact)
    expect(payloadOf(mocks.sendTelegramMessage)).toMatchObject({
      chat_id: "chat-1",
      business_connection_id: "conn-1",
    })
  })

  test("an inbox message in a business chat passes the connection", async () => {
    await sendMessage({
      ctx,
      data: {
        contact: businessContact,
        message: { id: "m1", contentType: "text", text: "Hi", attachments: [] },
      },
    } as never)
    expect(payloadOf(mocks.sendTelegramMessage)).toEqual({
      chat_id: "chat-1",
      text: "Hi",
      business_connection_id: "conn-1",
    })
  })

  test("typing in a business chat shows as the business account", async () => {
    await conversationHandlers.sendTyping({
      ctx,
      data: { contact: businessContact, typing: true },
    } as never)
    expect(payloadOf(mocks.sendChatAction)).toEqual({
      chat_id: "chat-1",
      action: "typing",
      business_connection_id: "conn-1",
    })
  })

  test("ids of messages sent in a business chat are scoped to the connection", async () => {
    const result = await flowStep(
      { stepType: "sendText", text: "Hi" },
      businessContact,
    )
    expect(result.messageIds).toEqual(["conn-1:100"])
  })

  test("a bot chat sends without a connection", async () => {
    await flowStep({ stepType: "sendText", text: "Hi" })
    expect(payloadOf(mocks.sendTelegramMessage)).not.toHaveProperty(
      "business_connection_id",
    )
  })
})
