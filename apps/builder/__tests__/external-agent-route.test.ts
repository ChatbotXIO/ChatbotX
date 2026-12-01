// @vitest-environment node
import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  findActiveByToken: vi.fn(),
  listProducts: vi.fn(),
  getProduct: vi.fn(),
  getStore: vi.fn(),
  checkApiRateLimit: vi.fn(),
  getGuestClientIp: vi.fn(),
  loggerWarn: vi.fn(),
  loggerError: vi.fn(),
}))

vi.mock("@chatbotx.io/business", () => ({
  externalAgentConnectorService: { findActiveByToken: mocks.findActiveByToken },
  externalAgentCatalogService: {
    listProducts: mocks.listProducts,
    getProduct: mocks.getProduct,
    getStore: mocks.getStore,
  },
}))
vi.mock("@/lib/rate-limit/api-rate-limit", () => ({
  checkApiRateLimit: mocks.checkApiRateLimit,
}))
vi.mock("@/lib/rate-limit/guest-rate-limit", () => ({
  getGuestClientIp: mocks.getGuestClientIp,
  UNKNOWN_CLIENT_IP: "unknown",
}))
vi.mock("@/lib/log", () => ({
  logger: { warn: mocks.loggerWarn, error: mocks.loggerError },
}))

const { ChatbotXException } = await import("@chatbotx.io/business/errors")
const productsRoute = await import(
  "../src/app/api/external-agent/v1/products/route"
)
const productRoute = await import(
  "../src/app/api/external-agent/v1/products/[productId]/route"
)
const storeRoute = await import("../src/app/api/external-agent/v1/store/route")

const TOKEN = `cbx_agt_${"a".repeat(43)}`
const CONNECTOR = {
  id: "c-1",
  workspaceId: "ws-1",
  status: "active",
  dataScopes: ["catalog"],
}
const BASE = "https://app.test/api/external-agent/v1"

const call = (
  path: string,
  headers: Record<string, string> = { authorization: `Bearer ${TOKEN}` },
) => new Request(`${BASE}${path}`, { headers })

const search = (query = "?q=shoes", headers?: Record<string, string>) =>
  productsRoute.GET(call(`/products${query}`, headers))
const detail = (productId = "123", headers?: Record<string, string>) =>
  productRoute.GET(call(`/products/${productId}`, headers), {
    params: Promise.resolve({ productId }),
  })
const store = (headers?: Record<string, string>) =>
  storeRoute.GET(call("/store", headers))

const errorOf = async (response: Response) =>
  ((await response.json()) as { error: { code: string } }).error.code

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getGuestClientIp.mockReturnValue("1.2.3.4")
  mocks.checkApiRateLimit.mockResolvedValue({ limited: false, retryAfter: 4 })
  mocks.findActiveByToken.mockResolvedValue(CONNECTOR)
  mocks.listProducts.mockResolvedValue({ products: [{ id: "1" }] })
  mocks.getProduct.mockResolvedValue({ id: "123" })
  mocks.getStore.mockResolvedValue({ name: "Shop" })
})

describe("serving a call", () => {
  test("search returns the catalog projection, no-store, and passes validated params", async () => {
    const response = await search("?q=%20shoes%20&limit=3")

    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(await response.json()).toEqual({ products: [{ id: "1" }] })
    expect(mocks.listProducts).toHaveBeenCalledWith({
      connector: CONNECTOR,
      keyword: "shoes",
      limit: 3,
    })
  })

  test("search without a limit leaves it to the service default", async () => {
    await search("?q=shoes")
    expect(mocks.listProducts).toHaveBeenCalledWith({
      connector: CONNECTOR,
      keyword: "shoes",
      limit: undefined,
    })
  })

  test("product detail and store are served the same way", async () => {
    const product = await detail("123")
    const shop = await store()

    expect(product.status).toBe(200)
    expect(product.headers.get("cache-control")).toBe("no-store")
    expect(await product.json()).toEqual({ id: "123" })
    expect(mocks.getProduct).toHaveBeenCalledWith({
      connector: CONNECTOR,
      productId: "123",
    })
    expect(shop.status).toBe(200)
    expect(await shop.json()).toEqual({ name: "Shop" })
  })

  test("the token is looked up fresh on every call (no cache)", async () => {
    await store()
    await store()
    expect(mocks.findActiveByToken).toHaveBeenCalledTimes(2)
    expect(mocks.findActiveByToken).toHaveBeenCalledWith(TOKEN)
  })
})

