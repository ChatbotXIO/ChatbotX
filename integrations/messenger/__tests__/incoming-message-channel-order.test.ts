import { beforeEach, describe, expect, test, vi } from "vitest"

const mockGet = vi.hoisted(() => vi.fn())

vi.mock("../src/lib/http-client", () => ({
  facebookGraphClient: { get: mockGet },
  facebookAttachmentClient: { get: vi.fn(), post: vi.fn() },
}))

const { HTTPError, TimeoutError } = await import("ky")
const { receiveMessage } = await import(
  "../src/handlers/message/incoming-message"
)
const { logger } = await import("../src/lib/logger")

const WEBHOOK_TIMESTAMP = 1_765_000_000_000
const PAGE = "page-1"
const PSID = "psid-1"
const MID = "m_real_mid"
const SECRET_TOKEN = "secret-page-token"

type Delivery = "messaging" | "standby"

const receive = (
  message: Record<string, unknown>,
  options: { from?: "page" | "customer"; delivery?: Delivery } = {},
) => {
  const { from = "page", delivery = "messaging" } = options
  const item = {
    sender: { id: from === "page" ? PAGE : PSID },
    recipient: { id: from === "page" ? PSID : PAGE },
    timestamp: WEBHOOK_TIMESTAMP,
    message: { mid: MID, ...message },
  }
  return receiveMessage({
    ctx: {
      auth: {
        metadata: { pageId: PAGE, version: "v23.0" },
        tokens: { accessToken: SECRET_TOKEN },
      },
      uploader: { putObject: vi.fn() },
      storagePrefix: "test",
    } as never,
    data: {
      integrationType: "messenger",
      integrationIdentifier: PAGE,
      payload: {
        object: "page",
        entry: [
          {
            id: PAGE,
            time: 1,
            ...(delivery === "standby"
              ? { standby: [item] }
              : { messaging: [item] }),
          },
        ],
      },
    },
  })
}

// The real Business Suite webhook: only a titled fallback, delivered twice.
const realEcho = {
  is_echo: true,
  app_id: 263_902_037_430_900,
  attachments: [{ type: "fallback", title: "sp1 description" }],
}

const graphReply = (shares: unknown[]) => ({
  shares: { data: shares },
  id: MID,
})
const realShare = {
  name: "sp1 description",
  description: "$124.00 order",
  id: MID,
}

const graphError = (status: number, code?: number, message = "error") =>
  Object.assign(
    new HTTPError(
      new Response(null, { status }),
      new Request(`https://graph.facebook.com/v23.0/${MID}`),
      {} as never,
    ),
    { data: { error: { code, message } } },
  )

