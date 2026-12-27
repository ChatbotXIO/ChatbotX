import { ChannelError, DeliveryAcceptance } from "@chatbotx.io/sdk"
import { beforeEach, describe, expect, test, vi } from "vitest"

const { mockPostWithHeaders } = vi.hoisted(() => ({
  mockPostWithHeaders: vi.fn(),
}))

vi.mock("../src/lib/http-client", () => {
  const client = { postWithHeaders: mockPostWithHeaders }
  return {
    instagramBusinessClient: client,
    getInstagramGraphClient: () => client,
    getInstagramAccountNode: () => "me",
  }
})

vi.mock("../src/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))

const { sendFlowStep, sendMessage } = await import(
  "../src/handlers/message/outgoing-message"
)
const { InstagramAPIException } = await import("../src/exception")

const ctx = {
  auth: {
    tokens: { accessToken: "tok" },
    version: "v20.0",
    metadata: { pageId: "page-1", loginType: "business" },
  },
  integrationDetail: { personaId: undefined },
} as never
const contact = {
  id: "contact-1",
  sourceId: "igsid-1",
  lastIncomingMessageAt: new Date(Date.now() - 60 * 60 * 1000),
} as never

const bucHeaders = (callCount: number, regainMinutes?: number) =>
  new Headers({
    "x-business-use-case-usage": JSON.stringify({
      "1": [
        {
          call_count: callCount,
          ...(regainMinutes && {
            estimated_time_to_regain_access: regainMinutes,
          }),
        },
      ],
    }),
  })

const answer = (headers: Headers, id = "m_1") => ({
  data: { recipient_id: "igsid-1", message_id: id },
  headers,
})

// 11 cards chunked by 10: two provider messages for one step.
const twoMessageStep = {
  id: "step-1",
  nodeId: "node-1",
  stepType: "sendCarousel",
  cards: Array.from({ length: 11 }, (_, i) => ({
    title: `Card ${i}`,
    buttons: [],
  })),
}

const sendTextMessage = () =>
  sendMessage({
    ctx,
    data: {
      contact,
      message: { id: "msg-1", contentType: "text", text: "hi" },
    },
  } as never)

describe("instagram send results carry the budget reading of the response", () => {
  beforeEach(() => {
    vi.resetAllMocks()
  })

  test("a response without quota headers leaves the result shape unchanged", async () => {
    mockPostWithHeaders.mockResolvedValue(answer(new Headers()))

    const result = await sendTextMessage()

    expect(result).toEqual({ messageIds: ["m_1"], sentCount: 1 })
    expect("rateUsage" in result).toBe(false)
  })

  test("a success reads the highest bucket figure and the regain estimate", async () => {
    mockPostWithHeaders.mockResolvedValue(
      answer(
        new Headers({
          "x-business-use-case-usage": JSON.stringify({
            "1": [{ call_count: 20 }],
            "2": [{ total_time: 64, estimated_time_to_regain_access: 2 }],
          }),
        }),
      ),
    )

    expect(await sendTextMessage()).toEqual({
      messageIds: ["m_1"],
      sentCount: 1,
      rateUsage: { usagePercent: 64, regainAfterMs: 120_000 },
    })
  })

  test("a flow step reports its reading too", async () => {
    mockPostWithHeaders.mockResolvedValue(answer(bucHeaders(55)))

    const result = await sendFlowStep({
      ctx,
      data: {
        contact,
        flowId: "flow-1",
        step: {
          id: "s",
          nodeId: "n",
          stepType: "sendText",
          text: "hi",
          buttons: [],
        },
      },
    } as never)

    expect(result.rateUsage).toEqual({ usagePercent: 55, regainAfterMs: null })
  })

  test("a failed call carries the reading of the error response", async () => {
    mockPostWithHeaders.mockRejectedValue(
      new InstagramAPIException(
        "Rate limited",
        429,
        4,
        null,
        "OAuthException",
        {
          response: { headers: bucHeaders(100, 3) },
        },
      ),
    )

    const error = await sendTextMessage().catch((e: unknown) => e)

    expect(error).toBeInstanceOf(ChannelError)
    expect((error as ChannelError).rateUsage).toEqual({
      usagePercent: 100,
      regainAfterMs: 180_000,
    })
  })

  test("a failure after a part was accepted reports the failed response's reading only", async () => {
    mockPostWithHeaders
      .mockResolvedValueOnce(answer(bucHeaders(90), "m_1"))
      .mockRejectedValueOnce(
        new InstagramAPIException(
          "Rate limited",
          429,
          4,
          null,
          "OAuthException",
          {
            response: { headers: bucHeaders(40) },
          },
        ),
      )

    const error = await sendFlowStep({
      ctx,
      data: {
        contact,
        flowId: "flow-1",
        step: twoMessageStep,
      },
    } as never).catch((e: unknown) => e)

    expect(error).toBeInstanceOf(ChannelError)
    expect((error as { acceptance: string }).acceptance).toBe(
      DeliveryAcceptance.partial,
    )
    expect((error as ChannelError).rateUsage).toEqual({
      usagePercent: 40,
      regainAfterMs: null,
    })
  })

  test("a failure with no response (timeout) carries no reading", async () => {
    mockPostWithHeaders.mockRejectedValue(new Error("timeout"))

    const error = await sendTextMessage().catch((e: unknown) => e)

    expect(error).toBeInstanceOf(ChannelError)
    expect((error as ChannelError).rateUsage).toBeUndefined()
  })
})
