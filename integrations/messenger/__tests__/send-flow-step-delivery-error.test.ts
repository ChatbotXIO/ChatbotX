import { DeliveryAcceptance, deliveryAcceptanceOf } from "@chatbotx.io/sdk"
import { beforeEach, describe, expect, test, vi } from "vitest"

const { mockSendPageMessage, mockSendPrivateReplyMessage } = vi.hoisted(() => ({
  mockSendPageMessage: vi.fn(),
  mockSendPrivateReplyMessage: vi.fn(),
}))

vi.mock("../src/apis/message", () => ({ sendMessage: mockSendPageMessage }))
vi.mock("../src/apis/comment", () => ({
  sendPrivateReplyMessage: mockSendPrivateReplyMessage,
}))
vi.mock("../src/apis/page", () => ({
  ensureMessengerWhitelistedDomain: vi.fn(),
}))
vi.mock("../src/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))

const { sendFlowStep } = await import(
  "../src/handlers/message/outgoing-message"
)
const { MessengerAPIException } = await import("../src/exception")

const ctx = {
  auth: {
    tokens: { accessToken: "tok" },
    version: "v20.0",
    metadata: { pageId: "page-1" },
  },
  platform: { appUrl: "https://app.example.test" },
  integrationDetail: { personaId: undefined },
} as never

const contact = {
  id: "contact-1",
  sourceId: "psid-1",
  lastIncomingMessageAt: new Date(Date.now() - 60 * 60 * 1000),
} as never

// 11 cards chunked by 10: two Facebook messages for one step.
const twoMessageStep = {
  id: "step-1",
  nodeId: "node-1",
  stepType: "sendCarousel",
  cards: Array.from({ length: 11 }, (_, i) => ({
    title: `Card ${i}`,
    buttons: [],
  })),
}

const rejection = (status: number) =>
  new MessengerAPIException("rejected", status, 100, null, "OAuthException")

const run = () =>
  sendFlowStep({
    ctx,
    data: {
      contact,
      commentAnchor: { commentId: "comment-1", replyChannel: "private" },
      step: twoMessageStep,
    },
  } as never).catch((error: unknown) => error)

describe("messenger sendFlowStep delivery error on the anchored send", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test("a rejection of the anchored message proves nothing was accepted", async () => {
    mockSendPrivateReplyMessage.mockRejectedValueOnce(rejection(400))
    expect(deliveryAcceptanceOf(await run())).toBe(DeliveryAcceptance.none)
  })

  test("a failure of the follow-up after the anchored message was accepted is partial", async () => {
    mockSendPrivateReplyMessage.mockResolvedValueOnce({ message_id: "m_1" })
    mockSendPageMessage.mockRejectedValueOnce(rejection(400))
    const error = await run()
    expect(deliveryAcceptanceOf(error)).toBe(DeliveryAcceptance.partial)
    expect(error).toMatchObject({ acceptedCount: 1 })
  })

  test("a server error on the anchored message is unknown", async () => {
    mockSendPrivateReplyMessage.mockRejectedValueOnce(rejection(503))
    expect(deliveryAcceptanceOf(await run())).toBe(DeliveryAcceptance.unknown)
  })

  test("a template first step outside the 24-hour window is refused before any call: none", async () => {
    const error = await sendFlowStep({
      ctx,
      data: {
        contact: {
          id: "contact-1",
          sourceId: "psid-1",
          lastIncomingMessageAt: new Date("2020-01-01T00:00:00.000Z"),
        },
        commentAnchor: { commentId: "comment-1", replyChannel: "private" },
        step: {
          id: "step-1",
          nodeId: "node-1",
          stepType: "sendMessengerTemplateMessage",
        },
      },
    } as never).catch((e: unknown) => e)

    expect(deliveryAcceptanceOf(error)).toBe(DeliveryAcceptance.none)
    expect(mockSendPageMessage).not.toHaveBeenCalled()
    expect(mockSendPrivateReplyMessage).not.toHaveBeenCalled()
  })
})
