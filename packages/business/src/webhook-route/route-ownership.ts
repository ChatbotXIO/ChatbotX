/** The facts of a channel account's current binding (a Page, an Instagram or WhatsApp account, a Threads user) that a delivery's route is judged against. */
export type RouteBinding = {
  workspaceId: string
  integrationId: string
  /** The app the account was connected through; null on a legacy account that stored none. */
  pageAppId: string | null
  workspaceOwnerId: string
  /** The reseller tenant's owner; null for a workspace in the root tenant (the platform). */
  tenantOwnerId: string | null
}

/** The provider app a stored integration auth was connected through, if it carries one. */
export const readRouteBindingAppId = (auth: unknown): string | null =>
  typeof auth === "object" &&
  auth !== null &&
  "clientId" in auth &&
  typeof auth.clientId === "string" &&
  auth.clientId.length > 0
    ? auth.clientId
    : null

/** What a route that authenticated a delivery speaks for. */
export type RouteAuthority = {
  /** The credential owner the route speaks for; null on the platform route. */
  ownerUserId: string | null
  appId: string
  /** Other apps whose secret the route also verifies (an Instagram credential's legacy Instagram Login app). */
  alsoAppIds?: readonly string[]
}

/**
 * Whether the route that authenticated a delivery may speak for the Page's binding:
 * - `authorised`: same app, and the route's credential owner owns the workspace or its tenant
 *   (the platform route has no owner, so the app match is all it claims: reseller tenants may use
 *   the platform app);
 * - `foreign`: the route belongs to another app or owner, so the delivery is not for this Page;
 * - `unverifiable`: the Page stored no app id (connected before it was recorded), so nothing
 *   proves which app it belongs to. Never guessed: the caller quarantines it.
 */
export const judgeRouteOwnership = (
  route: RouteAuthority,
  binding: RouteBinding,
): "authorised" | "foreign" | "unverifiable" => {
  // The platform route has no owner: any tenant may inherit the platform app, so the matching
  // app id is its whole claim. An owner route that owns neither the workspace nor its tenant is
  // foreign whatever the Page stored, so it never reaches another workspace's quarantine.
  const ownsBinding =
    route.ownerUserId === null ||
    route.ownerUserId === binding.workspaceOwnerId ||
    route.ownerUserId === binding.tenantOwnerId
  if (!ownsBinding) {
    return "foreign"
  }
  if (binding.pageAppId === null) {
    return "unverifiable"
  }
  return binding.pageAppId === route.appId ||
    route.alsoAppIds?.includes(binding.pageAppId)
    ? "authorised"
    : "foreign"
}
