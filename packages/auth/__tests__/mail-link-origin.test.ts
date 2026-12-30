import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => {
  process.env.NEXT_PUBLIC_BUILDER_URL = "https://app.example.com"
  return {
    betterAuth: vi.fn((config: Record<string, unknown>) => config),
    findActiveByDomain: vi.fn(),
    tenantFindById: vi.fn(),
    sendMagicLink: vi.fn(),
    sendResetPassword: vi.fn(),
    sendSignUpVerification: vi.fn(),
  }
})

vi.mock("better-auth", async () => ({
  ...(await vi.importActual<typeof import("better-auth")>("better-auth")),
  betterAuth: mocks.betterAuth,
}))
vi.mock("better-auth/adapters/drizzle", () => ({ drizzleAdapter: () => ({}) }))
vi.mock("better-auth/next-js", () => ({ nextCookies: () => ({ id: "nc" }) }))
vi.mock("better-auth/plugins", () => ({
  anonymous: () => ({ id: "anonymous" }),
  bearer: () => ({ id: "bearer" }),
  genericOAuth: () => ({ id: "generic-oauth" }),
  jwt: () => ({ id: "jwt" }),
  magicLink: (options: unknown) => ({ id: "magic-link", options }),
  oneTimeToken: () => ({ id: "one-time-token" }),
}))
vi.mock("@better-auth/mcp", () => ({ mcp: () => ({ id: "mcp" }) }))
vi.mock("@chatbotx.io/database/client", () => ({
  db: {
    query: { userModel: { findFirst: async () => ({ name: "Sub" }) } },
  },
}))
vi.mock("@chatbotx.io/database/schema", () => ({
  ROOT_TENANT_ID: "1",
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
  customDomainService: { findActiveByDomain: mocks.findActiveByDomain },
}))
vi.mock("@chatbotx.io/business/tenant", () => ({
  tenantService: { findById: mocks.tenantFindById },
}))
vi.mock("@chatbotx.io/business/platform-credential", () => ({
  platformCredentialService: { findDecryptedForUser: vi.fn() },
}))
vi.mock("@chatbotx.io/business/platform/settings", () => ({
  resolveTenantSettingsByDomain: async () => ({ name: "Brand" }),
}))
vi.mock("@chatbotx.io/business/platform/smtp", () => ({
  resolvePlatformSmtpTransport: async () => null,
  toSmtpTransport: vi.fn(),
}))
vi.mock("@chatbotx.io/business/invitation", () => ({}))
vi.mock("@chatbotx.io/business/account-api-token", () => ({
  accountApiTokenService: { deleteAllForUser: vi.fn() },
}))
vi.mock("@chatbotx.io/business/device-token", () => ({
  deviceTokenService: { deleteAllForUser: vi.fn() },
}))
vi.mock("@chatbotx.io/business/mobile-auth", () => ({}))
vi.mock("@chatbotx.io/business/user-quota", () => ({}))
vi.mock("@chatbotx.io/business/quota-enforcement", () => ({}))
vi.mock("@chatbotx.io/business/user", () => ({}))
vi.mock("@chatbotx.io/business/workspace", () => ({}))
vi.mock("@chatbotx.io/mail", () => ({
  DEFAULT_FORGOT_PASSWORD_SUBJECT: "reset",
  DEFAULT_MAGIC_LINK_SUBJECT: "magic",
  DEFAULT_SIGNUP_SUBJECT: "signup",
  sendMagicLink: mocks.sendMagicLink,
  sendResetPassword: mocks.sendResetPassword,
  sendSignUpVerification: mocks.sendSignUpVerification,
}))

type Send = (data: object, request: Request) => Promise<void>

type CapturedConfig = {
  emailAndPassword: { sendResetPassword: Send }
  emailVerification: { sendVerificationEmail: Send }
  plugins: { id: string; options?: { sendMagicLink: Send } }[]
}

const loadConfig = async (): Promise<CapturedConfig> => {
  const { createAuth } = await import("../src/server")
  createAuth({})
  return mocks.betterAuth.mock.calls.at(-1)?.[0] as unknown as CapturedConfig
}