describe("Messenger Business Suite order echo", () => {
  beforeEach(() => {
    mockGet.mockReset()
    vi.restoreAllMocks()
  })

  test("recognizes the real payload as a channel order with empty text", async () => {
    mockGet.mockResolvedValue(graphReply([realShare]))

    const result = await receive(realEcho)

    expect(result.message).toMatchObject({
      sourceId: MID,
      messageType: "outgoing",
      text: undefined,
      contentAttributes: {
        type: "channel_order",
        title: "sp1 description",
        amountText: "$124.00",
      },
    })
    expect(result.channelOrder).toEqual({
      title: "sp1 description",
      amountText: "$124.00",
      // The webhook's own time: the order is that very message.
      createdAt: new Date(WEBHOOK_TIMESTAMP),
    })
    expect(result.echoOrigin).toBe("firstParty")
  })

  test("real sample 2 (VND, no name) has no title anywhere", async () => {
    mockGet.mockResolvedValue(
      graphReply([{ description: "₫111 order", id: MID }]),
    )

    const result = await receive(realEcho)

    expect(result.message?.contentAttributes).toEqual({
      type: "channel_order",
      amountText: "₫111",
    })
    expect(result.channelOrder).toMatchObject({ amountText: "₫111" })
    expect(result.channelOrder).not.toHaveProperty("title")
  })

  test("asks Graph in English for the shares edge only, with a 5 s timeout and the token in a header", async () => {
    mockGet.mockResolvedValue(graphReply([realShare]))

    await receive(realEcho)

    expect(mockGet).toHaveBeenCalledTimes(1)
    const [endpoint, options] = mockGet.mock.calls[0] as [
      string,
      {
        headers: Record<string, string>
        searchParams: Record<string, string>
        timeout: number
      },
    ]
    expect(endpoint).toBe(`v23.0/${MID}`)
    expect(options.searchParams).toEqual({
      locale: "en_US",
      fields: "shares.limit(10){description,id,link,name}",
    })
    expect(options.searchParams.fields).not.toContain("template")
    expect(options.timeout).toBe(5000)
    expect(options.headers.Authorization).toBe(`Bearer ${SECRET_TOKEN}`)
    expect(endpoint).not.toContain(SECRET_TOKEN)
  })

  test("a standby echo is looked up too and stays third-party", async () => {
    mockGet.mockResolvedValue(graphReply([realShare]))

    const result = await receive(realEcho, { delivery: "standby" })

    expect(result.channelOrder?.amountText).toBe("$124.00")
    expect(result.echoOrigin).toBe("thirdParty")
    expect(result.message?.contentAttributes).toMatchObject({
      type: "channel_order",
      threadControlEcho: true,
    })
  })

  test.each([
    ["a 429", graphError(429, 4, "(#4) rate limit")],
    ["a 500", graphError(500, 1, "An unknown error has occurred.")],
    ["a 503", graphError(503, 2, "(#2) Service temporarily unavailable")],
    ["a permission error", graphError(403, 200, "(#200) permission denied")],
    ["not found", graphError(404, 100, "Unsupported get request")],
    [
      "a timeout",
      new TimeoutError(new Request("https://graph.facebook.com/x")),
    ],
    ["an unexpected reply", "not-an-object"],
  ])("saves the titled unsupported message when Graph fails with %s", async (_label, failure) => {
    if (typeof failure === "string") {
      mockGet.mockResolvedValue(failure)
    } else {
      mockGet.mockRejectedValue(failure)
    }
    const warn = vi.spyOn(logger, "warn")

    const result = await receive(realEcho)

    expect(result.channelOrder).toBeNull()
    expect(result.message).toMatchObject({
      text: undefined,
      contentAttributes: {
        type: "unsupported_content",
        channelContentType: "fallback",
        title: "sp1 description",
      },
    })
    expect(warn).toHaveBeenCalled()
    expect(JSON.stringify(warn.mock.calls)).not.toContain(SECRET_TOKEN)
  })

  test.each([
    ["empty shares", graphReply([])],
    ["no shares edge", { id: MID }],
    [
      "a share with a link",
      graphReply([{ ...realShare, link: "https://example.com/o" }]),
    ],
    [
      "a share that is not an order",
      graphReply([{ name: "Summer sale", description: "Summer order" }]),
    ],
  ])("keeps the titled unsupported message for %s", async (_label, reply) => {
    mockGet.mockResolvedValue(reply)

    const result = await receive(realEcho)

    expect(result.channelOrder).toBeNull()
    expect(result.message?.contentAttributes).toMatchObject({
      type: "unsupported_content",
      title: "sp1 description",
    })
  })

  test.each([
    [
      "a url",
      {
        attachments: [
          { type: "fallback", title: "Link", url: "https://example.com/a" },
        ],
      },
    ],
    [
      "a payload",
      {
        attachments: [
          {
            type: "fallback",
            title: "Link",
            payload: { url: "https://x.y/a" },
          },
        ],
      },
    ],
    ["text", { text: "hello", attachments: [{ type: "fallback" }] }],
    [
      "a second attachment",
      { attachments: [{ type: "fallback" }, { type: "fallback" }] },
    ],
    ["no attachment", {}],
  ])("makes no Graph call for an echo fallback with %s", async (_label, extra) => {
    await receive({ is_echo: true, app_id: 263_902_037_430_900, ...extra })

    expect(mockGet).not.toHaveBeenCalled()
  })

  test("makes no Graph call for a fallback the customer sent", async () => {
    const result = await receive(
      { attachments: [{ type: "fallback", title: "sp1 description" }] },
      { from: "customer" },
    )

    expect(mockGet).not.toHaveBeenCalled()
    expect(result.channelOrder).toBeNull()
    expect(result.message).toMatchObject({
      messageType: "incoming",
      contentAttributes: {
        type: "unsupported_content",
        title: "sp1 description",
      },
    })
  })
})
