import { memoryAdapter } from "better-auth/adapters/memory"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

/**
 * The real better-auth instance `createAuth` builds, driven over HTTP. Only the
 * database (memory adapter in place of drizzle) and the business services are
 * stand-ins. Every sign-up gate is open, so a refused anonymous sign-in can
 * only mean the endpoint does not exist. Do not mock `better-auth/plugins`.
 */
const { store } = vi.hoisted(() => ({
  store: {
    user: [] as Record<string, unknown>[],
    account: [] as Record<string, unknown>[],
    session: [] as Record<string, unknown>[],
    verification: [] as Record<string, unknown>[],
    oauthResource: [] as Record<string, unknown>[],
    oauthClientResource: [] as Record<string, unknown>[],
  },
}))

vi.mock("better-auth/adapters/drizzle", () => ({
  drizzleAdapter: () => memoryAdapter(store),
}))
vi.mock("better-auth/next-js", () => ({
  nextCookies: () => ({ id: "next-cookies" }),
}))
vi.mock("@chatbotx.io/database/client", () => ({ db: {} }))
vi.mock("@chatbotx.io/business/custom-domain", () => ({
  customDomainService: { listActiveDomains: vi.fn().mockResolvedValue([]) },
}))
vi.mock("@chatbotx.io/business/account-api-token", () => ({}))
vi.mock("@chatbotx.io/business/device-token", () => ({}))
vi.mock("@chatbotx.io/business/invitation", () => ({}))
vi.mock("@chatbotx.io/business/mobile-auth", () => ({}))
vi.mock("@chatbotx.io/business/platform-credential", () => ({}))
vi.mock("@chatbotx.io/business/platform/settings", () => ({
  resolveTenantSettingsByDomain: vi.fn().mockResolvedValue({ name: "Brand" }),
}))
vi.mock("@chatbotx.io/business/platform/smtp", () => ({
  resolvePlatformSmtpTransport: vi.fn().mockResolvedValue(null),
}))
vi.mock("@chatbotx.io/business/user", () => ({
  userService: { findById: async () => undefined },
}))
vi.mock("@chatbotx.io/business/user-quota", () => ({
  isTenantSignupPlanReady: async () => true,
  reserveSubAccountSlot: async () => ({ ok: true }),
}))
vi.mock("@chatbotx.io/business/quota-enforcement", () => ({}))
vi.mock("@chatbotx.io/business/tenant", () => ({
  tenantService: { isSignUpDisabled: async () => false },
}))
vi.mock("@chatbotx.io/business/workspace", () => ({}))
vi.mock("../src/tenant-owner-email", () => ({
  assertNotTenantOwnerEmail: async () => undefined,
}))
vi.mock("../src/tenant-context", () => ({
  getTenantId: () => "1",
  isProvisionedByOwner: () => false,
  resolveTenantOwnerId: async () => null,
}))
vi.mock("@chatbotx.io/mail", () => ({
  sendMagicLink: vi.fn(),
  sendResetPassword: vi.fn(),
  sendSignUpVerification: vi.fn(),
}))

const APP_URL = "https://app.example.com"

describe("anonymous sign-in", () => {
  beforeEach(() => {
    for (const rows of Object.values(store)) {
      rows.length = 0
    }
    vi.stubEnv("SKIP_ENV_CHECK", "true")
    vi.stubEnv("AUTH_DISABLE_SIGNUP", "false")
    vi.stubEnv("NEXT_PUBLIC_BUILDER_URL", APP_URL)
    vi.stubEnv("NEXT_PUBLIC_BROKER_URL", "https://broker.example.com")
    vi.stubEnv("BETTER_AUTH_SECRET", "test-secret-test-secret-test-secret")
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  const setup = async () => {
    const { createAuth } = await import("../src/server")
    const auth = createAuth({})
    const post = (path: string, body: Record<string, unknown>) =>
      auth.handler(
        new Request(`${APP_URL}/api/auth${path}`, {
          method: "POST",
          headers: { "content-type": "application/json", origin: APP_URL },
          body: JSON.stringify(body),
        }),
      )
    return { auth, post }
  }

  test("the endpoint is gone and creates no user or session", async () => {
    const { auth, post } = await setup()

    const health = await auth.handler(new Request(`${APP_URL}/api/auth/ok`))
    expect(health.status).toBe(200)

    const response = await post("/sign-in/anonymous", {})

    expect(response.status).toBe(404)
    expect(response.headers.get("set-cookie")).toBeNull()
    expect(store.user).toEqual([])
    expect(store.session).toEqual([])
  })

  test("the same instance still signs up a normal user", async () => {
    const { post } = await setup()

    const response = await post("/sign-up/email", {
      email: "new@example.test",
      name: "New",
      password: "a-new-password-123",
    })

    expect(response.status).toBe(200)
    expect(store.user).toHaveLength(1)
  })
})