describe("authentication", () => {
  test.each([
    ["missing header", {}],
    ["wrong scheme", { authorization: `Basic ${TOKEN}` }],
    ["wrong prefix", { authorization: `Bearer iwh_${"a".repeat(43)}` }],
    ["too short", { authorization: `Bearer cbx_agt_${"a".repeat(42)}` }],
    ["too long", { authorization: `Bearer cbx_agt_${"a".repeat(44)}` }],
    ["bad characters", { authorization: `Bearer cbx_agt_${"a".repeat(42)}!` }],
  ])("%s answers 401 without touching the database", async (_name, headers) => {
    const response = await store(headers)

    expect(response.status).toBe(401)
    expect(response.headers.get("www-authenticate")).toBe("Bearer")
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(await errorOf(response)).toBe("UNAUTHORIZED")
    expect(mocks.findActiveByToken).not.toHaveBeenCalled()
    expect(mocks.checkApiRateLimit).not.toHaveBeenCalled()
  })

  test("an unknown, revoked or non-active connector is the same 401", async () => {
    // findActiveByToken returns null for all three: the lookup is by token hash
    // and status, with no cache, so a revoke is effective on the next call.
    mocks.findActiveByToken.mockResolvedValue(null)
    const response = await store()

    expect(response.status).toBe(401)
    expect(await response.json()).toEqual({
      error: {
        code: "UNAUTHORIZED",
        message: "A valid access token is required",
      },
    })
    expect(mocks.getStore).not.toHaveBeenCalled()
  })

  test("a revoke takes effect on the very next call", async () => {
    expect((await store()).status).toBe(200)
    mocks.findActiveByToken.mockResolvedValue(null)
    expect((await store()).status).toBe(401)
  })
})

describe("business errors", () => {
  test.each([
    ["externalAgentScopeMissing", 403, "FORBIDDEN"],
    ["externalAgentWorkspaceFrozen", 403, "FORBIDDEN"],
    ["notFound", 404, "NOT_FOUND"],
  ])("%s maps to %i", async (code, status, publicCode) => {
    mocks.getStore.mockRejectedValue(
      new ChatbotXException("internal", code, 418),
    )
    const response = await store()

    expect(response.status).toBe(status)
    expect(await errorOf(response)).toBe(publicCode)
  })

  test("a product of another workspace is a 404", async () => {
    mocks.getProduct.mockRejectedValue(
      new ChatbotXException("Product not found", "notFound", 404),
    )
    const response = await detail("999")

    expect(response.status).toBe(404)
    expect(mocks.getProduct).toHaveBeenCalledWith({
      connector: CONNECTOR,
      productId: "999",
    })
  })

  test("an unexpected error is a generic 500 that does not echo the error", async () => {
    mocks.getStore.mockRejectedValue(new Error(`boom ${TOKEN}`))
    const response = await store()
    const text = await response.text()

    expect(response.status).toBe(500)
    expect(JSON.parse(text)).toEqual({
      error: { code: "SYSTEM_ERROR", message: "Please retry" },
    })
    expect(text).not.toContain(TOKEN)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(mocks.loggerError).toHaveBeenCalledTimes(1)
    expect(mocks.loggerError.mock.calls[0]?.[0]).toEqual({
      err: expect.any(Error),
    })
  })

  test("the logger never receives the token, header or request URL", async () => {
    mocks.getStore.mockRejectedValue(new Error("boom"))
    await store()
    await search("?q=shoes")

    const calls = [
      ...mocks.loggerError.mock.calls,
      ...mocks.loggerWarn.mock.calls,
    ]
    expect(calls.length).toBeGreaterThan(0)
    const serialized = JSON.stringify(calls, (_key, value) =>
      value instanceof Error
        ? { name: value.name, message: value.message }
        : value,
    )
    expect(serialized).toContain("boom")
    for (const secret of [TOKEN, "authorization", "Bearer", BASE]) {
      expect(serialized).not.toContain(secret)
    }
  })
})

