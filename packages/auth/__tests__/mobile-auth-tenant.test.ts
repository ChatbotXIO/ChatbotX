import { betterAuth } from "better-auth"
import { memoryAdapter } from "better-auth/adapters/memory"
import { jwt } from "better-auth/plugins"
import { beforeEach, describe, expect, test, vi } from "vitest"

const PLATFORM = "https://app.example.com"
const EMAIL = "agent@example.com"

const CODE_VERIFIER = "a".repeat(64)

const { DOMAINS, issue, listWhitelabelAccountsByEmail } = vi.hoisted(() => ({
  listWhitelabelAccountsByEmail: vi.fn(),
  DOMAINS: { "a.reseller.test": "42", "b.reseller.test": "43" } as Record<
    string,
    string
  >,
  issue: vi.fn(async () => ({
    token: "rt-1",
    expiresAt: new Date(Date.now() + 86_400_000),
  })),
}))

vi.mock("@chatbotx.io/database/client", () => ({ db: {} }))
vi.mock("@chatbotx.io/database/schema", () => ({
  ROOT_TENANT_ID: "1",
  tenantModel: {},
  verificationModel: {},
}))
vi.mock("@chatbotx.io/business/custom-domain", () => ({
  customDomainService: {
    findActiveByDomain: vi.fn(async (domain: string) =>
      DOMAINS[domain] ? { domain, tenantId: DOMAINS[domain] } : undefined,
    ),
  },
}))
vi.mock("@chatbotx.io/business/tenant", () => ({
  tenantService: {
    findById: vi.fn(async (id: string) => ({
      id,
      ownerId: `owner-${id}`,
      status: "active",
    })),
    findOwnBranding: vi.fn(async ({ domain }: { domain: string }) => ({
      name: domain,
    })),
  },
}))
vi.mock("@chatbotx.io/business/mobile-auth", () => ({
  mobileRefreshTokenService: { issue },
}))
vi.mock("@chatbotx.io/business/user", () => ({
  userService: {
    findById: vi.fn(async (id: string) => ({ id, deletionRequestedAt: null })),
    listWhitelabelAccountsByEmail,
  },
}))
vi.mock("../src/keys", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/keys")>()),
  getBuilderOrigin: () => PLATFORM,
  isMobileSharedAppEnabled: () => true,
}))
vi.mock("@chatbotx.io/business/platform-credential", () => ({
  platformCredentialService: {
    findDecryptedPlatform: vi.fn(),
    findPlatform: vi.fn(),
  },
}))
vi.mock("@chatbotx.io/business/platform/settings", () => ({}))
vi.mock("@chatbotx.io/business/platform/smtp", () => ({}))
vi.mock("@chatbotx.io/business/invitation", () => ({}))
vi.mock("@chatbotx.io/business/account-api-token", () => ({}))
vi.mock("@chatbotx.io/business/device-token", () => ({}))
vi.mock("@chatbotx.io/business/user-quota", () => ({}))
vi.mock("@chatbotx.io/business/quota-enforcement", () => ({}))
vi.mock("@chatbotx.io/business/workspace", () => ({}))

const { mobileAuth } = await import("../src/mobile-auth")
const { createTenantScopedAdapter } = await import("../src/server")
const { resolveTenantByDomain, withTenant } = await import(
  "../src/tenant-context"
)

const tenantField = {
  additionalFields: {
    tenantId: { type: "string", required: false, input: false },
  },
} as const

const now = new Date()
const seed = () => ({
  user: ["42", "43"].map((tenantId) => ({
    id: `user-${tenantId}`,
    email: EMAIL,
    name: "Agent",
    emailVerified: true,
    tenantId,
    createdAt: now,
    updatedAt: now,
  })) as Record<string, unknown>[],
  account: ["42", "43"].map((tenantId) => ({
    id: `account-${tenantId}`,
    userId: `user-${tenantId}`,
    accountId: `user-${tenantId}`,
    providerId: "credential",
    password: `hashed:password-${tenantId}`,
    tenantId,
    createdAt: now,
    updatedAt: now,
  })) as Record<string, unknown>[],
  session: [] as Record<string, unknown>[],
  verification: [] as Record<string, unknown>[],
  jwks: [] as Record<string, unknown>[],
})

