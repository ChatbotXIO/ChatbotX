import type { WhitelabelAccount } from "@chatbotx.io/database/repositories"
import { betterAuth } from "better-auth"
import { memoryAdapter } from "better-auth/adapters/memory"
import { jwt } from "better-auth/plugins"
import { beforeEach, describe, expect, test, vi } from "vitest"

const PLATFORM = "https://app.example.com"
const EMAIL = "agent@example.com"
const PASSWORD = "correct-horse-battery"
const CODE_VERIFIER = "a".repeat(64)
const FIVE_MINUTES_MS = 5 * 60 * 1000

const { flags, listWhitelabelAccountsByEmail, findOwnBranding } = vi.hoisted(
  () => ({
    flags: { enabled: true },
    listWhitelabelAccountsByEmail: vi.fn(),
    findOwnBranding: vi.fn(),
  }),
)

vi.mock("@chatbotx.io/business/mobile-auth", () => ({
  mobileRefreshTokenService: {
    issue: vi.fn(async () => ({
      token: "rt-1",
      expiresAt: new Date(Date.now() + 86_400_000),
    })),
  },
}))
vi.mock("@chatbotx.io/business/user", () => ({
  userService: {
    findById: vi.fn(async (id: string) => ({ id, deletionRequestedAt: null })),
    listWhitelabelAccountsByEmail,
  },
}))
vi.mock("@chatbotx.io/business/tenant", () => ({
  tenantService: { findOwnBranding },
}))
vi.mock("../src/keys", () => ({
  getBuilderOrigin: () => PLATFORM,
  getMobileApiAudience: () => `${PLATFORM}/api`,
  getMobileAppSchemes: () => [],
  isMobileSharedAppEnabled: () => flags.enabled,
}))
vi.mock("../src/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn() },
}))

const { mobileAuth } = await import("../src/mobile-auth")

const hash = vi.fn(async (password: string) => `hashed:${password}`)
const verify = vi.fn(
  async (input: { hash: string; password: string }) =>
    input.hash === `hashed:${input.password}`,
)

const createStore = () => ({
  user: [] as Record<string, unknown>[],
  session: [] as Record<string, unknown>[],
  account: [] as Record<string, unknown>[],
  verification: [] as Record<string, unknown>[],
  jwks: [] as Record<string, unknown>[],
})

const createTestAuth = (store: ReturnType<typeof createStore>) =>
  betterAuth({
    baseURL: PLATFORM,
    secret: "a-very-long-test-secret-for-better-auth-0123456789",
    database: memoryAdapter(store),
    emailAndPassword: {
      enabled: true,
      requireEmailVerification: true,
      password: { hash, verify },
    },
    plugins: [
      jwt({ disableSettingJwtHeader: true, jwt: { issuer: PLATFORM } }),
      mobileAuth(),
    ],
  })

let store: ReturnType<typeof createStore>
let auth: ReturnType<typeof createTestAuth>
let candidates: WhitelabelAccount[]

/** An account the cross-tenant lookup finds; `password: null` = social only. */
const seedCandidate = async (
  tenantId: string,
  options: {
    password?: string | null
    emailVerified?: boolean
  } = {},
): Promise<string> => {
  const { password = PASSWORD, emailVerified = true } = options
  const { internalAdapter } = await auth.$context
  const user = await internalAdapter.createUser({
    email: `${tenantId}-${EMAIL}`,
    name: "Agent",
    emailVerified,
  })
  await internalAdapter.createAccount({
    userId: user.id,
    accountId: password ? user.id : `google-${user.id}`,
    providerId: password ? "credential" : "google",
    ...(password ? { password: `hashed:${password}` } : {}),
  })
  candidates.push({
    userId: user.id,
    emailVerified,
    tenantId,
    domain: `t${tenantId}.reseller.test`,
  })
  return user.id
}