describe("parameter validation", () => {
  test.each([
    ["missing q", "?limit=3"],
    ["empty q", "?q="],
    ["blank q", "?q=%20%20"],
    ["q too long", `?q=${"a".repeat(101)}`],
    ["limit zero", "?q=a&limit=0"],
    ["limit above 10", "?q=a&limit=11"],
    ["limit not an integer", "?q=a&limit=1.5"],
    ["limit text", "?q=a&limit=abc"],
    ["negative limit", "?q=a&limit=-1"],
  ])("search with %s is a 400", async (_name, query) => {
    const response = await search(query)

    expect(response.status).toBe(400)
    expect(await errorOf(response)).toBe("INVALID_REQUEST")
    expect(mocks.listProducts).not.toHaveBeenCalled()
  })

  test.each([
    ["letters", "abc"],
    ["negative", "-1"],
    ["decimal", "1.5"],
    ["too many digits", "1".repeat(19)],
    ["sql-ish", "1%20OR%201=1"],
  ])("product id with %s is a 400 before any lookup", async (_name, id) => {
    const response = await detail(id)

    expect(response.status).toBe(400)
    expect(mocks.getProduct).not.toHaveBeenCalled()
  })

  test("limit at the bounds 1 and 10 is accepted", async () => {
    expect((await search("?q=a&limit=1")).status).toBe(200)
    expect((await search("?q=a&limit=10")).status).toBe(200)
  })

  test("validation runs only after authentication", async () => {
    mocks.findActiveByToken.mockResolvedValue(null)
    const response = await search("?limit=abc")
    expect(response.status).toBe(401)
  })
})

describe("rate limits", () => {
  test("the pre-auth limit is per client IP and runs before the lookup", async () => {
    mocks.checkApiRateLimit.mockResolvedValue({ limited: true, retryAfter: 7 })
    const response = await store()

    expect(response.status).toBe(429)
    expect(response.headers.get("retry-after")).toBe("7")
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(await errorOf(response)).toBe("RATE_LIMITED")
    expect(mocks.checkApiRateLimit).toHaveBeenCalledWith(
      expect.objectContaining({
        scope: "external-agent-preauth",
        key: "1.2.3.4",
      }),
    )
    expect(mocks.findActiveByToken).not.toHaveBeenCalled()
  })

  test("callers with no identifiable IP share a larger bucket", async () => {
    mocks.getGuestClientIp.mockReturnValue("unknown")
    await store()
    expect(mocks.checkApiRateLimit).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        scope: "external-agent-preauth",
        key: "unknown",
        limit: 3000,
      }),
    )

    vi.clearAllMocks()
    mocks.checkApiRateLimit.mockResolvedValue({ limited: false, retryAfter: 4 })
    mocks.findActiveByToken.mockResolvedValue(CONNECTOR)
    mocks.getStore.mockResolvedValue({})
    mocks.getGuestClientIp.mockReturnValue("1.2.3.4")
    await store()
    expect(mocks.checkApiRateLimit).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        scope: "external-agent-preauth",
        key: "1.2.3.4",
        limit: 1000,
      }),
    )
  })

  test("the per-connector limit answers 429 with Retry-After and skips the service", async () => {
    mocks.checkApiRateLimit
      .mockResolvedValueOnce({ limited: false, retryAfter: 4 })
      .mockResolvedValueOnce({ limited: true, retryAfter: 3 })
    const response = await store()

    expect(response.status).toBe(429)
    expect(response.headers.get("retry-after")).toBe("3")
    expect(mocks.checkApiRateLimit).toHaveBeenLastCalledWith(
      expect.objectContaining({ scope: "external-agent", key: "c-1" }),
    )
    expect(mocks.getStore).not.toHaveBeenCalled()
  })
})
