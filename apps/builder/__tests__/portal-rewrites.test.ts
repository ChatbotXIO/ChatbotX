import { afterEach, describe, expect, test, vi } from "vitest"
import {
  portalInternalUrl,
  portalRewrites,
  resolvePortalDestination,
} from "@/lib/portal-rewrites"

const PORTAL = "http://portal:3201"

afterEach(() => {
  vi.unstubAllEnvs()
})

describe("portal rewrites", () => {
  test("lists the billing paths, with pricing and checkout under the basePath", () => {
    expect(
      portalRewrites(PORTAL).map((r) => [r.source, r.destination]),
    ).toEqual([
      ["/portal/:path*", `${PORTAL}/portal/:path*`],
      ["/pricing", `${PORTAL}/portal/pricing`],
      ["/checkout/:path*", `${PORTAL}/portal/checkout/:path*`],
      ["/api/checkout/:path*", `${PORTAL}/portal/api/checkout/:path*`],
      ["/api/top-ups/:path*", `${PORTAL}/portal/api/top-ups/:path*`],
      ["/api/billing/webhook", `${PORTAL}/portal/api/billing/webhook`],
      [
        "/api/billing/custom/:path*",
        `${PORTAL}/portal/api/billing/custom/:path*`,
      ],
      ["/api/reseller/:path*", `${PORTAL}/portal/api/reseller/:path*`],
    ])
  })

  test.each([
    ["/portal", "/portal"],
    ["/portal/_next/static/a.js", "/portal/_next/static/a.js"],
    ["/pricing", "/portal/pricing"],
    ["/checkout/success", "/portal/checkout/success"],
    ["/api/billing/webhook", "/portal/api/billing/webhook"],
    ["/api/billing/custom/orders", "/portal/api/billing/custom/orders"],
    ["/api/reseller/v1/plans", "/portal/api/reseller/v1/plans"],
  ])("forwards %s", (pathname, target) => {
    expect(resolvePortalDestination(pathname, PORTAL)).toBe(
      `${PORTAL}${target}`,
    )
  })

  test.each([
    "/",
    "/portals",
    "/pricing-guide",
    "/api/billing/webhook-logs",
    "/api/licenses/refresh",
    "/api/resellers",
    "/api/contacts",
  ])("leaves %s to the builder", (pathname) => {
    expect(resolvePortalDestination(pathname, PORTAL)).toBeNull()
  })

  test("forwards nothing in production without PORTAL_INTERNAL_URL", () => {
    vi.stubEnv("NODE_ENV", "production")
    vi.stubEnv("PORTAL_INTERNAL_URL", "")

    expect(portalInternalUrl()).toBeUndefined()
  })

  test("reads PORTAL_INTERNAL_URL at call time, without a trailing slash", () => {
    vi.stubEnv("NODE_ENV", "production")
    vi.stubEnv("PORTAL_INTERNAL_URL", `${PORTAL}/`)

    expect(portalInternalUrl()).toBe(PORTAL)
  })
})
