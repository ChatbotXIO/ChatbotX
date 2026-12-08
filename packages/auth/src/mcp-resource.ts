import {
  oauthProviderAuthServerMetadata,
  verifyOAuthQueryParams,
} from "@better-auth/oauth-provider"
import { oauthProviderResourceClient } from "@better-auth/oauth-provider/resource-client"
import { ROOT_TENANT_ID } from "@chatbotx.io/database/schema"
import { isAPIError } from "better-auth/api"
import { decodeJwt } from "jose"
import {
  env,
  getMcpProfileResourceUrls,
  getMcpResourceUrl,
  getMcpResourceUrlForOrigin,
} from "./keys"
import { logger } from "./logger"
import type { Auth } from "./server"
import { resolveTenantByDomain } from "./tenant-context"

export type McpAccessTokenSubject = {
  /** The supported resource this token was issued for. */
  audience: string
  clientId: string
  issuer: string
  /** Tenant the token's issuing origin belongs to (`ROOT_TENANT_ID` = platform). */
  tenantId: string
  userId: string
}

// jose error codes that signal a JWKS fetch/config problem rather than a bad
// token; those must surface as server errors, not as a 401.
const JWKS_INFRASTRUCTURE_ERROR_CODES = new Set([
  "ERR_JWKS_TIMEOUT",
  "ERR_JWKS_INVALID",
  "ERR_JWKS_MULTIPLE_MATCHING_KEYS",
])

export class McpTokenVerificationUnavailableError extends Error {
  constructor(options?: ErrorOptions) {
    super("MCP token verification is temporarily unavailable", options)
    this.name = "McpTokenVerificationUnavailableError"
  }
}

const isJwksInfrastructureError = (error: unknown): boolean => {
  const code = (error as { code?: unknown } | null)?.code
  return typeof code === "string" && JWKS_INFRASTRUCTURE_ERROR_CODES.has(code)
}

const isInvalidTokenError = (error: unknown): boolean => {
  // Better Auth wraps an expired, mis-signed, or wrong-audience token in an
  // UNAUTHORIZED APIError (which has no jose `code`); JWKS infrastructure
  // errors escape as raw jose errors and fall through to the check below.
  if (isAPIError(error)) {
    return error.status === "UNAUTHORIZED"
  }
  const code = (error as { code?: unknown } | null)?.code
  return (
    typeof code === "string" &&
    code.startsWith("ERR_J") &&
    !JWKS_INFRASTRUCTURE_ERROR_CODES.has(code)
  )
}

const readUnverifiedIssuer = (accessToken: string): string | null => {
  try {
    const { iss } = decodeJwt(accessToken)
    return typeof iss === "string" ? iss : null
  } catch {
    return null
  }
}

type VerificationTarget = {
  audiences: string[]
  issuer: string
  tenantId: string
}

/**
 * Picks what the token must be verified against. A token whose (unverified)
 * `iss` is the platform origin keeps the platform audiences; any other issuer
 * must be the origin of an active reseller custom domain and is verified only
 * against that domain's own `/mcp` audience. The signature is still checked
 * against the shared JWKS, so a forged `iss` cannot pass.
 */
const resolveVerificationTarget = async (
  accessToken: string,
  platformOrigin: string,
): Promise<VerificationTarget | null> => {
  const iss = readUnverifiedIssuer(accessToken)
  if (!iss || iss === platformOrigin) {
    return {
      audiences: [getMcpResourceUrl(), ...getMcpProfileResourceUrls()],
      issuer: platformOrigin,
      tenantId: ROOT_TENANT_ID,
    }
  }

  let origin: URL
  try {
    origin = new URL(iss)
  } catch {
    return null
  }
  if (origin.origin !== iss) {
    return null
  }
  const tenantId = await resolveTenantByDomain(origin.hostname.toLowerCase())
  if (tenantId === ROOT_TENANT_ID) {
    return null
  }
  try {
    return {
      audiences: [getMcpResourceUrlForOrigin(iss)],
      issuer: iss,
      tenantId,
    }
  } catch {
    return null
  }
}

/**
 * Verifies an MCP OAuth access token (signature, issuer, audience, expiry).
 * Returns null when the token itself is malformed, expired, or for another
 * audience; infrastructure failures are rethrown.
 */
export const verifyMcpAccessToken = async (
  auth: Auth,
  accessToken: string,
): Promise<McpAccessTokenSubject | null> => {
  // The resource client only derives issuer/JWKS from a static string
  // `baseURL`; ours comes from BETTER_AUTH_URL, so pass the resolved one — the
  // same `ctx.context.baseURL` the provider signs `iss` with. Without
  // `jwksUrl` the token is never verified and every call is a 401. The JWKS is
  // shared by every instance, so custom-domain tokens verify against the same
  // internal URL (never through the custom domain).
  const { baseURL } = await auth.$context
  const target = await resolveVerificationTarget(
    accessToken,
    new URL(baseURL).origin,
  )
  if (!target) {
    return null
  }
  const supportedAudiences = target.audiences
  const claims = await oauthProviderResourceClient(auth)
    .getActions()
    .verifyBearerToken(accessToken, {
      jwksUrl: `${baseURL}/jwks`,
      verifyOptions: {
        audience: supportedAudiences,
        issuer: target.issuer,
      },
    })
    .catch((error: unknown) => {
      if (isInvalidTokenError(error)) {
        return null
      }
      if (isJwksInfrastructureError(error)) {
        logger.error({ err: error }, "MCP JWKS verification unavailable")
        throw new McpTokenVerificationUnavailableError({ cause: error })
      }
      throw error
    })

  if (!claims) {
    return null
  }

  if (typeof claims.client_id !== "string" || typeof claims.sub !== "string") {
    return null
  }

  const tokenAudiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud]
  const matchedAudiences = supportedAudiences.filter((candidate) =>
    tokenAudiences.includes(candidate),
  )
  // Exactly one MCP audience: a token minted for several resources (RFC 8707
  // allows repeated `resource`) would otherwise let a connector-profile token
  // authenticate the default `/mcp` endpoint, or the reverse.
  const [audience] = matchedAudiences
  if (!audience || matchedAudiences.length > 1) {
    return null
  }

  return {
    audience,
    clientId: claims.client_id,
    issuer: target.issuer,
    tenantId: target.tenantId,
    userId: claims.sub,
  }
}

export const getMcpAuthorizationServerMetadata = (auth: Auth) =>
  oauthProviderAuthServerMetadata(auth, {
    headers: {
      "Access-Control-Allow-Origin": "*",
      "Cache-Control": "no-store",
    },
  })

export type McpConsentQuery = {
  clientId: string
  scopes: string[]
}

/**
 * Verify the signature and expiry Better Auth put on the consent-page query,
 * then return what the page and action need. Returns null for a forged,
 * expired, or incomplete query, so callers never trust an unverified client id.
 */
export const verifyMcpOAuthQuery = async (
  query: string,
): Promise<McpConsentQuery | null> => {
  if (!(await verifyOAuthQueryParams(query, env.BETTER_AUTH_SECRET))) {
    return null
  }

  const params = new URLSearchParams(query)
  const clientId = params.get("client_id")
  if (!clientId) {
    return null
  }

  return {
    clientId,
    scopes: params.get("scope")?.split(" ").filter(Boolean) ?? [],
  }
}
