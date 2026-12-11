import { DeliveryAcceptance, deliveryAcceptanceOf } from "@chatbotx.io/sdk"
import { beforeEach, describe, expect, test, vi } from "vitest"

const { mockSendInstagramMessage, mockSendPrivateReplyMessage } = vi.hoisted(
  () => ({
    mockSendInstagramMessage: vi.fn(),
    mockSendPrivateReplyMessage: vi.fn(),
  }),
)

vi.mock("../src/apis/message", () => ({
  sendMessage: mockSendInstagramMessage,
}))
vi.mock("../src/apis/comment", () => ({
  sendPrivateReplyMessage: mockSendPrivateReplyMessage,
}))
vi.mock("../src/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))

const { sendFlowStep } = await import(
  "../src/handlers/message/outgoing-message"
)
const { InstagramAPIException } = await import("../src/exception")

const ctx = {
  auth: {
    tokens: { accessToken: "tok" },
    metadata: { igId: "ig-1", version: "v23.0" },
  },
} as never

const contact = {
  id: "contact-1",
  sourceId: "igsid-1",
  lastIncomingMessageAt: new Date(Date.now() - 60 * 60 * 1000),
} as never

// 11 cards chunked by 10: two Instagram messages for one step.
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
  new InstagramAPIException("rejected", status, 100, null, "OAuthException")

const run = () =>
  sendFlowStep({
    ctx,
    data: {
      contact,
      commentAnchor: { commentId: "comment-1", replyChannel: "private" },
      step: twoMessageStep,
    },
  } as never).catch((error: unknown) => error)

describe("instagram-facebook sendFlowStep delivery error on the anchored send", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test("a rejection of the anchored message proves nothing was accepted", async () => {
    mockSendPrivateReplyMessage.mockRejectedValueOnce(rejection(400))
    expect(deliveryAcceptanceOf(await run())).toBe(DeliveryAcceptance.none)
  })

  test("a failure of the follow-up after the anchored message was accepted is partial", async () => {
    mockSendPrivateReplyMessage.mockResolvedValueOnce({ message_id: "m_1" })
    mockSendInstagramMessage.mockRejectedValueOnce(rejection(400))
    const error = await run()
    expect(deliveryAcceptanceOf(error)).toBe(DeliveryAcceptance.partial)
    expect(error).toMatchObject({ acceptedCount: 1 })
    expect(mockSendInstagramMessage).toHaveBeenCalledTimes(1)
  })

  test("a server error on the anchored message is unknown", async () => {
    mockSendPrivateReplyMessage.mockRejectedValueOnce(rejection(503))
    expect(deliveryAcceptanceOf(await run())).toBe(DeliveryAcceptance.unknown)
  })
})
