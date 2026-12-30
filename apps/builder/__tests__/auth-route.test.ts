// @vitest-environment node

import { ChatbotXException } from "@chatbotx.io/business/errors"
import { beforeEach, describe, expect, test, vi } from "vitest"
import { GET, POST } from "@/app/api/auth/[...all]/route"

const PLATFORM_HOST = "app.example.com"
const RESELLER_HOST = "chat.acme.com"

const {
  defaultHandler,
  hasLicenseFeature,
  mockGetMcpAuthForHost,
  mockGetSocialAuthForTenant,
  mockResolveOAuthStateCallbackURL,
  mockResolveRelayTarget,
  mockResolveTenantByDomain,
  mockResolveTenantFromOAuthState,
  socialHandler,
  warnIfGenericOAuthUnlicensed,
  assertApiNotRateLimited,
  getGuestClientIp,
} = vi.hoisted(() => ({
  defaultHandler: vi.fn(() => new Response("default")),
  hasLicenseFeature: vi.fn(),
  mockGetMcpAuthForHost: vi.fn(),
  mockGetSocialAuthForTenant: vi.fn(),
  mockResolveOAuthStateCallbackURL: vi.fn(),
  mockResolveRelayTarget: vi.fn(),
  mockResolveTenantByDomain: vi.fn(),
  mockResolveTenantFromOAuthState: vi.fn(),
  socialHandler: vi.fn(() => new Response("social")),
  warnIfGenericOAuthUnlicensed: vi.fn(),
  assertApiNotRateLimited: vi.fn(),
  getGuestClientIp: vi.fn(() => "203.0.113.9"),
}))

// `isGenericOAuthPath`'s real logic is covered directly in
// `packages/auth/__tests__/generic-oauth-path.test.ts` (importing from the
// package avoids pulling the heavy `@chatbotx.io/auth/server` module graph —
// better-auth, drizzle, business — into this route test). This mock mirrors
// that real implementation's two branches (the `/callback/oidc` suffix, or a
// shared social path selecting the `oidc` provider); a drift between the two
// is caught by that dedicated test.
const { isSharedSocialPath } = vi.hoisted(() => ({
  isSharedSocialPath: (pathname: string) =>
    ["/sign-in/social", "/sign-up/social", "/link-social"].some((suffix) =>
      pathname.endsWith(suffix),
    ),
}))

vi.mock("@chatbotx.io/auth/server", () => ({
  isGenericOAuthPath: (pathname: string, provider?: string) =>
    pathname.endsWith("/callback/oidc") ||
    (isSharedSocialPath(pathname) && provider === "oidc"),
  isSharedSocialPath,
  SOCIAL_PROVIDERS: ["google", "facebook"] as const,
  warnIfGenericOAuthUnlicensed,
}))

vi.mock("@chatbotx.io/auth/mobile-discover", () => ({
  isMobileDiscoverAvailable: () => false,
}))

vi.mock("@chatbotx.io/auth/tenant", () => ({
  resolveOAuthStateCallbackURL: mockResolveOAuthStateCallbackURL,
  resolveTenantByDomain: mockResolveTenantByDomain,
  resolveTenantFromOAuthState: mockResolveTenantFromOAuthState,
  // Run the body immediately — tenant binding is exercised elsewhere.
  withTenant: (_tenantId: string, fn: () => unknown) => fn(),
}))

vi.mock("@chatbotx.io/utils", () => ({
  // The route uses the public URL for host comparison; in tests the request
  // URL already carries the public host.
  getPublicOriginFromRequest: (request: Request) => new URL(request.url).origin,
  getPublicUrlFromRequest: (request: Request) => new URL(request.url),
}))

vi.mock("@chatbotx.io/business", () => ({ hasLicenseFeature }))

vi.mock("@/lib/auth/auth", () => ({
  auth: { handler: defaultHandler },
}))

vi.mock("@chatbotx.io/database/schema", () => ({ ROOT_TENANT_ID: "1" }))

vi.mock("@/lib/auth/auth-instances", () => ({
  getMcpAuthForHost: mockGetMcpAuthForHost,
  getSocialAuthForTenant: mockGetSocialAuthForTenant,
}))

vi.mock("@/lib/oauth-referer", () => ({
  resolveRelayTarget: mockResolveRelayTarget,
}))

// Redirect re-homing is exercised in auth-redirect.test.ts; here it is a
// pass-through so routing/relay assertions stay isolated.
vi.mock("@/lib/auth-redirect", () => ({
  rewriteAuthRedirectToPublicHost: (_request: Request, response: Response) =>
    response,
}))

vi.mock("@/lib/rate-limit/api-rate-limit", () => ({
  assertApiNotRateLimited,
}))
vi.mock("@/lib/rate-limit/guest-rate-limit", () => ({
  getGuestClientIp,
}))

async function loadRoute() {
  return await import("@/app/api/auth/[...all]/route")
}

