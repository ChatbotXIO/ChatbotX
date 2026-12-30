import type * as BetterAuth from "better-auth"

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

const {
  betterAuthMock,
  findActiveByCodeMock,
  tryConsumeMock,
  isPlanReadyMock,
  assertOwnerEmailMock,
  tenantSignUpDisabledMock,
  provisionedByOwnerMock,
} = vi.hoisted(() => ({
  provisionedByOwnerMock: vi.fn(),
  tenantSignUpDisabledMock: vi.fn(),
  isPlanReadyMock: vi.fn(),
  betterAuthMock: vi.fn((config: Record<string, unknown>) => config),
  findActiveByCodeMock: vi.fn(),
  tryConsumeMock: vi.fn(),
  assertOwnerEmailMock: vi.fn(),
}))

vi.mock("better-auth", async () => {
  const actual = await vi.importActual<BetterAuth>("better-auth")
  return { ...actual, betterAuth: betterAuthMock }
})

vi.mock("better-auth/adapters/drizzle", () => ({
  drizzleAdapter: () => ({}),
}))

vi.mock("better-auth/next-js", () => ({
  nextCookies: () => ({ id: "next-cookies" }),
}))

vi.mock("better-auth/plugins", () => ({
  anonymous: () => ({ id: "anonymous" }),
  bearer: () => ({ id: "bearer" }),
  genericOAuth: () => ({ id: "generic-oauth" }),
  jwt: () => ({ id: "jwt" }),
  mcp: () => ({ id: "mcp" }),
  magicLink: () => ({ id: "magic-link" }),
  oneTimeToken: () => ({ id: "one-time-token" }),
}))

vi.mock("@chatbotx.io/database/client", () => ({ db: {} }))

vi.mock("@chatbotx.io/database/schema", () => ({
  accountModel: {},
  jwkModel: {},
  oauthAccessTokenModel: {},
  oauthClientAssertionModel: {},
  oauthClientModel: {},
  oauthClientResourceModel: {},
  oauthConsentModel: {},
  oauthRefreshTokenModel: {},
  oauthResourceModel: {},
  sessionModel: {},
  userModel: {},
  verificationModel: {},
}))

vi.mock("@chatbotx.io/business/custom-domain", () => ({
  customDomainService: { listActiveDomains: vi.fn().mockResolvedValue([]) },
}))
vi.mock("@chatbotx.io/business/invitation", () => ({
  invitationService: { findActiveByCode: findActiveByCodeMock },
}))
vi.mock("@chatbotx.io/business/platform-credential", () => ({
  platformCredentialService: {
    findDecryptedPlatform: vi.fn(),
    findPlatform: vi.fn(),
  },
}))
vi.mock("@chatbotx.io/business/platform/settings", () => ({
  resolveTenantSettingsByDomain: vi.fn(),
}))
vi.mock("@chatbotx.io/business/user-quota", () => ({
  isTenantSignupPlanReady: isPlanReadyMock,
  reserveSubAccountSlot: tryConsumeMock,
}))
vi.mock("@chatbotx.io/business/quota-enforcement", () => ({}))
vi.mock("@chatbotx.io/business/tenant", () => ({
  tenantService: { isSignUpDisabled: tenantSignUpDisabledMock },
}))
vi.mock("@chatbotx.io/business/account-api-token", () => ({
  accountApiTokenService: { deleteAllForUser: vi.fn() },
}))
vi.mock("@chatbotx.io/business/device-token", () => ({
  deviceTokenService: { deleteAllForUser: vi.fn() },
}))
vi.mock("@chatbotx.io/business/mobile-auth", () => ({}))
vi.mock("@chatbotx.io/business/platform/smtp", () => ({}))
vi.mock("@chatbotx.io/business/user", () => ({}))
vi.mock("@chatbotx.io/business/workspace", () => ({}))

vi.mock("../src/tenant-owner-email", () => ({
  assertNotTenantOwnerEmail: assertOwnerEmailMock,
}))

vi.mock("../src/tenant-context", () => ({
  getTenantId: () => "tenant-a",
  isProvisionedByOwner: provisionedByOwnerMock,
  resolveTenantOwnerId: vi.fn(),
}))

vi.mock("@chatbotx.io/utils", () => ({
  createId: () => "test-id",
  getPublicOriginFromRequest: vi.fn(),
  parseEnvBool: (value: unknown) => value === true || value === "true",
}))

vi.mock("@chatbotx.io/mail", () => ({
  DEFAULT_FORGOT_PASSWORD_SUBJECT: "reset",
  DEFAULT_MAGIC_LINK_SUBJECT: "magic",
  DEFAULT_SIGNUP_SUBJECT: "signup",
  sendMagicLink: vi.fn(),
  sendResetPassword: vi.fn(),
  sendSignUpVerification: vi.fn(),
}))

