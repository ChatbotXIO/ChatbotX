import { memoryAdapter } from "better-auth/adapters/memory"
import { createEmailVerificationToken } from "better-auth/api"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

/**
 * Whoever got into an account before anyone proved its mailbox loses that
 * access on the first proof, whichever path delivers it. The real better-auth
 * instance over HTTP; only the database, the mailer and the business services
 * are stand-ins.
 */
const tenant = vi.hoisted(() => ({ id: "1", ownerId: null as string | null }))
type Row = Record<string, unknown>

const {
  store,
  sendResetPassword,
  sendMagicLink,
  revokeAllForUser,
  deleteAllDevices,
  deleteAllAccountTokens,
} = vi.hoisted(() => ({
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
  sendMagicLink: vi.fn(
    async (_email: string, _props: { magicUrl: string }) => undefined,
  ),
  revokeAllForUser: vi.fn(async () => undefined),
  deleteAllDevices: vi.fn(async () => undefined),
  deleteAllAccountTokens: vi.fn(async () => undefined),
}))

vi.mock("better-auth/adapters/drizzle", () => ({
  drizzleAdapter: () => memoryAdapter(store),
}))
vi.mock("better-auth/next-js", () => ({
  nextCookies: () => ({ id: "next-cookies" }),
}))
// The magic-link sender only reads the recipient's name.
vi.mock("@chatbotx.io/database/client", () => ({
  db: {
    query: { userModel: { findFirst: vi.fn(async () => ({ name: "n" })) } },
  },
}))
vi.mock("@chatbotx.io/business/account-api-token", () => ({
  accountApiTokenService: { deleteAllForUser: deleteAllAccountTokens },
}))
vi.mock("@chatbotx.io/business/device-token", () => ({
  deviceTokenService: { deleteAllForUser: deleteAllDevices },
}))
vi.mock("@chatbotx.io/business/custom-domain", () => ({
  customDomainService: { listActiveDomains: vi.fn().mockResolvedValue([]) },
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
  getTenantId: () => tenant.id,
  resolveTenantOwnerId: async () => tenant.ownerId,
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
  sendMagicLink,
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
const grants = () => grantModels.flatMap((model) => store[model])
const providers = () => store.account.map((row) => row.providerId)

/** A not yet verified account that someone else already got into. */
const seed = ({ emailVerified = false, tenantId = "1" } = {}) => {
  store.user.push({ ...invitedUser(emailVerified), tenantId })
  store.account.push(socialAccount(), {
    ...socialAccount(),
    id: "acc-password",
    providerId: "credential",
    accountId: "u1",
    password: "sign-up-hash",
  })
  store.session.push(sessionRow("s1"))
  for (const model of grantModels) {
    store[model].push({ id: `${model}-1`, userId: "u1" })
  }
}

const setup = async () => {
  const { createAuth } = await import("../src/server")
  const auth = createAuth({})
  const get = (url: string) =>
    auth.handler(new Request(url, { headers: { origin: APP_URL } }))
  const post = (path: string, body: Row) =>
    auth.handler(
      new Request(`${APP_URL}/api/auth${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: APP_URL },
        body: JSON.stringify(body),
      }),
    )
  // Signed directly: no mail is sent to an already verified address, but a
  // link mailed earlier can still be opened.
  const verifyEmail = async () => {
    const { secret, baseURL } = await auth.$context
    const token = await createEmailVerificationToken(secret, EMAIL)
    return get(
      `${baseURL || `${APP_URL}/api/auth`}/verify-email?token=${token}`,
    )
  }
  const magicLink = async () => {
    await post("/sign-in/magic-link", { email: EMAIL })
    return get(sendMagicLink.mock.calls.at(-1)?.[1].magicUrl ?? "")
  }
  const resetPassword = async () => {
    await post("/request-password-reset", { email: EMAIL })
    const url = sendResetPassword.mock.calls.at(-1)?.[1].resetPasswordUrl
    const token = new URL(url ?? "").pathname.split("/").at(-1)
    return post("/reset-password", { token, newPassword: PASSWORD })
  }
  const socialClaim = async () => {
    const { claimUnverifiedAccountBeforeLink } = await import(
      "../src/claim-unverified-account"
    )
    const claims = Buffer.from('{"email_verified":true}').toString("base64url")
    await claimUnverifiedAccountBeforeLink(
      {
        userId: "u1",
        providerId: "google",
        accountId: "owner-sub",
        idToken: `h.${claims}.s`,
      } as never,
      { context: await auth.$context } as never,
    )
  }
  return { auth, verifyEmail, magicLink, resetPassword, socialClaim }
}

type Flows = Awaited<ReturnType<typeof setup>>

const paths: [string, (flows: Flows) => Promise<unknown>][] = [
  ["/verify-email", (flows) => flows.verifyEmail()],
  ["magic link", (flows) => flows.magicLink()],
  ["password reset", (flows) => flows.resetPassword()],
  ["social claim", (flows) => flows.socialClaim()],
]

beforeEach(() => {
  vi.clearAllMocks()
  tenant.id = "1"
  tenant.ownerId = null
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

describe.each(paths)("first verification through %s", (name, verify) => {
  const isEarlierSession = (row: Row) => row.id === "s1"

  test("ends every earlier access", async () => {
    seed()

    await verify(await setup())

    expect(store.user[0]?.emailVerified).toBe(true)
    expect(store.session.filter(isEarlierSession)).toEqual([])
    expect(grants()).toEqual([])
    expect(revokeAllForUser).toHaveBeenCalledWith({ userId: "u1" })
    expect(deleteAllDevices).toHaveBeenCalledWith({ userId: "u1" })
    expect(deleteAllAccountTokens).toHaveBeenCalledWith({ userId: "u1" })
    // Before the account rows are removed, and again after.
    expect(deleteAllDevices).toHaveBeenCalledTimes(2)
    expect(store.account.map((row) => row.id)).not.toContain("acc-google")
    if (name === "/verify-email") {
      expect(providers()).toEqual(["credential"])
    }
  })

  test("keeps a reseller sub-account's API tokens", async () => {
    tenant.id = "t2"
    seed({ tenantId: "t2" })

    await verify(await setup())

    expect(store.user[0]?.emailVerified).toBe(true)
    expect(deleteAllDevices).toHaveBeenCalledWith({ userId: "u1" })
    expect(deleteAllAccountTokens).not.toHaveBeenCalled()
  })

  test("leaves a verified user alone", async () => {
    seed({ emailVerified: true })

    await verify(await setup())

    expect(store.session.filter(isEarlierSession)).toHaveLength(1)
    expect(grants()).toHaveLength(3)
    expect(deleteAllDevices).not.toHaveBeenCalled()
    expect(deleteAllAccountTokens).not.toHaveBeenCalled()
  })
})

test.each(
  paths,
)("a failed cleanup through %s leaves the user unverified", async (_name, verify) => {
  seed()
  deleteAllDevices.mockRejectedValueOnce(new Error("database unavailable"))

  const outcome = await verify(await setup()).catch((error: unknown) => error)

  expect(store.user[0]?.emailVerified).toBe(false)
  expect(outcome).not.toMatchObject({ status: 200 })
  // Still there, so a retry finds another account and cleans up again.
  expect(providers()).toContain("google")
})

test("/verify-email verifies only the account of the tenant it runs in", async () => {
  seed()
  store.user.push({ ...invitedUser(false), id: "u2", tenantId: "t2" })
  tenant.id = "t2"

  await (await setup()).verifyEmail()

  expect(store.user.map((row) => [row.id, row.emailVerified])).toEqual([
    ["u1", false],
    ["u2", true],
  ])
})

test("/verify-email verifies a reseller owner on their own domain", async () => {
  seed()
  tenant.id = "t2"
  tenant.ownerId = "u1"

  await (await setup()).verifyEmail()

  expect(store.user[0]?.emailVerified).toBe(true)
})

test("an expired magic link removes nothing", async () => {
  seed()
  store.verification.push({
    id: "v1",
    identifier: "magic-link:stale",
    value: JSON.stringify({ type: "magic-link", email: EMAIL }),
    expiresAt: new Date(Date.now() - 1000),
  })
  await setup().then(({ auth }) =>
    auth.handler(
      new Request(`${APP_URL}/api/auth/magic-link/verify?token=stale`),
    ),
  )

  expect(providers()).toEqual(["google", "credential"])
  expect(store.session).toHaveLength(1)
})