beforeEach(() => {
  vi.clearAllMocks()
  hasLicenseFeature.mockResolvedValue(true)
  assertApiNotRateLimited.mockResolvedValue(undefined)
  mockGetSocialAuthForTenant.mockResolvedValue({ handler: socialHandler })
  mockResolveTenantByDomain.mockResolvedValue("1")
  mockGetMcpAuthForHost.mockResolvedValue(null)
})

describe("auth route — MCP OAuth instance per host", () => {
  const mcpHandler = vi.fn(() => new Response("mcp-host"))

  test("a reseller domain serves /oauth2/* from its own instance", async () => {
    mockResolveTenantByDomain.mockResolvedValue("42")
    mockGetMcpAuthForHost.mockResolvedValue({ handler: mcpHandler })

    const response = await GET(
      new Request(`https://${RESELLER_HOST}/api/auth/oauth2/authorize`, {
        headers: { "x-domain": RESELLER_HOST },
      }),
    )

    expect(await response.text()).toBe("mcp-host")
    expect(mockGetMcpAuthForHost).toHaveBeenCalledWith(
      `https://${RESELLER_HOST}`,
      "42",
    )
    expect(defaultHandler).not.toHaveBeenCalled()
  })

  test("the platform host keeps the default instance", async () => {
    const response = await GET(
      new Request(`https://${PLATFORM_HOST}/api/auth/oauth2/authorize`, {
        headers: { "x-domain": PLATFORM_HOST },
      }),
    )

    expect(await response.text()).toBe("default")
    expect(mockGetMcpAuthForHost).not.toHaveBeenCalled()
  })

  test("a sign-in carrying oauth_query on a reseller domain uses its instance", async () => {
    mockResolveTenantByDomain.mockResolvedValue("42")
    mockGetMcpAuthForHost.mockResolvedValue({ handler: mcpHandler })

    const response = await POST(
      new Request(`https://${RESELLER_HOST}/api/auth/sign-in/email`, {
        body: JSON.stringify({ oauth_query: "client_id=c&sig=s" }),
        headers: {
          "content-type": "application/json",
          "x-domain": RESELLER_HOST,
        },
        method: "POST",
      }),
    )

    expect(await response.text()).toBe("mcp-host")
    expect(defaultHandler).not.toHaveBeenCalled()
  })

  test("a sign-in without oauth_query keeps the default instance", async () => {
    mockResolveTenantByDomain.mockResolvedValue("42")

    await POST(
      new Request(`https://${RESELLER_HOST}/api/auth/sign-in/email`, {
        body: JSON.stringify({ email: "a@b.c" }),
        headers: {
          "content-type": "application/json",
          "x-domain": RESELLER_HOST,
        },
        method: "POST",
      }),
    )

    expect(mockGetMcpAuthForHost).not.toHaveBeenCalled()
    expect(defaultHandler).toHaveBeenCalled()
  })

  test("non-OAuth paths on a reseller domain use the default instance", async () => {
    mockResolveTenantByDomain.mockResolvedValue("42")

    await GET(
      new Request(`https://${RESELLER_HOST}/api/auth/get-session`, {
        headers: { "x-domain": RESELLER_HOST },
      }),
    )

    expect(mockGetMcpAuthForHost).not.toHaveBeenCalled()
    expect(defaultHandler).toHaveBeenCalled()
  })
})

describe("auth route — white-label relay", () => {
  test("relays the social callback from the platform host to the originating domain", async () => {
    mockResolveTenantFromOAuthState.mockResolvedValue("42")
    mockResolveOAuthStateCallbackURL.mockResolvedValue(
      `https://${RESELLER_HOST}/welcome`,
    )
    const relayTarget = `https://${RESELLER_HOST}/api/auth/callback/google?code=abc&state=xyz`
    mockResolveRelayTarget.mockResolvedValue(relayTarget)

    const response = await GET(
      new Request(
        `https://${PLATFORM_HOST}/api/auth/callback/google?code=abc&state=xyz`,
      ),
    )

    expect(response.status).toBe(302)
    expect(response.headers.get("location")).toBe(relayTarget)
    expect(socialHandler).not.toHaveBeenCalled()
    expect(defaultHandler).not.toHaveBeenCalled()
  })

  test("on the originating host the callback falls through to the per-provider instance", async () => {
    mockResolveTenantFromOAuthState.mockResolvedValue("42")
    mockResolveOAuthStateCallbackURL.mockResolvedValue(
      `https://${RESELLER_HOST}/welcome`,
    )
    // Re-entry on the reseller host → no relay.
    mockResolveRelayTarget.mockResolvedValue(null)

    const response = await GET(
      new Request(
        `https://${RESELLER_HOST}/api/auth/callback/google?code=abc&state=xyz`,
      ),
    )

    expect(mockGetSocialAuthForTenant).toHaveBeenCalledWith("42", "google")
    expect(socialHandler).toHaveBeenCalledTimes(1)
    expect(await response.text()).toBe("social")
  })

  test("a non-social route uses the default auth instance and never relays", async () => {
    mockResolveTenantByDomain.mockResolvedValue("1")

    const response = await POST(
      new Request(`https://${RESELLER_HOST}/api/auth/get-session`, {
        method: "POST",
        headers: { "x-domain": RESELLER_HOST },
      }),
    )

    expect(mockResolveRelayTarget).not.toHaveBeenCalled()
    expect(mockGetSocialAuthForTenant).not.toHaveBeenCalled()
    expect(defaultHandler).toHaveBeenCalledTimes(1)
    expect(await response.text()).toBe("default")
  })
})

