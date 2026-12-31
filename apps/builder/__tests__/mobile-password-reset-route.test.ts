// @vitest-environment node

import { memoryAdapter } from "better-auth/adapters/memory"
import { APIError } from "better-auth/api"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

/**
 * The route with the real better-auth instance `createAuth` builds. Only the
 * database (memory adapter), Redis, the mailer and the business services are
 * stand-ins.
 */
type Row = Record<string, unknown>
type Mail = [
  email: string,
  props: { brandName: string; brandUrl: string; resetPasswordUrl: string },
  transport: { host: string } | undefined,
]

const PLATFORM = "https://app.example.com"
const EMAIL = "agent@example.com"
const PASSWORD = "a-new-password-123"

const mocks = vi.hoisted(() => ({
  flags: { enabled: true },
  store: {
    user: [] as Record<string, unknown>[],
    account: [] as Record<string, unknown>[],
    session: [] as Record<string, unknown>[],
    verification: [] as Record<string, unknown>[],
    oauthRefreshToken: [] as Record<string, unknown>[],
    oauthAccessToken: [] as Record<string, unknown>[],
    oauthConsent: [] as Record<string, unknown>[],
    oauthResource: [] as Record<string, unknown>[],
    oauthClientResource: [] as Record<string, unknown>[],
  },
  afterResponse: [] as (() => Promise<void>)[],
  counters: new Map<string, number>(),
  listWhitelabelAccountsByEmail: vi.fn(),
  resolveTenantSettingsByDomain: vi.fn(),
  sendResetPassword: vi.fn(),
  logError: vi.fn(),
}))
const { store } = mocks

const RESELLER_DOMAIN = /^t(\d+)\.reseller\.test$/
const domainOf = (tenantId: string) => `t${tenantId}.reseller.test`

vi.mock("next/server", () => ({
  after: (task: () => Promise<void>) => mocks.afterResponse.push(task),
}))
vi.mock("@/lib/log", () => ({
  logger: { warn: vi.fn(), error: mocks.logError },
}))
vi.mock("@/lib/auth/auth", async () => {
  const { createAuth } = await import("@chatbotx.io/auth/server")
  const auth = createAuth({})
  // better-auth turns off the redirect URL check and the rate limit in tests.
  const context = await auth.$context
  Object.assign(context, { skipOriginCheck: false })
  Object.assign(context.rateLimit, { enabled: true })
  return { auth }
})
vi.mock("../../../packages/auth/src/keys", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../packages/auth/src/keys")>()),
  isMobileSharedAppEnabled: () => mocks.flags.enabled,
}))
vi.mock("better-auth/adapters/drizzle", () => ({
  drizzleAdapter: () => memoryAdapter(mocks.store),
}))
vi.mock("better-auth/next-js", () => ({
  nextCookies: () => ({ id: "next-cookies" }),
}))
vi.mock("@chatbotx.io/database/client", () => ({ db: {}, eq: vi.fn() }))
vi.mock("@chatbotx.io/redis", () => ({
  distributedStore: {
    incrWithWindow: (key: string) => {
      const count = (mocks.counters.get(key) ?? 0) + 1
      mocks.counters.set(key, count)
      return Promise.resolve(count)
    },
  },
}))
vi.mock("@chatbotx.io/business/custom-domain", () => ({
  customDomainService: {
    // Read once, when the instance starts: these domains were activated later.
    listActiveDomains: async () => [],
    findActiveByDomain: (domain: string) => {
      const tenantId = domain.match(RESELLER_DOMAIN)?.[1]
      return Promise.resolve(tenantId ? { domain, tenantId } : undefined)
    },
  },
}))
vi.mock("@chatbotx.io/business", async () => ({
  ...(await import("@chatbotx.io/business/custom-domain")),
}))
vi.mock("@chatbotx.io/business/tenant", () => ({
  tenantService: {
    findById: async (id: string) => ({
      id,
      ownerId: `owner-${id}`,
      status: "active",
    }),
  },
}))
vi.mock("@chatbotx.io/business/user", () => ({
  userService: {
    findById: async () => ({}),
    listWhitelabelAccountsByEmail: mocks.listWhitelabelAccountsByEmail,
  },
}))
vi.mock("@chatbotx.io/business/platform/settings", () => ({
  resolveTenantSettingsByDomain: mocks.resolveTenantSettingsByDomain,
}))
vi.mock("@chatbotx.io/business/platform/smtp", () => ({
  resolvePlatformSmtpTransport: async () => undefined,
  toSmtpTransport: (config: unknown) => config,
}))
vi.mock("@chatbotx.io/business/platform-credential", () => ({
  platformCredentialService: {
    findDecryptedForUser: async ({ userId }: { userId: string }) => ({
      config: { host: `smtp.${userId}` },
    }),
  },
}))
vi.mock("@chatbotx.io/business/account-api-token", () => ({
  accountApiTokenService: { deleteAllForUser: vi.fn() },
}))
vi.mock("@chatbotx.io/business/device-token", () => ({
  deviceTokenService: { deleteAllForUser: vi.fn() },
}))
vi.mock("@chatbotx.io/business/mobile-auth", () => ({
  mobileRefreshTokenService: { revokeAllForUser: vi.fn() },
}))
vi.mock("@chatbotx.io/business/invitation", () => ({}))
vi.mock("@chatbotx.io/business/user-quota", () => ({}))
vi.mock("@chatbotx.io/business/workspace", () => ({}))
vi.mock("@chatbotx.io/mail", () => ({
  DEFAULT_FORGOT_PASSWORD_SUBJECT: "reset",
  DEFAULT_MAGIC_LINK_SUBJECT: "magic",
  DEFAULT_SIGNUP_SUBJECT: "signup",
  sendMagicLink: vi.fn(),
  sendResetPassword: mocks.sendResetPassword,
  sendSignUpVerification: vi.fn(),
}))