type UserCreateBeforeHook = (
  user: Record<string, unknown>,
  context: { getCookie: (name: string) => string | undefined } | null,
) => Promise<unknown>

type BeforeHook = (context: {
  path: string
  params?: { id?: string }
  body?: { email?: string; provider?: string; idToken?: string }
  getCookie: (name: string) => string | undefined
  headers?: Headers
}) => Promise<unknown>

const getHooks = async (): Promise<{
  userCreateBefore: UserCreateBeforeHook
  emailRequestBefore: BeforeHook
}> => {
  // Module reset lets each case load server configuration from its own env.
  const { createAuth } = await import("../src/server")
  createAuth({})
  const config = betterAuthMock.mock.calls.at(-1)?.[0] as {
    databaseHooks: { user: { create: { before: UserCreateBeforeHook } } }
    hooks: { before: BeforeHook }
  }
  return {
    userCreateBefore: config.databaseHooks.user.create.before,
    emailRequestBefore: config.hooks.before,
  }
}

describe("signup lockdown", () => {
  beforeEach(() => {
    vi.resetModules()
    betterAuthMock.mockClear()
    findActiveByCodeMock.mockReset()
    tenantSignUpDisabledMock.mockReset().mockResolvedValue(false)
    provisionedByOwnerMock.mockReset().mockReturnValue(false)
    tryConsumeMock.mockReset().mockResolvedValue({ ok: true })
    isPlanReadyMock.mockReset().mockResolvedValue(true)
    assertOwnerEmailMock.mockReset().mockResolvedValue(undefined)
    vi.stubEnv("SKIP_ENV_CHECK", "true")
    vi.stubEnv("NEXT_PUBLIC_BUILDER_URL", "https://app.example.com")
    vi.stubEnv("BETTER_AUTH_SECRET", "test-secret")
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })
  test("allows normal user creation when signup lockdown is disabled", async () => {
    vi.stubEnv("AUTH_DISABLE_SIGNUP", "false")
    const { userCreateBefore } = await getHooks()

    await expect(userCreateBefore({}, null)).resolves.toBeUndefined()
  })

  test("a reserved owner email never consumes a sub-account slot", async () => {
    vi.stubEnv("AUTH_DISABLE_SIGNUP", "false")
    const { ChatbotXException } = await import("@chatbotx.io/business/errors")
    assertOwnerEmailMock.mockRejectedValue(
      Object.assign(Object.create(ChatbotXException.prototype), {
        code: "tenantOwnerEmailReserved",
      }),
    )
    const { userCreateBefore } = await getHooks()

    await expect(
      userCreateBefore({ email: "owner@example.com" }, null),
    ).rejects.toMatchObject({ body: { message: "tenantOwnerEmailReserved" } })
    expect(tryConsumeMock).not.toHaveBeenCalled()
  })

  test("consumes a slot only after the owner-email check passes", async () => {
    vi.stubEnv("AUTH_DISABLE_SIGNUP", "false")
    const { userCreateBefore } = await getHooks()

    await userCreateBefore({ email: "new@example.com" }, null)

    expect(tryConsumeMock).toHaveBeenCalledTimes(1)
    expect(assertOwnerEmailMock.mock.invocationCallOrder[0]).toBeLessThan(
      tryConsumeMock.mock.invocationCallOrder[0] as number,
    )
  })

  test("a refused reservation maps to sub_accounts_limit_reached", async () => {
    vi.stubEnv("AUTH_DISABLE_SIGNUP", "false")
    tryConsumeMock.mockResolvedValue({ ok: false, reason: "limitReached" })
    const { userCreateBefore } = await getHooks()

    await expect(
      userCreateBefore({ email: "new@example.com" }, null),
    ).rejects.toMatchObject({ body: { message: "sub_accounts_limit_reached" } })
  })

  test("a tenant without an owner maps to no_default_plan", async () => {
    vi.stubEnv("AUTH_DISABLE_SIGNUP", "false")
    tryConsumeMock.mockResolvedValue({ ok: false, reason: "noOwner" })
    const { userCreateBefore } = await getHooks()

    await expect(
      userCreateBefore({ email: "new@example.com" }, null),
    ).rejects.toMatchObject({ body: { message: "no_default_plan" } })
  })

  test("an unready default plan blocks sign-up before reserving a slot", async () => {
    vi.stubEnv("AUTH_DISABLE_SIGNUP", "false")
    isPlanReadyMock.mockResolvedValue(false)
    const { userCreateBefore } = await getHooks()

    await expect(
      userCreateBefore({ email: "new@example.com" }, null),
    ).rejects.toMatchObject({ body: { message: "no_default_plan" } })
    expect(tryConsumeMock).not.toHaveBeenCalled()
  })

  test("a tenant that disabled sign-up blocks even when the env allows it", async () => {
    vi.stubEnv("AUTH_DISABLE_SIGNUP", "false")
    tenantSignUpDisabledMock.mockResolvedValue(true)
    const { userCreateBefore } = await getHooks()

    await expect(userCreateBefore({}, null)).rejects.toMatchObject({
      message: "signup_disabled",
    })
    expect(tenantSignUpDisabledMock).toHaveBeenCalledWith("tenant-a")
  })

  test("a tenant that disabled sign-up ignores a valid invitation cookie", async () => {
    vi.stubEnv("AUTH_DISABLE_SIGNUP", "true")
    tenantSignUpDisabledMock.mockResolvedValue(true)
    findActiveByCodeMock.mockResolvedValue({ id: "inv" })
    const { userCreateBefore } = await getHooks()

    await expect(
      userCreateBefore({}, { getCookie: () => "valid-invite" }),
    ).rejects.toMatchObject({ message: "signup_disabled" })
  })

  test.each([
    "false",
    "true",
  ])("the tenant owner can create an account on a closed tenant (AUTH_DISABLE_SIGNUP=%s)", async (envLockdown) => {
    vi.stubEnv("AUTH_DISABLE_SIGNUP", envLockdown)
    tenantSignUpDisabledMock.mockResolvedValue(true)
    provisionedByOwnerMock.mockReturnValue(true)
    const { userCreateBefore } = await getHooks()

    await expect(
      userCreateBefore({ email: "new@example.com" }, null),
    ).resolves.toBeUndefined()
    expect(tryConsumeMock).toHaveBeenCalledTimes(1)
  })

  test("the env lockdown is lifted only for the tenant owner", async () => {
    vi.stubEnv("AUTH_DISABLE_SIGNUP", "true")
    const { userCreateBefore } = await getHooks()

    await expect(userCreateBefore({}, null)).rejects.toMatchObject({
      message: "signup_disabled",
    })

    provisionedByOwnerMock.mockReturnValue(true)
    await expect(userCreateBefore({}, null)).resolves.toBeUndefined()
  })

  test("the tenant owner still needs a ready default plan", async () => {
    provisionedByOwnerMock.mockReturnValue(true)
    isPlanReadyMock.mockResolvedValue(false)
    const { userCreateBefore } = await getHooks()

    await expect(
      userCreateBefore({ email: "new@example.com" }, null),
    ).rejects.toMatchObject({ body: { message: "no_default_plan" } })
    expect(tryConsumeMock).not.toHaveBeenCalled()
  })

  test("the tenant owner still needs a free sub-account slot", async () => {
    provisionedByOwnerMock.mockReturnValue(true)
    tryConsumeMock.mockResolvedValue({ ok: false, reason: "limitReached" })
    const { userCreateBefore } = await getHooks()

    await expect(
      userCreateBefore({ email: "new@example.com" }, null),
    ).rejects.toMatchObject({ body: { message: "sub_accounts_limit_reached" } })
  })

  test("the tenant owner cannot re-create the owner email", async () => {
    provisionedByOwnerMock.mockReturnValue(true)
    const { ChatbotXException } = await import("@chatbotx.io/business/errors")
    assertOwnerEmailMock.mockRejectedValue(
      Object.assign(Object.create(ChatbotXException.prototype), {
        code: "tenantOwnerEmailReserved",
      }),
    )
    const { userCreateBefore } = await getHooks()

    await expect(
      userCreateBefore({ email: "owner@example.com" }, null),
    ).rejects.toMatchObject({ body: { message: "tenantOwnerEmailReserved" } })
    expect(tryConsumeMock).not.toHaveBeenCalled()
  })

  test("an enabled tenant keeps the env lockdown behaviour", async () => {
    vi.stubEnv("AUTH_DISABLE_SIGNUP", "true")
    findActiveByCodeMock.mockResolvedValue({ id: "inv" })
    const { userCreateBefore } = await getHooks()

    await expect(
      userCreateBefore({}, { getCookie: () => "valid-invite" }),
    ).resolves.toBeUndefined()
  })

  test("rejects non-anonymous user creation without an active invitation", async () => {
    vi.stubEnv("AUTH_DISABLE_SIGNUP", "true")
    findActiveByCodeMock.mockResolvedValue(null)
    const { userCreateBefore } = await getHooks()

    await expect(userCreateBefore({}, null)).rejects.toMatchObject({
      message: "signup_disabled",
    })
  })

  test("keeps anonymous sessions available during signup lockdown", async () => {
    vi.stubEnv("AUTH_DISABLE_SIGNUP", "true")
    const { userCreateBefore } = await getHooks()

    await expect(
      userCreateBefore({ isAnonymous: true }, null),
    ).resolves.toBeUndefined()
  })

  test("allows only a live invitation cookie during signup lockdown", async () => {
    vi.stubEnv("AUTH_DISABLE_SIGNUP", "true")
    const { userCreateBefore } = await getHooks()
    const context = { getCookie: () => "invite-code" }

    findActiveByCodeMock.mockResolvedValue({ id: "invite" })
    await expect(userCreateBefore({}, context)).resolves.toBeUndefined()
    expect(findActiveByCodeMock).toHaveBeenLastCalledWith("invite-code", {
      tenantId: "tenant-a",
    })

    findActiveByCodeMock.mockResolvedValue(null)
    await expect(userCreateBefore({}, context)).rejects.toMatchObject({
      message: "signup_disabled",
    })
  })

  test("rejects a cookie whose invitation belongs to a different tenant", async () => {
    vi.stubEnv("AUTH_DISABLE_SIGNUP", "true")
    findActiveByCodeMock.mockResolvedValue(null)
    const { userCreateBefore } = await getHooks()

    await expect(
      userCreateBefore({}, { getCookie: () => "other-tenant-invite" }),
    ).rejects.toMatchObject({ message: "signup_disabled" })
    expect(findActiveByCodeMock).toHaveBeenCalledWith("other-tenant-invite", {
      tenantId: "tenant-a",
    })
  })

  test("blocks email signup but leaves existing email sign-in alone", async () => {
    vi.stubEnv("AUTH_DISABLE_SIGNUP", "true")
    const { emailRequestBefore } = await getHooks()
    const context = {
      body: { email: "new@example.com" },
      getCookie: () => undefined,
    }

    await expect(
      emailRequestBefore({ ...context, path: "/sign-up/email" }),
    ).rejects.toMatchObject({ message: "Sign-up is disabled" })
    await expect(
      emailRequestBefore({ ...context, path: "/sign-in/email" }),
    ).resolves.toBeUndefined()
  })
  test.each([
    "/sign-in/social",
    "/link-social",
  ])("blocks Apple from the web auth entry point %s", async (path) => {
    const { emailRequestBefore } = await getHooks()

    await expect(
      emailRequestBefore({
        path,
        body: { provider: "apple", idToken: "captured-token" },
        getCookie: () => undefined,
      }),
    ).rejects.toMatchObject({
      statusCode: 404,
      body: { code: "PROVIDER_NOT_ENABLED" },
    })
  })

  test("blocks Apple web social sign-in without an ID token", async () => {
    const { emailRequestBefore } = await getHooks()

    await expect(
      emailRequestBefore({
        path: "/sign-in/social",
        body: { provider: "apple" },
        getCookie: () => undefined,
      }),
    ).rejects.toMatchObject({
      statusCode: 404,
      body: { code: "PROVIDER_NOT_ENABLED" },
    })
  })

  test("blocks Apple from the routed callback entry point", async () => {
    const { emailRequestBefore } = await getHooks()

    await expect(
      emailRequestBefore({
        path: "/callback/:id",
        params: { id: "apple" },
        getCookie: () => undefined,
      }),
    ).rejects.toMatchObject({
      statusCode: 404,
      body: { code: "PROVIDER_NOT_ENABLED" },
    })
  })

  test("leaves Google web social sign-in enabled", async () => {
    const { emailRequestBefore } = await getHooks()

    await expect(
      emailRequestBefore({
        path: "/sign-in/social",
        body: { provider: "google" },
        getCookie: () => undefined,
      }),
    ).resolves.toBeUndefined()
  })

  test("allows /sign-up/email through the middleware hook when the request carries a live invitation cookie", async () => {
    // The middleware's real `ctx` (better-call's internal endpoint context)
    // always derives `getCookie` from the request's `Cookie` header itself —
    // it ignores any `getCookie` passed in, unlike the db-hook context used
    // above. A fake `getCookie` here would pass without proving the real
    // middleware context can read the cookie at all.
    vi.stubEnv("AUTH_DISABLE_SIGNUP", "true")
    findActiveByCodeMock.mockResolvedValue({ id: "invite" })
    const { emailRequestBefore } = await getHooks()

    await expect(
      emailRequestBefore({
        path: "/sign-up/email",
        body: { email: "new@example.com" },
        getCookie: () => undefined,
        headers: new Headers({ cookie: "chatbotx_invitation=invite-code" }),
      }),
    ).resolves.toBeUndefined()
    expect(findActiveByCodeMock).toHaveBeenLastCalledWith("invite-code", {
      tenantId: "tenant-a",
    })
  })
})
