// @vitest-environment node

import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  recordOpened: vi.fn(),
  isLimitedByIp: vi.fn(async () => false),
  isLimitedByLink: vi.fn(async () => false),
  error: vi.fn(),
}))

class FakeChatbotXException extends Error {
  httpStatusCode: number
  constructor(message: string, httpStatusCode: number) {
    super(message)
    this.httpStatusCode = httpStatusCode
  }
}

vi.mock("@chatbotx.io/business/errors", () => ({
  ChatbotXException: FakeChatbotXException,
}))
vi.mock("@chatbotx.io/business/connect-link-bundle", () => ({
  connectLinkBundleService: { recordOpened: mocks.recordOpened },
}))
vi.mock("@/features/connect-links/lib/bundle-rate-limit", async (original) => ({
  ...(await original<
    typeof import("../src/features/connect-links/lib/bundle-rate-limit")
  >()),
  isLimitedByIp: mocks.isLimitedByIp,
  isLimitedByLink: mocks.isLimitedByLink,
}))
vi.mock("@/lib/log", () => ({ logger: { error: mocks.error } }))

const { POST } = await import("../src/app/connect-link/opened/route")

const TOKEN = `cbx_clb_${"b".repeat(43)}`

const post = (body: unknown = { token: TOKEN }) =>
  POST(
    new Request("https://app.example/connect-link/opened", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
  )

beforeEach(() => {
  vi.clearAllMocks()
  mocks.isLimitedByIp.mockResolvedValue(false)
  mocks.isLimitedByLink.mockResolvedValue(false)
  mocks.recordOpened.mockResolvedValue(undefined)
})

describe("POST /connect-link/opened", () => {
  test("records the open and answers 204 with no-store", async () => {
    const response = await post()
    expect(response.status).toBe(204)
    expect(response.headers.get("Cache-Control")).toBe("no-store")
    expect(mocks.recordOpened).toHaveBeenCalledWith(TOKEN)
  })

  test("an address over its limit gets 429 before the body is read or any lookup", async () => {
    mocks.isLimitedByIp.mockResolvedValue(true)

    const response = await post()

    expect(response.status).toBe(429)
    expect(response.headers.get("Cache-Control")).toBe("no-store")
    expect(mocks.isLimitedByLink).not.toHaveBeenCalled()
    expect(mocks.recordOpened).not.toHaveBeenCalled()
  })

  test("a link over its limit gets 429 before any lookup", async () => {
    mocks.isLimitedByLink.mockResolvedValue(true)

    expect((await post()).status).toBe(429)
    expect(mocks.recordOpened).not.toHaveBeenCalled()
  })

  test.each([
    ["not JSON", "nope"],
    ["a token of the wrong shape", { token: "cbx_cl_x" }],
    ["no token", {}],
  ])("%s is a 400 that costs no link limit and no lookup", async (_n, body) => {
    const response = await post(body)
    expect(response.status).toBe(400)
    expect(response.headers.get("Cache-Control")).toBe("no-store")
    expect(mocks.isLimitedByLink).not.toHaveBeenCalled()
    expect(mocks.recordOpened).not.toHaveBeenCalled()
  })

  test("an expired, turned-off or unknown link is a 410", async () => {
    mocks.recordOpened.mockRejectedValue(new FakeChatbotXException("gone", 410))
    const response = await post()
    expect(response.status).toBe(410)
    expect(response.headers.get("Cache-Control")).toBe("no-store")
  })

  test("an unexpected failure is a 500 and the token is never logged", async () => {
    mocks.recordOpened.mockRejectedValue(new Error("db down"))

    const response = await post()

    expect(response.status).toBe(500)
    expect(response.headers.get("Cache-Control")).toBe("no-store")
    expect(JSON.stringify(mocks.error.mock.calls)).not.toContain(TOKEN)
  })
})
