/**
 * Builder paths served by the private billing portal, which runs under the
 * `/portal` basePath and is never exposed directly.
 *
 * The proxy middleware forwards them at request time: `next.config.ts`
 * `rewrites()` are fixed at build time, so a prebuilt image could not be
 * pointed at a portal through them. The config only uses this list in
 * development. Keep this module free of imports — `next.config.ts` loads it.
 */
const PORTAL_ROUTES = [
  { path: "/portal", target: "/portal", subPaths: true },
  { path: "/pricing", target: "/portal/pricing", subPaths: false },
  { path: "/checkout", target: "/portal/checkout", subPaths: true },
  { path: "/api/checkout", target: "/portal/api/checkout", subPaths: true },
  { path: "/api/top-ups", target: "/portal/api/top-ups", subPaths: true },
  {
    path: "/api/billing/webhook",
    target: "/portal/api/billing/webhook",
    subPaths: false,
  },
  // Custom payment provider inbound API, authenticated in the portal.
  {
    path: "/api/billing/custom",
    target: "/portal/api/billing/custom",
    subPaths: true,
  },
  // Reseller API, authenticated in the portal by the reseller's API key.
  { path: "/api/reseller", target: "/portal/api/reseller", subPaths: true },
] as const

const DEV_PORTAL_URL = "http://localhost:3201"
const TRAILING_SLASH = /\/$/

/**
 * Where the portal is, or `undefined` when this builder forwards nothing. A
 * malformed `PORTAL_INTERNAL_URL` counts as unset, so callers can pass the
 * result to `new URL` without throwing.
 */
export const portalInternalUrl = (): string | undefined => {
  const url =
    process.env.PORTAL_INTERNAL_URL ||
    (process.env.NODE_ENV === "development" ? DEV_PORTAL_URL : undefined)
  const trimmed = url?.replace(TRAILING_SLASH, "")
  return trimmed && URL.canParse(trimmed) ? trimmed : undefined
}

/** The same routes in `next.config.ts` rewrite form. */
export const portalRewrites = (portalUrl: string) =>
  PORTAL_ROUTES.map(({ path, target, subPaths }) => {
    const suffix = subPaths ? "/:path*" : ""
    return {
      source: `${path}${suffix}`,
      destination: `${portalUrl}${target}${suffix}`,
    }
  })

/** The portal URL a builder pathname forwards to, or `null` if it is not one. */
export const resolvePortalDestination = (
  pathname: string,
  portalUrl: string,
): string | null => {
  for (const { path, target, subPaths } of PORTAL_ROUTES) {
    if (pathname === path) {
      return `${portalUrl}${target}`
    }
    if (subPaths && pathname.startsWith(`${path}/`)) {
      return `${portalUrl}${target}${pathname.slice(path.length)}`
    }
  }
  return null
}
