import type { SocialProvider } from "@chatbotx.io/auth/server"
import {
  isSignUpDisabled,
  resolveGenericOAuthConfig,
  SOCIAL_PROVIDERS,
  warnIfGenericOAuthUnlicensed,
} from "@chatbotx.io/auth/server"
import { resolveTenantByDomain } from "@chatbotx.io/auth/tenant"
import { hasLicenseFeature, tenantService } from "@chatbotx.io/business"
import {
  type LegalLinks,
  tenantLegalPagesService,
} from "@chatbotx.io/business/tenant-legal-pages"
import { ROOT_TENANT_ID } from "@chatbotx.io/database/schema"
import { env } from "@/env"
import { resolveInvitationFromCookie } from "@/features/invitations/lib/invitation-cookie"
import { resolveEnabledProvidersForDomain } from "@/lib/auth/auth-instances"
import { getDomainFromHeader } from "@/lib/domain"

export type GenericOAuthButton = {
  displayName: string
  logoUrl?: string
}

/** The IdP button to render, or `null` when unconfigured or unlicensed. */
export const resolveGenericOAuthButton =
  async (): Promise<GenericOAuthButton | null> => {
    const isLicensed = await hasLicenseFeature("sso")
    warnIfGenericOAuthUnlicensed(isLicensed)
    if (!(resolveGenericOAuthConfig() && isLicensed)) {
      return null
    }

    return {
      displayName: env.NEXT_PUBLIC_AUTH_OAUTH_DISPLAY_NAME ?? "SSO",
      logoUrl: env.NEXT_PUBLIC_AUTH_OAUTH_LOGO_URL,
    }
  }

/**
 * Whether the sign-in page was reached mid-MCP-OAuth (the signed authorize
 * query is forwarded as `client_id` + `sig`).
 */
export const isOAuthResumeQuery = (
  searchParams: Record<string, string | string[] | undefined>,
): boolean => Boolean(searchParams.client_id && searchParams.sig)

export const resolveAuthPageOptions = async (
  options: { oauthResume?: boolean } = {},
): Promise<{
  enabledProviders: SocialProvider[]
  genericOAuth: GenericOAuthButton | null
  hostedLegalLinks: LegalLinks | null
  signUpAllowed: boolean
}> => {
  const domain = await getDomainFromHeader()
  const tenantId = await resolveTenantByDomain(domain)
  // Known limitation: social sign-in resumes in `/callback/:id` on an instance
  // that only knows the platform MCP resource, so on a reseller domain it is
  // hidden for the MCP OAuth flow (email/password and magic link still work).
  const hideSocial = Boolean(options.oauthResume) && tenantId !== ROOT_TENANT_ID
  const [
    resolvedProviders,
    resolvedGenericOAuth,
    invitation,
    tenantDisabled,
    hostedLegalLinks,
  ] = await Promise.all([
    resolveEnabledProvidersForDomain(domain, SOCIAL_PROVIDERS),
    resolveGenericOAuthButton(),
    resolveInvitationFromCookie(tenantId),
    tenantService.isSignUpDisabled(tenantId),
    tenantLegalPagesService.resolveHostedLinks(domain),
  ])

  const enabledProviders = hideSocial ? [] : resolvedProviders
  const genericOAuth = hideSocial ? null : resolvedGenericOAuth

  return {
    enabledProviders,
    genericOAuth,
    hostedLegalLinks,
    signUpAllowed:
      !tenantDisabled && (!isSignUpDisabled() || Boolean(invitation)),
  }
}
