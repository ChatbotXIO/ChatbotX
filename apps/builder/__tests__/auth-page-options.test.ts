// @vitest-environment node
import { beforeEach, describe, expect, test, vi } from "vitest"

const isSignUpDisabled = vi.fn()
const resolveGenericOAuthConfig = vi.fn()
const warnIfGenericOAuthUnlicensed = vi.fn()
vi.mock("@chatbotx.io/auth/server", () => ({
  isSignUpDisabled: () => isSignUpDisabled(),
  resolveGenericOAuthConfig: () => resolveGenericOAuthConfig(),
  warnIfGenericOAuthUnlicensed: (isLicensed: boolean) =>
    warnIfGenericOAuthUnlicensed(isLicensed),
  SOCIAL_PROVIDERS: ["google", "facebook"] as const,
}))

const resolveTenantByDomain = vi.fn()
vi.mock("@chatbotx.io/auth/tenant", () => ({ resolveTenantByDomain }))

const hasLicenseFeature = vi.fn()
const tenantSignUpDisabled = vi.fn()
vi.mock("@chatbotx.io/business", () => ({
  hasLicenseFeature: (feature: string) => hasLicenseFeature(feature),
  tenantService: {
    isSignUpDisabled: (tenantId: string) => tenantSignUpDisabled(tenantId),
  },
}))

vi.mock("@/env", () => ({
  env: {
    NEXT_PUBLIC_AUTH_OAUTH_DISPLAY_NAME: undefined,
    NEXT_PUBLIC_AUTH_OAUTH_LOGO_URL: undefined,
  },
}))

const resolveInvitationFromCookie = vi.fn()
vi.mock("@/features/invitations/lib/invitation-cookie", () => ({
  resolveInvitationFromCookie: (tenantId: string) =>
    resolveInvitationFromCookie(tenantId),
}))

const resolveEnabledProvidersForDomain = vi.fn()
vi.mock("@/lib/auth/auth-instances", () => ({
  resolveEnabledProvidersForDomain: (
    domain: string,
    providers: readonly string[],
  ) => resolveEnabledProvidersForDomain(domain, providers),
}))

const getDomainFromHeader = vi.fn()
vi.mock("@chatbotx.io/database/schema", () => ({ ROOT_TENANT_ID: "1" }))

vi.mock("@/lib/domain", () => ({ getDomainFromHeader }))

const { resolveAuthPageOptions, resolveGenericOAuthButton } = await import(
  "../src/lib/auth/auth-page-options"
)

beforeEach(() => {
  vi.clearAllMocks()
  getDomainFromHeader.mockResolvedValue("chat.acme.com")
  resolveTenantByDomain.mockResolvedValue("tenant-acme")
  resolveEnabledProvidersForDomain.mockResolvedValue(["google"])
  resolveInvitationFromCookie.mockResolvedValue(null)
  isSignUpDisabled.mockReturnValue(false)
  tenantSignUpDisabled.mockResolvedValue(false)
  resolveGenericOAuthConfig.mockReturnValue(null)
  hasLicenseFeature.mockResolvedValue(true)
})

describe("resolveGenericOAuthButton", () => {
  test("is null when no OIDC provider is configured, even when licensed", async () => {
    resolveGenericOAuthConfig.mockReturnValue(null)
    hasLicenseFeature.mockResolvedValue(true)

    await expect(resolveGenericOAuthButton()).resolves.toBeNull()
    expect(warnIfGenericOAuthUnlicensed).toHaveBeenCalledWith(true)
  })

  test("is null when configured but the license does not grant sso", async () => {
    resolveGenericOAuthConfig.mockReturnValue({ providerId: "oidc" })
    hasLicenseFeature.mockResolvedValue(false)

    await expect(resolveGenericOAuthButton()).resolves.toBeNull()
    expect(warnIfGenericOAuthUnlicensed).toHaveBeenCalledWith(false)
  })

  test("renders the button when configured and licensed", async () => {
    resolveGenericOAuthConfig.mockReturnValue({ providerId: "oidc" })
    hasLicenseFeature.mockResolvedValue(true)

    await expect(resolveGenericOAuthButton()).resolves.toEqual({
      displayName: "SSO",
      logoUrl: undefined,
    })
    expect(hasLicenseFeature).toHaveBeenCalledWith("sso")
  })
})

describe("resolveAuthPageOptions — signUpAllowed", () => {
  test("is true when signup is not disabled, regardless of any invitation", async () => {
    isSignUpDisabled.mockReturnValue(false)
    resolveInvitationFromCookie.mockResolvedValue(null)

    const options = await resolveAuthPageOptions()

    expect(options.signUpAllowed).toBe(true)
  })

  test("is false when signup is disabled and there is no live invitation cookie", async () => {
    isSignUpDisabled.mockReturnValue(true)
    resolveInvitationFromCookie.mockResolvedValue(null)

    const options = await resolveAuthPageOptions()

    expect(options.signUpAllowed).toBe(false)
  })

  test("is true when signup is disabled but a live invitation cookie is present", async () => {
    isSignUpDisabled.mockReturnValue(true)
    resolveInvitationFromCookie.mockResolvedValue({ id: "invite" })

    const options = await resolveAuthPageOptions()

    expect(options.signUpAllowed).toBe(true)
    expect(resolveInvitationFromCookie).toHaveBeenCalledWith("tenant-acme")
  })
})

describe("resolveAuthPageOptions — tenant sign-up switch", () => {
  test("a tenant that disabled sign-up blocks it, even with an invitation", async () => {
    tenantSignUpDisabled.mockResolvedValue(true)
    isSignUpDisabled.mockReturnValue(false)
    resolveInvitationFromCookie.mockResolvedValue({ id: "invite" })

    const options = await resolveAuthPageOptions()

    expect(options.signUpAllowed).toBe(false)
    expect(tenantSignUpDisabled).toHaveBeenCalledWith("tenant-acme")
  })

  test("an enabled tenant keeps the env and invitation behaviour", async () => {
    tenantSignUpDisabled.mockResolvedValue(false)
    isSignUpDisabled.mockReturnValue(true)
    resolveInvitationFromCookie.mockResolvedValue(null)
    await expect(resolveAuthPageOptions()).resolves.toMatchObject({
      signUpAllowed: false,
    })

    resolveInvitationFromCookie.mockResolvedValue({ id: "invite" })
    await expect(resolveAuthPageOptions()).resolves.toMatchObject({
      signUpAllowed: true,
    })
  })
})

describe("resolveAuthPageOptions — MCP OAuth resume", () => {
  test("hides social and SSO buttons on a tenant host", async () => {
    resolveGenericOAuthConfig.mockReturnValue({ providerId: "oidc" })

    const options = await resolveAuthPageOptions({ oauthResume: true })

    expect(options.enabledProviders).toEqual([])
    expect(options.genericOAuth).toBeNull()
  })

  test("keeps them on the platform host", async () => {
    resolveTenantByDomain.mockResolvedValue("1")

    const options = await resolveAuthPageOptions({ oauthResume: true })

    expect(options.enabledProviders).toEqual(["google"])
  })

  test("keeps them on a tenant host outside the OAuth flow", async () => {
    const options = await resolveAuthPageOptions()

    expect(options.enabledProviders).toEqual(["google"])
  })
})
