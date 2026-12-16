import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server"
import { NextRequest } from "next/server"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

vi.mock("@/lib/auth/auth", () => ({
  auth: { api: { getSession: vi.fn(async () => null) } },
}))
vi.mock("next/headers", () => ({ headers: vi.fn(async () => new Headers()) }))
vi.mock("./lib/log", () => ({ httpLogger: { info: vi.fn() } }))
vi.mock("@/lib/log", () => ({ httpLogger: { info: vi.fn() } }))

const { config, proxy } = await import("@/proxy")

const request = (path: string) =>
  new NextRequest(new URL(path, "http://builder.test"))

beforeEach(() => {
  vi.stubEnv("PORTAL_INTERNAL_URL", "http://portal:3201")
})

afterEach(() => {
  vi.unstubAllEnvs()
})

describe("proxy — billing portal forwarding", () => {
  test("an unauthenticated /portal/x is rewritten, not sent to sign-in", async () => {
    const response = await proxy(request("/portal/plans?x=1"))

    expect(response.status).toBe(200)
    expect(response.headers.get("x-middleware-rewrite")).toBe(
      "http://portal:3201/portal/plans?x=1",
    )
    expect(response.headers.get("location")).toBeNull()
  })

  test("/pricing with no portal configured falls through to next()", async () => {
    vi.stubEnv("PORTAL_INTERNAL_URL", "")
    vi.stubEnv("NODE_ENV", "production")

    const response = await proxy(request("/pricing"))

    expect(response.headers.get("x-middleware-next")).toBe("1")
    expect(response.headers.get("location")).toBeNull()
  })

  test("a malformed PORTAL_INTERNAL_URL is treated as unset, not thrown", async () => {
    vi.stubEnv("PORTAL_INTERNAL_URL", "not a url")

    const response = await proxy(request("/pricing"))

    expect(response.headers.get("x-middleware-next")).toBe("1")
  })
})

describe("proxy matcher", () => {
  test.each([
    "/portal/logo.svg",
    "/portal/plans",
    "/pricing",
  ])("reaches %s", (path) => {
    expect(unstable_doesMiddlewareMatch({ config, url: path })).toBe(true)
  })
})
