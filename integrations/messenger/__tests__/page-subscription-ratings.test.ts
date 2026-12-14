import { HttpResponse, http, server } from "@chatbotx.io/vitest-config/msw"
import { describe, expect, it, vi } from "vitest"
import {
  PAGE_SUBSCRIBE_SCOPES,
  subscribePageToAppWebhook,
} from "../src/apis/page"
import { DEFAULT_API_VERSION } from "../src/constants"
import { logger } from "../src/lib/logger"

const URL = `https://graph.facebook.com/${DEFAULT_API_VERSION}/me/subscribed_apps`
const MARKETING = "marketing_message_echoes"
const RATINGS = "ratings"

/** Records every POST; the first `refusals` of them are refused. */
const capture = (refusals: number, code = 100, status = 400) => {
  const bodies: string[][] = []
  server.use(
    http.post(URL, async ({ request }) => {
      const body = (await request.json()) as { subscribed_fields: string }
      bodies.push(body.subscribed_fields.split(","))
      if (bodies.length <= refusals) {
        return HttpResponse.json(
          { error: { message: "refused", code } },
          { status },
        )
      }
      return HttpResponse.json({ success: true })
    }),
  )
  return bodies
}

const subscribe = (includeRatings?: boolean) =>
  subscribePageToAppWebhook({ pageId: "p", accessToken: "t", includeRatings })

describe("ratings in the page subscription", () => {
  it("is requested by default, with marketing", async () => {
    const bodies = capture(0)
    await subscribe()
    expect(bodies).toHaveLength(1)
    expect(bodies[0]).toEqual(
      expect.arrayContaining([...PAGE_SUBSCRIBE_SCOPES, MARKETING, RATINGS]),
    )
  })

  it("a teardown that asks for no marketing fields asks for no ratings", async () => {
    const bodies = capture(0)
    await subscribePageToAppWebhook({
      pageId: "p",
      accessToken: "t",
      subscribedFields: "messages",
      includeMarketingMessages: false,
    })
    expect(bodies).toEqual([["messages"]])
  })

  it("asks for base, marketing and ratings first", async () => {
    const bodies = capture(0)
    await subscribe(true)
    expect(bodies).toHaveLength(1)
    expect(bodies[0]).toEqual(
      expect.arrayContaining([...PAGE_SUBSCRIBE_SCOPES, MARKETING, RATINGS]),
    )
  })

  it("falls back in order: marketing, then ratings, then the base set", async () => {
    const bodies = capture(3)
    await subscribe(true)

    expect(bodies).toHaveLength(4)
    expect(bodies[1]).toContain(MARKETING)
    expect(bodies[1]).not.toContain(RATINGS)
    expect(bodies[2]).toContain(RATINGS)
    expect(bodies[2]).not.toContain(MARKETING)
    expect(bodies[3]).toEqual([...PAGE_SUBSCRIBE_SCOPES])
  })

  it("a Page that refuses ratings keeps exactly today's subscription", async () => {
    const bodies = capture(1)
    await subscribe(true)

    expect(bodies[1]).toEqual(
      expect.arrayContaining([...PAGE_SUBSCRIBE_SCOPES, MARKETING]),
    )
    expect(bodies[1]).not.toContain(RATINGS)
  })

  it("logs each fallback with the dropped fields", async () => {
    capture(2)
    const warn = vi.spyOn(logger, "warn")
    await subscribe()
    const dropped = warn.mock.calls
      .map(([fields]) => fields as { event?: string; dropped?: string[] })
      .filter((fields) => fields.event === "pageSubscriptionFallback")
      .map((fields) => fields.dropped)
    expect(dropped[0]).toEqual([RATINGS])
    expect(dropped[1]).toEqual(
      expect.arrayContaining([MARKETING, "marketing_message_deliveries"]),
    )
    warn.mockRestore()
  })

  it("a refused last attempt throws", async () => {
    capture(10)
    await expect(subscribe(true)).rejects.toBeDefined()
  })

  it("drops optional fields the Page already holds when Meta refuses them", async () => {
    const bodies = capture(3)
    await subscribePageToAppWebhook({
      pageId: "p",
      accessToken: "t",
      subscribedFields: ["messages", "leadgen", MARKETING, RATINGS].join(","),
      includeMarketingMessages: true,
      includeRatings: true,
    })

    expect(bodies).toHaveLength(4)
    expect(bodies[3]).toEqual(["messages", "leadgen"])
    expect(bodies[2]).toEqual(["messages", "leadgen", RATINGS])
  })

  it.each([
    [4, 400],
    [17, 400],
    [32, 400],
    [613, 400],
  ])("rethrows Graph code %i (status %i) without a fallback POST", async (code, status) => {
    const bodies = capture(10, code, status)
    await expect(subscribe(true)).rejects.toMatchObject({ code })
    expect(bodies).toHaveLength(1)
  })

  it("steps down on a permission-range refusal (code 200)", async () => {
    const bodies = capture(1, 200)
    await subscribe(true)
    expect(bodies).toHaveLength(2)
  })
})
