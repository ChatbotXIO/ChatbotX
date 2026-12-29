// @vitest-environment node

import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  findByPublicId: vi.fn(),
  storeGoogleLead: vi.fn(),
  checkApiRateLimit: vi.fn(),
}))
vi.mock("@chatbotx.io/database/repositories/ads-lead/webhook-endpoint", () => ({
  adsLeadWebhookEndpointRepository: {
    findByPublicId: mocks.findByPublicId,
  },
}))
vi.mock("@chatbotx.io/business/ads-lead/google-intake", () => ({
  storeGoogleLead: mocks.storeGoogleLead,
}))
vi.mock("@/lib/rate-limit/api-rate-limit", () => ({
  checkApiRateLimit: mocks.checkApiRateLimit,
}))
vi.mock("@chatbotx.io/database/client", () => ({
  toLoggableDatabaseError: (error: unknown) => error,
}))
vi.mock("@/features/inbound-webhooks/lib/handle-inbound-request", () => ({
  readBodyWithLimit: async (request: Request, maxBytes: number) => {
    const text = await request.text()
    return text.length > maxBytes ? null : text
  },
}))
vi.mock("@/lib/log", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}))

import { hashEndpointKey } from "@chatbotx.io/business/ads-lead/webhook-endpoint-key"
import { handleGoogleLeadRequest } from "../src/features/ads/lib/handle-google-lead-request"

const PUBLIC_ID = "a".repeat(43)
const KEY = "the-key-the-seller-pasted"

const post = (body: string) =>
  new Request("https://app.test/integrations/ads-leads/google/x", {
    method: "POST",
    body,
  })
const lead = (key = KEY) =>
  JSON.stringify({
    lead_id: "l1",
    google_key: key,
    form_id: 7,
    user_column_data: [
      { column_id: "EMAIL", string_value: "pii@example.test" },
    ],
  })
const run = (body: string, publicId = PUBLIC_ID) =>
  handleGoogleLeadRequest({ publicId, request: post(body) })

describe("google lead webhook request", () => {
  beforeEach(async () => {
    vi.clearAllMocks()
    mocks.checkApiRateLimit.mockResolvedValue({ limited: false, retryAfter: 3 })
    mocks.storeGoogleLead.mockResolvedValue(undefined)
    mocks.findByPublicId.mockResolvedValue({
      id: "11",
      workspaceId: "22",
      adAccountId: "33",
      publicId: PUBLIC_ID,
      keyHash: await hashEndpointKey(KEY),
      previousKeys: [],
    })
  })

  test("a delivery with the right key is stored and answered 200 with an empty object", async () => {
    const response = await run(lead())
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({})
    expect(mocks.storeGoogleLead).toHaveBeenCalledTimes(1)
    // The workspace and the account come from the address row, never from the body.
    expect(mocks.storeGoogleLead.mock.calls[0]?.[0].endpoint).toMatchObject({
      workspaceId: "22",
      adAccountId: "33",
    })
  })

  test("a wrong key is a 4xx that stores nothing and echoes nothing", async () => {
    const response = await run(lead("another-key"))
    expect(response.status).toBe(403)
    const text = await response.text()
    expect(text).not.toContain("another-key")
    expect(text).not.toContain("pii@example.test")
    expect(mocks.storeGoogleLead).not.toHaveBeenCalled()
  })

  test("an unreadable body is a 4xx that does not echo the input", async () => {
    const response = await run("{ pii@example.test")
    expect(response.status).toBe(400)
    expect(await response.text()).not.toContain("pii@example.test")
    expect(mocks.storeGoogleLead).not.toHaveBeenCalled()
  })

  test("an unknown or malformed address is a 404 before the body is read", async () => {
    mocks.findByPublicId.mockResolvedValue(undefined)
    expect((await run(lead())).status).toBe(404)
    expect((await run(lead(), "short")).status).toBe(404)
    expect(mocks.storeGoogleLead).not.toHaveBeenCalled()
  })

  test("a body over the size limit is refused", async () => {
    const response = await run(`{"pad":"${"x".repeat(300 * 1024)}"}`)
    expect(response.status).toBe(413)
    expect(mocks.findByPublicId).not.toHaveBeenCalled()
  })

  test("a failing storage answers 5xx so Google delivers again, without the cause", async () => {
    mocks.storeGoogleLead.mockRejectedValue(
      new Error("db down: pii@example.test"),
    )
    const response = await run(lead())
    expect(response.status).toBe(503)
    expect(await response.text()).not.toContain("pii@example.test")
  })

  test("an address deleted while the delivery was in flight is a 404", async () => {
    const { adsLeadException } = await import(
      "@chatbotx.io/business/ads-lead/errors"
    )
    mocks.storeGoogleLead.mockRejectedValue(
      adsLeadException("endpointNotFound"),
    )
    expect((await run(lead())).status).toBe(404)
  })

  test("a shared address that is over the pre-auth limit is told to come back with a 5xx, never a 429", async () => {
    mocks.checkApiRateLimit.mockResolvedValue({ limited: true, retryAfter: 4 })
    const response = await run(lead())
    expect(response.status).toBe(503)
    expect(response.headers.get("Retry-After")).toBe("4")
    expect(mocks.storeGoogleLead).not.toHaveBeenCalled()
  })

  test("too many refused deliveries are throttled with a 429, but a flood of good ones is told to retry with a 5xx", async () => {
    mocks.checkApiRateLimit.mockImplementation(({ scope }: { scope: string }) =>
      Promise.resolve({
        limited: scope === "ads-lead-endpoint-rejected-rate-limit",
        retryAfter: 3,
      }),
    )
    expect((await run(lead("wrong"))).status).toBe(429)

    mocks.checkApiRateLimit.mockImplementation(({ scope }: { scope: string }) =>
      Promise.resolve({
        limited: scope === "ads-lead-endpoint-rate-limit",
        retryAfter: 3,
      }),
    )
    const busy = await run(lead())
    expect(busy.status).toBe(503)
    expect(busy.headers.get("Retry-After")).toBe("3")
    expect(mocks.storeGoogleLead).not.toHaveBeenCalled()
  })
})