const createTestAuth = (options: { scoped: boolean }) => {
  const base = memoryAdapter(seed())
  return betterAuth({
    baseURL: PLATFORM,
    secret: "a-very-long-test-secret-for-better-auth-0123456789",
    database: options.scoped ? createTenantScopedAdapter(base) : base,
    user: tenantField,
    account: tenantField,
    emailAndPassword: {
      enabled: true,
      password: {
        hash: async (password) => `hashed:${password}`,
        verify: async (input) => input.hash === `hashed:${input.password}`,
      },
    },
    plugins: [
      jwt({ disableSettingJwtHeader: true, jwt: { issuer: PLATFORM } }),
      mobileAuth(),
    ],
  })
}

/** As the builder's auth route does: bind the domain's tenant, then handle. */
const post = async (
  auth: ReturnType<typeof createTestAuth>,
  domain: string,
  path: string,
  body: Record<string, unknown>,
) =>
  withTenant(await resolveTenantByDomain(domain), () =>
    auth.handler(
      new Request(`https://${domain}/api/auth${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-domain": domain },
        body: JSON.stringify(body),
      }),
    ),
  )

const signIn = (
  auth: ReturnType<typeof createTestAuth>,
  domain: string,
  password: string,
) =>
  post(auth, domain, "/mobile/token", {
    grantType: "password",
    email: EMAIL,
    password,
  })

beforeEach(() => {
  vi.clearAllMocks()
})

describe("POST /mobile/token on a reseller domain", () => {
  test.each([
    ["a.reseller.test", "42", "43"],
    ["b.reseller.test", "43", "42"],
  ])("%s accepts only its own tenant's password", async (domain, own, other) => {
    const auth = createTestAuth({ scoped: true })

    const accepted = await signIn(auth, domain, `password-${own}`)
    const refused = await signIn(auth, domain, `password-${other}`)

    expect(accepted.status).toBe(200)
    expect(issue).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ userId: `user-${own}` }),
    )
    expect(refused.status).toBe(401)
  })

  test("an unknown domain finds neither account", async () => {
    const auth = createTestAuth({ scoped: true })

    const response = await signIn(auth, "unknown.test", "password-42")

    expect(response.status).toBe(401)
  })

  test("control: without the tenant-scoped adapter the domain does not matter", async () => {
    const auth = createTestAuth({ scoped: false })

    const onOther = await signIn(auth, "b.reseller.test", "password-42")
    const onUnknown = await signIn(auth, "unknown.test", "password-42")

    expect([onOther.status, onUnknown.status]).toEqual([200, 200])
  })
})

test("a code from /mobile/discover on the platform signs in on the reseller domain", async () => {
  listWhitelabelAccountsByEmail.mockResolvedValue(
    Object.entries(DOMAINS).map(([domain, tenantId]) => ({
      userId: `user-${tenantId}`,
      emailVerified: true,
      tenantId,
      domain,
    })),
  )
  const auth = createTestAuth({ scoped: true })
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(CODE_VERIFIER),
  )

  const discovered = await post(auth, "app.example.com", "/mobile/discover", {
    email: EMAIL,
    password: "password-43",
    codeChallenge: Buffer.from(digest).toString("base64url"),
  })
  const { accounts } = await discovered.json()
  expect(accounts).toMatchObject([{ domain: "b.reseller.test" }])

  const redeemed = await post(auth, "b.reseller.test", "/mobile/token", {
    grantType: "exchange_code",
    code: accounts[0].code,
    codeVerifier: CODE_VERIFIER,
  })

  expect(redeemed.status).toBe(200)
  expect(issue).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ userId: "user-43" }),
  )
})
