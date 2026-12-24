import { beforeEach, describe, expect, test, vi } from "vitest"

const { mockPostSignedEnvelope } = vi.hoisted(() => ({
  mockPostSignedEnvelope: vi.fn(),
}))

vi.mock("../src/lib/delivery", () => ({
  postSignedEnvelope: mockPostSignedEnvelope,
}))

const { handleMessageStatus, sendFlowStep } = await import(
  "../src/handlers/message/outgoing-message"
)
const { sendTyping } = await import("../src/handlers/conversation")

const ctx = {
  auth: {
    callbackUrl: "https://example.com/callback",
    signingSecret: "secret",
  },
} as never

const contact = { id: "contact-1", sourceId: "source-1" } as never

describe("api sendFlowStep — sendMultipleImages", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockPostSignedEnvelope.mockResolvedValue({ messageId: "m_1" })
  })

  test("maps every image into contentAttributes.attachments instead of degrading to text", async () => {
    const result = await sendFlowStep({
      ctx,
      data: {
        contact,
        quickReplies: [],
        step: {
          id: "step-1",
          nodeId: "node-1",
          stepType: "sendMultipleImages",
          images: [
            { id: "img-1", mode: "url", url: "https://example.com/a.png" },
            { id: "img-2", mode: "url", url: "https://example.com/b.png" },
            { id: "img-3", mode: "url", url: "https://example.com/c.png" },
          ],
        },
      },
    } as never)

    expect(mockPostSignedEnvelope).toHaveBeenCalledTimes(1)
    const [{ envelope }] = mockPostSignedEnvelope.mock.calls[0]
    expect(envelope.message.text).toBeNull()
    expect(envelope.message.contentAttributes).toEqual({
      attachments: [
        { url: "https://example.com/a.png", fileType: "image" },
        { url: "https://example.com/b.png", fileType: "image" },
        { url: "https://example.com/c.png", fileType: "image" },
      ],
    })
    expect(result).toEqual({ messageIds: ["m_1"], sentCount: 1 })
  })

  test("rejects an unsupported card instead of degrading it to an empty message", async () => {
    await expect(
      sendFlowStep({
        ctx,
        data: {
          contact,
          quickReplies: [],
          step: {
            id: "step-card-1",
            nodeId: "node-1",
            stepType: "sendCard",
            buttons: [],
            title: "Unsupported card",
          },
        },
      } as never),
    ).rejects.toThrow("Unsupported API flow step: sendCard")

    expect(mockPostSignedEnvelope).not.toHaveBeenCalled()
  })
})

describe("api sendTyping", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockPostSignedEnvelope.mockResolvedValue({ messageId: "m_1" })
  })

  test("adds seconds to the typing envelope when given", async () => {
    const result = await sendTyping({
      ctx,
      data: { contact, typing: true, seconds: 30 },
    } as never)

    expect(result).toEqual({ shown: true })
    expect(mockPostSignedEnvelope.mock.calls[0]?.[0].envelope).toMatchObject({
      event: "typing",
      typing: true,
      seconds: 30,
    })
  })

  test("shows nothing without a callbackUrl", async () => {
    const result = await sendTyping({
      ctx: { auth: { signingSecret: "secret" } },
      data: { contact, typing: true },
    } as never)

    expect(result).toEqual({ shown: false })
    expect(mockPostSignedEnvelope).not.toHaveBeenCalled()
  })
})

describe("api handleMessageStatus", () => {
  const run = (payload: unknown) =>
    handleMessageStatus({ ctx, data: { payload } } as never)

  test("keys the status by the callback's message id and the contact it was sent to", async () => {
    await expect(
      run({
        messageId: "m_1",
        contact: { sourceId: "source-1" },
        status: "read",
      }),
    ).resolves.toMatchObject({
      message: { sourceId: "m_1" },
      contact: { sourceId: "source-1" },
    })
  })

  test("rejects a status that names no contact instead of resolving an empty identity", () => {
    expect(() => run({ messageId: "m_1", status: "read" })).toThrow()
  })
})