const addUser = (tenantId: string, row: Row = {}) => {
  store.user.push({
    id: `user-${tenantId}`,
    email: EMAIL,
    name: "Agent",
    tenantId,
    emailVerified: true,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...row,
  })
}

const post = async (
  body: unknown = { email: EMAIL },
  headers: Record<string, string> = {},
): Promise<Response> => {
  const { POST } = await import("@/app/api/mobile/password-reset/route")
  return await POST(
    new Request(`${PLATFORM}/api/mobile/password-reset`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-domain": "app.example.com",
        "x-forwarded-host": "app.example.com",
        "x-forwarded-for": "203.0.113.7",
        ...headers,
      },
      body: JSON.stringify(body),
    }),
  )
}

const runAfterResponse = async () => {
  await Promise.all(mocks.afterResponse.splice(0).map((task) => task()))
}

const mails = () => mocks.sendResetPassword.mock.calls as Mail[]
const mailedOrigins = () =>
  mails()
    .map(([, props]) => new URL(props.resetPasswordUrl).origin)
    .sort()

beforeEach(() => {
  vi.clearAllMocks()
  for (const rows of Object.values(store)) {
    rows.length = 0
  }
  mocks.afterResponse.length = 0
  mocks.counters.clear()
  mocks.sendResetPassword.mockResolvedValue(undefined)
  mocks.resolveTenantSettingsByDomain.mockImplementation(
    async (domain: string) => ({ name: `Brand ${domain}` }),
  )
  mocks.listWhitelabelAccountsByEmail.mockImplementation(async (email) =>
    store.user
      .filter((user) => user.email === email && user.tenantId !== "1")
      .map((user) => ({
        userId: user.id,
        emailVerified: user.emailVerified,
        tenantId: user.tenantId,
        domain: domainOf(String(user.tenantId)),
      })),
  )
  mocks.flags.enabled = true
  vi.stubEnv("NEXT_PUBLIC_BUILDER_URL", PLATFORM)
  vi.stubEnv("BETTER_AUTH_URL", PLATFORM)
})

afterEach(() => {
  vi.unstubAllEnvs()
})

