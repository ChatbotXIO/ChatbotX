import type { IncomingMessage } from "node:http"
import { env } from "./env"
import { resolveHeaderValue } from "./http-headers"

// Keep in sync with MCP_OAUTH_SCOPES in packages/auth/src/mcp-config.ts;
// mcp-server does not depend on @chatbotx.io/auth.
const oauthScopes = ["openid", "profile", "email", "offline_access"]
export const protectedResourcePrefix = "/.well-known/oauth-protected-resource"
const apiPathSuffixPattern = /\/api\/?$/
const trailingSlashPattern = /\/$/

/**
 * With `CHATBOTX_MCP_MULTI_HOST`, the public origin of a request that came in
 * on a host other than the platform's (`CHATBOTX_MCP_PUBLIC_URL`), from the
 * proxy's forwarded headers; otherwise null. Only the first forwarded value
 * counts and it must parse as a bare `https` origin on the default port.
 */
const resolveCustomHostOrigin = (req: IncomingMessage): string | null => {
  const publicUrl = env.CHATBOTX_MCP_PUBLIC_URL
  if (!(env.CHATBOTX_MCP_MULTI_HOST && publicUrl)) {
    return null
  }
  const host = resolveHeaderValue(req.headers["x-forwarded-host"])
    .split(",")[0]
    ?.trim()
  if (!host) {
    return null
  }
  const protocol =
    resolveHeaderValue(req.headers["x-forwarded-proto"])
      .split(",")[0]
      ?.trim() || "https"
  let origin: URL
  try {
    origin = new URL(`${protocol}://${host}`)
  } catch {
    return null
  }
  if (origin.host === new URL(publicUrl).host) {
    return null
  }
  // The builder only issues custom-domain tokens for `https` on the default
  // port, so any other origin cannot have a matching audience.
  if (origin.protocol !== "https:" || origin.port !== "") {
    return null
  }
  return origin.origin
}

/** Whether the request arrived on a reseller custom domain (multi-host only). */
export const isCustomHostRequest = (req: IncomingMessage): boolean =>
  resolveCustomHostOrigin(req) !== null

const resolveIssuer = (req: IncomingMessage) =>
  resolveCustomHostOrigin(req) ??
  (
    env.CHATBOTX_MCP_OAUTH_ISSUER ??
    env.CHATBOTX_API_URL.replace(apiPathSuffixPattern, "")
  ).replace(trailingSlashPattern, "")

const platformOrigin = (req: IncomingMessage): string => {
  const publicUrl = env.CHATBOTX_MCP_PUBLIC_URL
  if (publicUrl) {
    return new URL(publicUrl).origin
  }

  const protocol =
    resolveHeaderValue(req.headers["x-forwarded-proto"]) || "http"
  const host =
    resolveHeaderValue(req.headers["x-forwarded-host"]) ||
    resolveHeaderValue(req.headers.host) ||
    "localhost"
  return `${protocol}://${host}`
}

const resolvePublicOrigin = (req: IncomingMessage): string =>
  resolveCustomHostOrigin(req) ?? platformOrigin(req)

export const resolveMcpResourceUrl = (req: IncomingMessage): string =>
  new URL("/mcp", resolvePublicOrigin(req))
    .toString()
    .replace(trailingSlashPattern, "")

const resolveMetadataUrl = (req: IncomingMessage, pathSuffix: string): string =>
  new URL(pathSuffix, resolvePublicOrigin(req)).toString()

/**
 * Connector profiles with their own path, OAuth resource and token audience
 * (`<origin>/mcp/<profile>`). Keep in sync with MCP_CONNECTOR_PROFILES in
 * packages/auth/src/keys.ts; mcp-server does not depend on @chatbotx.io/auth.
 */
export const CONNECTOR_PROFILES = ["openai", "claude"] as const

export type ConnectorProfile = (typeof CONNECTOR_PROFILES)[number]

export const resolveProfileResourceUrl = (
  req: IncomingMessage,
  profile: ConnectorProfile,
): string =>
  // Profiles are platform plugins: always pinned to the platform origin.
  `${new URL("/mcp", platformOrigin(req)).toString().replace(trailingSlashPattern, "")}/${profile}`

/**
 * Whether a verified token audience is a connector-profile resource
 * (`…/mcp/<profile>`). Matched on the URL path, not the request origin, so a
 * profile token is recognised whatever host the request arrived on.
 */
export const isConnectorProfileAudience = (audience: string): boolean => {
  let pathname: string
  try {
    pathname = new URL(audience).pathname.replace(trailingSlashPattern, "")
  } catch {
    return false
  }
  return CONNECTOR_PROFILES.some((profile) =>
    pathname.endsWith(`/mcp/${profile}`),
  )
}

const isPathOrBelow = (pathname: string, base: string): boolean =>
  pathname === base || pathname.startsWith(`${base}/`)

/**
 * The connector profile a path belongs to, if any: its route below
 * `CHATBOTX_MCP_BASE_PATH` (`/claude`), or protected-resource metadata at or
 * below `/.well-known/oauth-protected-resource[/mcp]/<profile>` (matching the
 * builder's `resolveMcpResourceForPath`). Exact segments only, so a route
 * such as `/claude/x` is never mistaken for one.
 */
export const profileForPath = (
  pathname: string,
): ConnectorProfile | undefined =>
  CONNECTOR_PROFILES.find(
    (profile) =>
      pathname === `/${profile}` ||
      isPathOrBelow(pathname, `${protectedResourcePrefix}/${profile}`) ||
      isPathOrBelow(pathname, `${protectedResourcePrefix}/mcp/${profile}`),
  )

export const buildProtectedResourceMetadata = (
  req: IncomingMessage,
  pathname = "",
) => {
  const profile = profileForPath(pathname)
  return {
    resource: profile
      ? resolveProfileResourceUrl(req, profile)
      : resolveMcpResourceUrl(req),
    authorization_servers: [resolveIssuer(req)],
    scopes_supported: oauthScopes,
    bearer_methods_supported: ["header"],
  }
}

/**
 * The bearer challenge for a route below `CHATBOTX_MCP_BASE_PATH`
 * (`/messages`, `/sse`, `/claude`, `/openai`).
 */
export const buildWwwAuthenticate = (
  req: IncomingMessage,
  route: string,
  error?: "invalid_token",
) => {
  // A connector profile is always advertised at its exact public path.
  const profile = profileForPath(route)
  let metadataPath = `${protectedResourcePrefix}${env.CHATBOTX_MCP_BASE_PATH}${route}`
  if (profile) {
    metadataPath = `${protectedResourcePrefix}/mcp/${profile}`
  } else if (env.CHATBOTX_MCP_PUBLIC_URL) {
    metadataPath = `${protectedResourcePrefix}/mcp${route}`
  }
  const metadataUrl = resolveMetadataUrl(req, metadataPath)
  const attributes = [`resource_metadata="${metadataUrl}"`]
  if (error) {
    attributes.unshift(
      'error_description="The supplied access token is invalid or expired"',
      `error="${error}"`,
    )
  }
  return `Bearer ${attributes.join(", ")}`
}