describe("auth route — generic OAuth enterprise gate (real isGenericOAuthPath matcher)", () => {
  const genericOAuthPaths = [
    "/api/auth/sign-in/social?provider=oidc",
    "/api/auth/sign-up/social?provider=oidc",
    "/api/auth/link-social?provider=oidc",
    "/api/auth/callback/oidc",
  ]

  const callGenericOAuthPath = async (path: string) => {
    const isSocialPath = path.includes("social")
    const request = new Request(`https://${PLATFORM_HOST}${path}`, {
      ...(isSocialPath && {
        body: JSON.stringify({ provider: "oidc" }),
        headers: { "Content-Type": "application/json" },
        method: "POST",
      }),
    })
    return await (isSocialPath ? POST(request) : GET(request))
  }

  for (const path of genericOAuthPaths) {
    test(`returns 404 for ${path} when the license does not grant sso`, async () => {
      hasLicenseFeature.mockResolvedValue(false)

      const response = await callGenericOAuthPath(path)

      expect(response.status).toBe(404)
      expect(defaultHandler).not.toHaveBeenCalled()
      expect(warnIfGenericOAuthUnlicensed).toHaveBeenCalledWith(false)
    })

    test(`reaches the default handler for ${path} when the license grants sso`, async () => {
      hasLicenseFeature.mockResolvedValue(true)

      const response = await callGenericOAuthPath(path)

      expect(response.status).not.toBe(404)
      expect(defaultHandler).toHaveBeenCalledTimes(1)
      expect(warnIfGenericOAuthUnlicensed).toHaveBeenCalledWith(true)
      expect(await response.text()).toBe("default")
    })
  }

  test("email/password sign-in is never gated on sso", async () => {
    hasLicenseFeature.mockResolvedValue(false)

    const response = await POST(
      new Request(`https://${PLATFORM_HOST}/api/auth/sign-in/email`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: "admin@example.com", password: "x" }),
      }),
    )

    expect(response.status).not.toBe(404)
    expect(defaultHandler).toHaveBeenCalledTimes(1)
    expect(hasLicenseFeature).not.toHaveBeenCalled()
  })

  test("a path containing but not matching the generic OAuth segments is never gated", async () => {
    hasLicenseFeature.mockResolvedValue(false)

    const response = await GET(
      new Request(`https://${PLATFORM_HOST}/api/auth/get-session`),
    )

    expect(response.status).not.toBe(404)
    expect(defaultHandler).toHaveBeenCalledTimes(1)
  })
})

describe("auth route — MCP consent", () => {
  test.each([
    "consent",
    "delete-consent",
    "delete-client",
  ])("rejects direct HTTP oauth2/%s requests", async (endpoint) => {
    const { POST } = await loadRoute()

    expect(
      (
        await POST(
          new Request(`https://${PLATFORM_HOST}/api/auth/oauth2/${endpoint}`, {
            method: "POST",
          }),
        )
      ).status,
    ).toBe(404)
    expect(defaultHandler).not.toHaveBeenCalled()
  })
})
describe("auth route — MCP browser responses", () => {
  test("adds CORS headers to the MCP token response", async () => {
    mockResolveTenantByDomain.mockResolvedValue("1")
    const { POST } = await loadRoute()

    const response = await POST(
      new Request(`https://${PLATFORM_HOST}/api/auth/oauth2/token`, {
        method: "POST",
      }),
    )

    expect(response.headers.get("access-control-allow-origin")).toBe("*")
    expect(response.headers.get("access-control-allow-methods")).toBe(
      "GET,POST,OPTIONS",
    )
    expect(response.headers.get("access-control-allow-headers")).toBe(
      "Content-Type, Authorization, mcp-protocol-version",
    )
  })

  test("adds CORS and Retry-After to a rate-limited client registration", async () => {
    mockResolveTenantByDomain.mockResolvedValue("1")
    assertApiNotRateLimited.mockRejectedValue(
      new ChatbotXException(
        "Too many requests. Retry after 7s.",
        "tooManyRequests",
        429,
      ),
    )
    const { POST } = await loadRoute()

    const response = await POST(
      new Request(`https://${PLATFORM_HOST}/api/auth/oauth2/register`, {
        method: "POST",
      }),
    )

    expect(response.status).toBe(429)
    expect(response.headers.get("access-control-allow-origin")).toBe("*")
    expect(response.headers.get("retry-after")).toBe("7")
    await expect(response.json()).resolves.toEqual({
      error: "Too many requests. Retry after 7s.",
    })
  })
})