const user = { id: "10", email: "a@b.test", name: "Victim" }

// What better-auth hands the callback: its own base URL, which must not matter.
const url =
  "http://internal.example:8080/api/auth/action/tok?callbackURL=%2Fdone"

const MAILS = [
  {
    mail: "reset password",
    linkProp: "resetPasswordUrl",
    sender: mocks.sendResetPassword,
    send: (config: CapturedConfig, request: Request) =>
      config.emailAndPassword.sendResetPassword({ user, url }, request),
  },
  {
    mail: "email verification",
    linkProp: "verificationUrl",
    sender: mocks.sendSignUpVerification,
    send: (config: CapturedConfig, request: Request) =>
      config.emailVerification.sendVerificationEmail({ user, url }, request),
  },
  {
    mail: "magic link",
    linkProp: "magicUrl",
    sender: mocks.sendMagicLink,
    send: (config: CapturedConfig, request: Request) =>
      config.plugins
        .find(({ id }) => id === "magic-link")
        ?.options?.sendMagicLink({ email: user.email, url }, request),
  },
]

const BUILDER = "https://app.example.com"
const BRAND = "https://brand.example.com"

// [case, headers, expected origin, tenant the request is bound to (default "2")]
const CASES: [string, Record<string, string>, string, string?][] = [
  ["a forged Forwarded host", { forwarded: "host=evil.example" }, BUILDER],
  [
    "a forged X-Forwarded-Host",
    { "x-forwarded-host": "evil.example" },
    BUILDER,
  ],
  [
    "a Forwarded host overriding a correct X-Forwarded-Host",
    {
      forwarded: "host=evil.example",
      "x-forwarded-host": "brand.example.com",
    },
    BUILDER,
  ],
  ["a forged Host", { host: "evil.example" }, BUILDER],
  ["an unparsable host", { "x-forwarded-host": "evil example" }, BUILDER],
  [
    "an active custom domain",
    { "x-forwarded-host": "brand.example.com" },
    BRAND,
  ],
  [
    "an active custom domain over http",
    { forwarded: "host=brand.example.com;proto=http" },
    BUILDER,
  ],
  [
    "an active custom domain on another port",
    { "x-forwarded-host": "brand.example.com:8443" },
    BUILDER,
  ],
  [
    "a suspended tenant's domain",
    { "x-forwarded-host": "suspended.example.com" },
    BUILDER,
    "3",
  ],
  [
    "a userinfo prefix on a custom domain",
    { "x-forwarded-host": "x@brand.example.com" },
    BUILDER,
  ],
  [
    "another tenant's custom domain",
    { "x-forwarded-host": "brand.example.com" },
    BUILDER,
    "4",
  ],
  [
    "a forged host beside a real x-domain",
    { "x-domain": "brand.example.com", "x-forwarded-host": "evil.example" },
    BUILDER,
  ],
  [
    "the builder host over http",
    { forwarded: "host=app.example.com;proto=http" },
    BUILDER,
  ],
]

describe.each(MAILS)("$mail mail link", ({ send, sender, linkProp }) => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.findActiveByDomain.mockImplementation((domain: string) =>
      Promise.resolve(
        {
          "brand.example.com": { tenantId: "2" },
          "suspended.example.com": { tenantId: "3" },
        }[domain],
      ),
    )
    mocks.tenantFindById.mockImplementation((id: string) =>
      Promise.resolve({ status: id === "2" ? "active" : "suspended" }),
    )
  })

  test.each(CASES)("handles %s", async (_n, headers, origin, tenant = "2") => {
    const { withTenant } = await import("../src/tenant-context")
    const config = await loadConfig()
    const request = new Request(`${BUILDER}/api/auth/action`, { headers })

    await withTenant(tenant, () => send(config, request))

    expect(sender).toHaveBeenCalledTimes(1)
    const props = sender.mock.calls[0]?.[1] as Record<string, string>
    expect(props[linkProp]).toBe(
      `${origin}/api/auth/action/tok?callbackURL=%2Fdone`,
    )
    expect(props.brandUrl).toBe(`${origin}/`)
  })
})