const codeChallenge = async () =>
  Buffer.from(
    await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(CODE_VERIFIER),
    ),
  ).toString("base64url")

const post = (path: string, body: unknown, domain: string) =>
  auth.handler(
    new Request(`${PLATFORM}/api/auth${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-domain": domain },
      body: JSON.stringify(body),
    }),
  )

const discover = async (
  body: Record<string, unknown> = {},
  domain = "app.example.com",
) =>
  post(
    "/mobile/discover",
    {
      email: EMAIL,
      password: PASSWORD,
      codeChallenge: await codeChallenge(),
      deviceId: "install-1",
      ...body,
    },
    domain,
  )

const exchange = (code: string, domain: string) =>
  post(
    "/mobile/token",
    { grantType: "exchange_code", code, codeVerifier: CODE_VERIFIER },
    domain,
  )

const passwordChecks = () => hash.mock.calls.length + verify.mock.calls.length

beforeEach(() => {
  vi.clearAllMocks()
  flags.enabled = true
  candidates = []
  store = createStore()
  auth = createTestAuth(store)
  listWhitelabelAccountsByEmail.mockImplementation(async () => candidates)
  findOwnBranding.mockImplementation(async ({ domain }) => ({
    name: domain,
    logoLightUrl: null,
    logoDarkUrl: null,
    policyUrl: null,
    termsOfServiceUrl: null,
  }))
})

describe("POST /mobile/discover", () => {
  test("one match returns the whitelabel and a code that signs in once on its domain", async () => {
    const userId = await seedCandidate("42")

    const response = await discover({ email: "  Agent@Example.com " })

    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    const { accounts } = await response.json()
    expect(accounts).toEqual([
      {
        domain: "t42.reseller.test",
        origin: "https://t42.reseller.test",
        name: "t42.reseller.test",
        logoLightUrl: null,
        logoDarkUrl: null,
        policyUrl: null,
        termsOfServiceUrl: null,
        code: expect.any(String),
      },
    ])
    expect(listWhitelabelAccountsByEmail).toHaveBeenCalledWith(EMAIL)
    expect(store.session).toHaveLength(0)
    expect(JSON.stringify(store.verification)).not.toContain(accounts[0].code)

    const first = await exchange(accounts[0].code, "t42.reseller.test")
    const second = await exchange(accounts[0].code, "t42.reseller.test")

    expect(first.status).toBe(200)
    const token = await first.json()
    expect(token.deviceId).toBe("install-1")
    const claims = JSON.parse(
      Buffer.from(token.accessToken.split(".")[1], "base64url").toString(),
    )
    expect(claims.sub).toBe(userId)
    expect(second.status).toBe(401)
    expect(await second.json()).toMatchObject({ code: "INVALID_EXCHANGE_CODE" })
  })

  test("several matches each get their own code", async () => {
    await seedCandidate("42")
    await seedCandidate("43")

    const { accounts } = await (await discover()).json()

    expect(accounts.map((a: { domain: string }) => a.domain)).toEqual([
      "t42.reseller.test",
      "t43.reseller.test",
    ])
    expect(accounts[0].code).not.toBe(accounts[1].code)
  })

  test("a whitelabel with the same email but another password is not revealed", async () => {
    await seedCandidate("42", { password: "another-password" })
    await seedCandidate("43")
    await seedCandidate("44", { password: null })

    const { accounts } = await (await discover()).json()

    expect(accounts.map((a: { domain: string }) => a.domain)).toEqual([
      "t43.reseller.test",
    ])
  })

  // Which accounts the lookup returns (owners, not suspended tenants or plain
  // platform accounts) is covered against a real database in
  // packages/database/__tests__/integration/user-whitelabel-accounts.test.ts.
  test("an account the lookup leaves out is refused even with the right password", async () => {
    await seedCandidate("42")
    candidates = []

    const response = await discover()

    expect(response.status).toBe(401)
    expect(await response.json()).toMatchObject({
      code: "INVALID_EMAIL_OR_PASSWORD",
    })
    expect(verify).not.toHaveBeenCalled()
  })

  test("no candidate and a wrong password give the same answer at the same cost", async () => {
    const unknown = await discover()
    expect(passwordChecks()).toBe(3)

    vi.clearAllMocks()
    await seedCandidate("42", { password: "another-password" })
    await seedCandidate("43", { password: null })
    const wrong = await discover()
    expect(passwordChecks()).toBe(3)

    expect([unknown.status, wrong.status]).toEqual([401, 401])
    const body = await unknown.json()
    expect(body).toMatchObject({ code: "INVALID_EMAIL_OR_PASSWORD" })
    expect(await wrong.json()).toEqual(body)
    expect(store.verification).toHaveLength(0)
  })

  test("checks every candidate even after a match", async () => {
    for (const tenantId of ["42", "43", "44", "45"]) {
      await seedCandidate(tenantId, {
        password: tenantId === "42" ? PASSWORD : "another-password",
      })
    }

    await discover()

    expect(verify).toHaveBeenCalledTimes(4)
  })

  test("is EMAIL_NOT_VERIFIED only when no matching account is verified", async () => {
    await seedCandidate("42", { emailVerified: false })
    const allUnverified = await discover()

    await seedCandidate("43")
    const oneVerified = await discover()

    expect(allUnverified.status).toBe(403)
    expect(await allUnverified.json()).toMatchObject({
      code: "EMAIL_NOT_VERIFIED",
    })
    const { accounts } = await oneVerified.json()
    expect(accounts.map((a: { domain: string }) => a.domain)).toEqual([
      "t43.reseller.test",
    ])
  })

  test("the code lives five minutes", async () => {
    await seedCandidate("42")
    const before = Date.now()

    await discover()

    const expiresAt = new Date(String(store.verification[0]?.expiresAt))
    expect(expiresAt.getTime() - before).toBeGreaterThan(FIVE_MINUTES_MS - 2000)
    expect(expiresAt.getTime() - before).toBeLessThan(FIVE_MINUTES_MS + 10_000)
  })

  test("a code is refused once the password has changed", async () => {
    const userId = await seedCandidate("42")
    const { accounts } = await (await discover()).json()
    const { internalAdapter } = await auth.$context
    await internalAdapter.updatePassword(userId, "hashed:new-password-123")

    const response = await exchange(accounts[0].code, "t42.reseller.test")

    expect(response.status).toBe(401)
    expect(await response.json()).toMatchObject({
      code: "INVALID_EXCHANGE_CODE",
    })
  })

  test("a code is refused once its whitelabel is no longer eligible, even if another one is", async () => {
    const userId = await seedCandidate("42")
    const { accounts } = await (await discover()).json()
    candidates = [
      { userId, emailVerified: true, tenantId: "43", domain: "t43.test" },
    ]

    const response = await exchange(accounts[0].code, "t42.reseller.test")

    expect(response.status).toBe(401)
    expect(await response.json()).toMatchObject({
      code: "INVALID_EXCHANGE_CODE",
    })
  })

  test("is 404 when disabled or on any host but the platform's", async () => {
    await seedCandidate("42")

    const onReseller = await discover({}, "t42.reseller.test")
    flags.enabled = false
    const disabled = await discover()

    expect([onReseller.status, disabled.status]).toEqual([404, 404])
    expect(listWhitelabelAccountsByEmail).not.toHaveBeenCalled()
  })

  test.each([
    ["a malformed email", { email: "nope" }],
    ["an overlong password", { password: "x".repeat(500) }],
    ["a malformed code challenge", { codeChallenge: "short" }],
  ])("rejects %s before any lookup", async (_name, body) => {
    const response = await discover(body)

    expect(response.status).toBe(400)
    expect(listWhitelabelAccountsByEmail).not.toHaveBeenCalled()
  })
})
