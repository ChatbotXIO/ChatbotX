import {
  getMcpResourceUrlForOrigin,
  MCP_CONNECTOR_PROFILES,
  MCP_OAUTH_SCOPES,
} from "@chatbotx.io/auth/mcp-config"
import { getPublicOriginFromRequest } from "@chatbotx.io/utils"
import { env } from "@/env"
import { getOriginFromHeader } from "@/lib/domain"

const trailingSlash = /\/$/

export const mcpOAuthScopes = MCP_OAUTH_SCOPES

// Mirrors `getMcpResourceUrl` in `@chatbotx.io/auth` (the token audience), but
// reads the builder's validated env so pages and routes share one source.
//
// With `origin` (a reseller custom domain's public origin) it is that domain's
// own `/mcp` resource instead of the platform's.
export const getMcpPublicUrl = (origin?: string): string =>
  origin
    ? getMcpResourceUrlForOrigin(origin)
    : (
        env.MCP_PUBLIC_URL ??
        new URL("/mcp", env.NEXT_PUBLIC_BUILDER_URL).toString()
      ).replace(trailingSlash, "")

export const getMcpPublicPath = (origin?: string): string =>
  new URL(getMcpPublicUrl(origin)).pathname.replace(trailingSlash, "")

/** Whether `path` is `base` or sits under it. */
export const isUnderPath = (path: string, base: string): boolean =>
  path === base || path.startsWith(`${base}/`)

/**
 * The public origin (with protocol) of the host serving the current request:
 * from the `Request` when a route has one, else the proxy's `x-url` header.
 * Server-only.
 */
export const resolveMcpHostOrigin = async (
  request?: Request,
): Promise<string> =>
  request ? getPublicOriginFromRequest(request) : await getOriginFromHeader()

const findConnectorProfile = (resourcePath: string, origin?: string) => {
  const mcpPath = getMcpPublicPath(origin)
  return MCP_CONNECTOR_PROFILES.find((candidate) =>
    isUnderPath(resourcePath, `${mcpPath}/${candidate}`),
  )
}

/** Whether the path is a connector-profile path (`/mcp/openai`, `/mcp/claude`, …). */
export const isMcpConnectorProfilePath = (
  resourcePath: string,
  origin?: string,
): boolean => findConnectorProfile(resourcePath, origin) !== undefined

/**
 * The OAuth resource a client must request for an MCP path on the platform
 * host. A connector profile path (`/mcp/openai`, `/mcp/claude`, and anything
 * under it) is its own resource and token audience; every other `/mcp/*`
 * path shares `/mcp`. RFC 9728 clients require `resource` to match the URL
 * they connect to. Custom domains have one resource: `getMcpPublicUrl(origin)`.
 */
export const resolveMcpResourceForPath = (resourcePath: string): string => {
  const mcpUrl = getMcpPublicUrl()
  const profile = findConnectorProfile(resourcePath)
  return profile ? `${mcpUrl}/${profile}` : mcpUrl
}
