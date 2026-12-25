import { memoryAdapter } from "better-auth/adapters/memory"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

/**
 * The real better-auth instance `createAuth` builds, driven over HTTP
 * (request-password-reset → reset-password → sign-in/email). Only the database
 * (memory adapter in place of drizzle), the mailer and the business services are
 * stand-ins.
 */
type Row = Record<string, unknown>

const { store, sendResetPassword, revokeAllForUser } = vi.hoisted(() => ({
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
  sendResetPassword: vi.fn(
    async (_email: string, _props: { resetPasswordUrl: string }) => undefined,
  ),
  revokeAllForUser: vi.fn(async () => undefined),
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
vi.mock("@chatbotx.io/business/account-api-token", () => ({
  accountApiTokenService: { deleteAllForUser: vi.fn() },
}))
vi.mock("@chatbotx.io/business/device-token", () => ({
  deviceTokenService: { deleteAllForUser: vi.fn() },
}))
vi.mock("@chatbotx.io/business/mobile-auth", () => ({
  mobileRefreshTokenService: { revokeAllForUser },
}))
vi.mock("@chatbotx.io/business/platform-credential", () => ({
  platformCredentialService: {},
}))
vi.mock("@chatbotx.io/business/platform/settings", () => ({
  resolveTenantSettingsByDomain: vi.fn().mockResolvedValue({ name: "Brand" }),
}))
vi.mock("@chatbotx.io/business/platform/smtp", () => ({
  resolvePlatformSmtpTransport: vi.fn().mockResolvedValue(null),
}))
vi.mock("@chatbotx.io/business/user", () => ({
  userService: { findById: vi.fn().mockResolvedValue({}) },
}))
vi.mock("@chatbotx.io/business/user-quota", () => ({}))
vi.mock("@chatbotx.io/business/quota-enforcement", () => ({}))
vi.mock("@chatbotx.io/business/tenant", () => ({}))
vi.mock("@chatbotx.io/business/workspace", () => ({}))
vi.mock("../src/tenant-context", () => ({
  getTenantId: () => "1",
  resolveTenantOwnerId: vi.fn().mockResolvedValue(null),
}))
vi.mock("@chatbotx.io/utils", async () => {
  const actual =
    await vi.importActual<typeof import("@chatbotx.io/utils")>(
      "@chatbotx.io/utils",
    )
  return {
    ...actual,
    getPublicOriginFromRequest: vi.fn(() => "https://app.example.com"),
  }
})
vi.mock("@chatbotx.io/mail", () => ({
  DEFAULT_FORGOT_PASSWORD_SUBJECT: "reset",
  DEFAULT_MAGIC_LINK_SUBJECT: "magic",
  DEFAULT_SIGNUP_SUBJECT: "signup",
  sendMagicLink: vi.fn(),
  sendResetPassword,
  sendSignUpVerification: vi.fn(),
}))

const APP_URL = "https://app.example.com"
const EMAIL = "invited@example.test"
const PASSWORD = "a-new-password-123"

const invitedUser = (emailVerified: boolean): Row => ({
  id: "u1",
  email: EMAIL,
  name: "invited",
  tenantId: "1",
  emailVerified,
  createdAt: new Date(),
  updatedAt: new Date(),
})
const socialAccount = (): Row => ({
  id: "acc-google",
  userId: "u1",
  providerId: "google",
  accountId: "google-sub",
  createdAt: new Date(),
  updatedAt: new Date(),
})
const sessionRow = (id: string): Row => ({
  id,
  userId: "u1",
  token: `tok-${id}`,
  expiresAt: new Date(Date.now() + 600_000),
  createdAt: new Date(),
  updatedAt: new Date(),
})

const grantModels = [
  "oauthRefreshToken",
  "oauthAccessToken",
  "oauthConsent",
] as const
const addGrants = () => {
  for (const model of grantModels) {
    store[model].push({ id: `${model}-1`, userId: "u1" })
  }
}

const setup = async () => {
  const { createAuth } = await import("../src/server")
  const auth = createAuth({})
  const post = (path: string, body: Row) =>
    auth.handler(
      new Request(`${APP_URL}/api/auth${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: APP_URL },
        body: JSON.stringify(body),
      }),
    )
  const signIn = () =>
    post("/sign-in/email", { email: EMAIL, password: PASSWORD })
  const resetPassword = async () => {
    await post("/request-password-reset", { email: EMAIL })
    const url = sendResetPassword.mock.calls.at(-1)?.[1].resetPasswordUrl
    const token = new URL(url ?? "").pathname.split("/").at(-1)
    return post("/reset-password", { token, newPassword: PASSWORD })
  }
  return { auth, signIn, resetPassword }
}

describe("password reset proves the mailbox", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    for (const rows of Object.values(store)) {
      rows.length = 0
    }
    vi.stubEnv("SKIP_ENV_CHECK", "true")
    vi.stubEnv("NEXT_PUBLIC_BUILDER_URL", APP_URL)
    vi.stubEnv("NEXT_PUBLIC_BROKER_URL", "https://broker.example.com")
    vi.stubEnv("BETTER_AUTH_SECRET", "test-secret-test-secret-test-secret")
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
  })

  test("an invited account sets its password through the reset link and can sign in", async () => {
    store.user.push(invitedUser(false))
    const { signIn, resetPassword } = await setup()

    expect((await resetPassword()).status).toBe(200)

    expect((await signIn()).status).toBe(200)
    expect(store.user[0]?.emailVerified).toBe(true)
  })

  test("an unverified account loses its social login, sessions and OAuth grants", async () => {
    store.user.push(invitedUser(false))
    store.account.push(socialAccount())
    store.session.push(sessionRow("s1"), sessionRow("s2"))
    addGrants()
    // Mobile tokens must be revoked once no session is left to mint new ones.
    let sessionsAtRevocation: number | undefined
    revokeAllForUser.mockImplementationOnce(() => {
      sessionsAtRevocation = store.session.length
      return Promise.resolve(undefined)
    })
    const { resetPassword } = await setup()

    expect((await resetPassword()).status).toBe(200)

    expect(store.account.map((row) => row.providerId)).toEqual(["credential"])
    expect(store.session).toHaveLength(0)
    expect(grantModels.flatMap((model) => store[model])).toEqual([])
    expect(sessionsAtRevocation).toBe(0)
  })

  test("a verified account keeps its social login and sessions", async () => {
    store.user.push(invitedUser(true))
    store.account.push(socialAccount())
    store.session.push(sessionRow("s1"))
    addGrants()
    const { resetPassword } = await setup()

    expect((await resetPassword()).status).toBe(200)

    expect(store.account.map((row) => row.providerId)).toEqual([
      "google",
      "credential",
    ])
    expect(store.session).toHaveLength(1)
    expect(grantModels.flatMap((model) => store[model])).toHaveLength(3)
    expect(revokeAllForUser).toHaveBeenCalledWith({ userId: "u1" })
  })

  test.each([
    "account",
    "session",
  ])("a failed %s removal leaves the user unverified", async (target) => {
    store.user.push(invitedUser(false))
    store.account.push(socialAccount())
    store.session.push(sessionRow("s1"))
    const { auth, signIn, resetPassword } = await setup()
    const context = await auth.$context
    const failure = new Error("database unavailable")
    if (target === "account") {
      vi.spyOn(context.internalAdapter, "deleteAccount").mockRejectedValue(
        failure,
      )
    } else {
      // Only the session cleanup: consuming the reset token also deletes rows.
      const deleteMany = context.adapter.deleteMany.bind(context.adapter)
      vi.spyOn(context.adapter, "deleteMany").mockImplementation((input) =>
        input.model === "session" ? Promise.reject(failure) : deleteMany(input),
      )
    }

    expect((await resetPassword()).status).toBe(500)

    expect(store.account.map((row) => row.providerId)).toContain("credential")
    expect(store.user[0]?.emailVerified).toBe(false)
    expect(revokeAllForUser).toHaveBeenCalledWith({ userId: "u1" })
    if (target === "account") {
      expect(store.session).toHaveLength(0)
    }
    // 403 = the new password is accepted but the email is still unverified.
    expect((await signIn()).status).toBe(403)
  })

  test("a failed cleanup is logged even when the mobile revocation also fails", async () => {
    store.user.push(invitedUser(false))
    store.account.push(socialAccount())
    const { auth, resetPassword } = await setup()
    const { internalAdapter } = await auth.$context
    const failure = new Error("cleanup unavailable")
    vi.spyOn(internalAdapter, "deleteAccount").mockRejectedValue(failure)
    // The cleanup's own revocation passes; the one after it fails.
    revokeAllForUser
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("mobile unavailable"))
    const { logger } = await import("../src/logger")
    const logError = vi.spyOn(logger, "error")

    expect((await resetPassword()).status).toBe(500)

    expect(logError).toHaveBeenCalledWith(
      { err: failure, userId: "u1" },
      "Account cleanup after a password reset failed",
    )
  })

  test.each([
    "succeeds",
    "fails",
  ])("access gained during an account removal that %s does not survive", async (outcome) => {
    store.user.push(invitedUser(false))
    store.account.push(socialAccount())
    const { auth, resetPassword } = await setup()
    const { internalAdapter } = await auth.$context
    const deleteAccount = internalAdapter.deleteAccount.bind(internalAdapter)
    // The holder of the social login gets in just before it is removed.
    vi.spyOn(internalAdapter, "deleteAccount").mockImplementation((id) => {
      store.session.push(sessionRow("late"))
      addGrants()
      return outcome === "fails"
        ? Promise.reject(new Error("database unavailable"))
        : deleteAccount(id)
    })

    expect((await resetPassword()).status).toBe(outcome === "fails" ? 500 : 200)

    expect(store.session).toHaveLength(0)
    expect(grantModels.flatMap((model) => store[model])).toEqual([])
  })
})