describe("POST /api/mobile/password-reset", () => {
  test("mails the link, brand and SMTP of each whitelabel the email is in", async () => {
    addUser("1")
    addUser("42")
    addUser("43")

    const response = await post(
      { email: "  Agent@Example.com " },
      { forwarded: "host=evil.example;proto=https" },
    )
    await runAfterResponse()

    expect(response.status).toBe(200)
    expect(mails()).toHaveLength(2)
    for (const tenantId of ["42", "43"]) {
      const origin = `https://${domainOf(tenantId)}`
      const mail = mails().find(([, props]) =>
        props.resetPasswordUrl.startsWith(`${origin}/api/auth/reset-password/`),
      )
      expect(mail?.[0]).toBe(EMAIL)
      expect(mail?.[1]).toMatchObject({
        brandName: `Brand ${domainOf(tenantId)}`,
        brandUrl: `${origin}/`,
      })
      expect(
        new URL(mail?.[1].resetPasswordUrl ?? "").searchParams.get(
          "callbackURL",
        ),
      ).toBe("/auth/reset-password")
      expect(mail?.[2]).toEqual({ host: `smtp.owner-${tenantId}` })
    }
    expect(store.verification.map((row) => row.value).sort()).toEqual([
      "user-42",
      "user-43",
    ])
  })

  test("a reseller owner gets the mail of their own whitelabel", async () => {
    addUser("1", { id: "owner-42" })
    mocks.listWhitelabelAccountsByEmail.mockResolvedValue([
      {
        userId: "owner-42",
        emailVerified: true,
        tenantId: "42",
        domain: domainOf("42"),
      },
    ])

    await post()
    await runAfterResponse()

    expect(mailedOrigins()).toEqual([`https://${domainOf("42")}`])
    expect(store.verification[0]?.value).toBe("owner-42")
  })

  test("an unknown email and a platform-only account get the same answer and no mail", async () => {
    addUser("42")
    addUser("1", { email: "platform@example.com" })
    const known = await post()
    const unknown = await post({ email: "nobody@example.com" })
    const platformOnly = await post({ email: "platform@example.com" })

    // Nothing was looked up yet: the response time cannot tell either.
    expect(mocks.listWhitelabelAccountsByEmail).not.toHaveBeenCalled()
    const body = await known.json()
    for (const response of [unknown, platformOnly]) {
      expect(response.status).toBe(known.status)
      expect(await response.json()).toEqual(body)
    }

    await runAfterResponse()
    expect(mailedOrigins()).toEqual([`https://${domainOf("42")}`])
  })

  test("five whitelabels all send their mail", async () => {
    const tenantIds = ["42", "43", "44", "45", "46"]
    for (const tenantId of tenantIds) {
      addUser(tenantId)
    }

    await post()
    await runAfterResponse()

    expect(mailedOrigins()).toEqual(
      tenantIds.map((tenantId) => `https://${domainOf(tenantId)}`),
    )
  })

  test("a whitelabel that fails does not stop the others", async () => {
    addUser("42")
    addUser("43")
    addUser("44")
    mocks.resolveTenantSettingsByDomain.mockImplementation((domain: string) =>
      domain === domainOf("42")
        ? Promise.reject(new Error("branding unavailable"))
        : Promise.resolve({ name: "Brand" }),
    )
    const { auth } = await import("@/lib/auth/auth")
    const { internalAdapter } = await auth.$context
    const create = internalAdapter.createVerificationValue
    const spy = vi
      .spyOn(internalAdapter, "createVerificationValue")
      .mockImplementation((data) =>
        data.value === "user-43"
          ? Promise.reject(new Error("database unavailable"))
          : create(data),
      )

    await post()
    await runAfterResponse()
    spy.mockRestore()

    expect(mailedOrigins()).toEqual([`https://${domainOf("44")}`])
    expect(mocks.logError).toHaveBeenCalledWith(
      { err: expect.any(Error), tenantId: "43" },
      "Shared app password reset failed for a whitelabel",
    )
  })

  // better-auth would return an APIError as a Response, which nobody reads.
  test("logs a whitelabel that better-auth refuses", async () => {
    addUser("42")
    const { auth } = await import("@/lib/auth/auth")
    const { internalAdapter } = await auth.$context
    const spy = vi
      .spyOn(internalAdapter, "createVerificationValue")
      .mockRejectedValue(new APIError("FORBIDDEN"))

    await post()
    await runAfterResponse()
    spy.mockRestore()

    expect(mocks.logError).toHaveBeenCalledWith(
      { err: expect.any(APIError), tenantId: "42" },
      "Shared app password reset failed for a whitelabel",
    )
  })

  test("a failed account lookup is logged, not thrown", async () => {
    mocks.listWhitelabelAccountsByEmail.mockRejectedValue(new Error("db down"))

    expect((await post()).status).toBe(200)
    await expect(runAfterResponse()).resolves.toBeUndefined()

    expect(mocks.logError).toHaveBeenCalledOnce()
  })

  test("a Google-only account sets a password through the link and signs in", async () => {
    addUser("42", { emailVerified: false })
    store.account.push({
      id: "acc-google",
      userId: "user-42",
      providerId: "google",
      accountId: "google-sub",
      tenantId: "42",
      createdAt: new Date(),
      updatedAt: new Date(),
    })
    await post()
    await runAfterResponse()
    const link = mails()[0]?.[1].resetPasswordUrl ?? ""
    const { auth } = await import("@/lib/auth/auth")
    const { withTenant } = await import("@chatbotx.io/auth/tenant")
    const { rewriteAuthRedirectToPublicHost } = await import(
      "@/lib/auth-redirect"
    )
    // What the `/api/auth` route does on the domain of `url`.
    const onDomain = (url: string, body?: Row) =>
      withTenant("42", async () => {
        const { host } = new URL(url)
        const request = new Request(url, {
          method: body ? "POST" : "GET",
          headers: {
            "content-type": "application/json",
            "x-domain": host,
            "x-forwarded-host": host,
            "x-forwarded-proto": "https",
          },
          body: body && JSON.stringify(body),
        })
        return await rewriteAuthRedirectToPublicHost(
          request,
          await auth.handler(request),
        )
      })

    const opened = await onDomain(link)
    const page = new URL(opened.headers.get("location") ?? "")
    expect(page.origin).toBe(`https://${domainOf("42")}`)
    expect(page.pathname).toBe("/auth/reset-password")
    const api = `https://${domainOf("42")}/api/auth`
    const reset = await onDomain(`${api}/reset-password`, {
      token: page.searchParams.get("token"),
      newPassword: PASSWORD,
    })
    const signIn = await onDomain(`${api}/sign-in/email`, {
      email: EMAIL,
      password: PASSWORD,
    })

    expect(reset.status).toBe(200)
    expect(signIn.status).toBe(200)
  })

  test("limits requests per email, whatever its case, with the same answer for unknown ones", async () => {
    addUser("42")
    for (const email of [EMAIL, "nobody@example.com"]) {
      for (const variant of [email, email.toUpperCase(), ` ${email}`]) {
        expect((await post({ email: variant })).status).toBe(200)
      }
      const limited = await post({ email })
      expect(limited.status).toBe(429)
      expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0)
      expect(await limited.json()).toMatchObject({ code: "TOO_MANY_REQUESTS" })
    }
    expect(mocks.afterResponse).toHaveLength(6)
  })

  test("limits requests per IP across emails", async () => {
    const statuses: number[] = []
    for (let index = 0; index < 21; index++) {
      statuses.push((await post({ email: `a${index}@example.com` })).status)
    }

    expect(statuses.slice(0, 20).every((status) => status === 200)).toBe(true)
    expect(statuses[20]).toBe(429)
    const otherIp = await post(undefined, { "x-forwarded-for": "198.51.100.1" })
    expect(otherIp.status).toBe(200)
  })

  test("callers without a client IP share one larger bucket", async () => {
    const statuses: number[] = []
    for (let index = 0; index < 201; index++) {
      const email = `a${index}@example.com`
      statuses.push((await post({ email }, { "x-forwarded-for": "" })).status)
    }

    expect(statuses.slice(0, 200).every((status) => status === 200)).toBe(true)
    expect(statuses[200]).toBe(429)
    expect((await post()).status).toBe(200)
  })

  test("limits requests per email per day", async () => {
    const now = vi.spyOn(Date, "now")
    const midnight = Date.UTC(2027, 0, 1)
    const postAt = async (minutes: number) => {
      now.mockReturnValue(midnight + minutes * 60_000)
      return await post()
    }

    try {
      for (let index = 0; index < 10; index++) {
        expect((await postAt(index * 15)).status).toBe(200)
      }
      const limited = await postAt(150)
      expect(limited.status).toBe(429)
      expect(limited.headers.get("retry-after")).toBe(String(21.5 * 3600))
      expect(await limited.json()).toMatchObject({ code: "TOO_MANY_REQUESTS" })
      expect((await postAt(24 * 60)).status).toBe(200)
    } finally {
      now.mockRestore()
    }
  })

  test.each([
    {},
    { email: "not-an-email" },
    { email: 7 },
  ])("rejects the body %j", async (body) => {
    expect((await post(body)).status).toBe(400)
    expect(mocks.afterResponse).toHaveLength(0)
  })

  test("answers 404 on a reseller domain", async () => {
    const response = await post(undefined, { "x-domain": domainOf("42") })

    expect(response.status).toBe(404)
    expect(mocks.counters.size).toBe(0)
    expect(mocks.afterResponse).toHaveLength(0)
  })

  test("answers 404 when the shared app is off", async () => {
    mocks.flags.enabled = false

    expect((await post()).status).toBe(404)
    expect(mocks.counters.size).toBe(0)
    expect(mocks.afterResponse).toHaveLength(0)
  })
})
