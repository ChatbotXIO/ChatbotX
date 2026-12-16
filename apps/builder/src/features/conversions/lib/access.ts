/** What the signed-in member may do on the Conversions pages, computed once by the layout. */
export type ConversionsAccess = {
  /** Holds `conversions` (or super admin): send, test, rules. */
  canSend: boolean
  isSuperAdmin: boolean
  /** Holds `ads` (or super admin): may open the Google Ads settings page, a 404 for everyone else. */
  canManageAds: boolean
  /** Reaches only some contacts: no bulk import (it matches against all of them). */
  mustPickContact: boolean
  /** Holds `ecommerce` (or super admin): may read the workspace's orders, so an order can fill an event. */
  canUseOrders: boolean
  /** May search the workspace's contacts at all (contacts or assigned-contacts access). */
  canSearchContacts: boolean
  /** The workspace's target country: the region a phone written without a `+` is read in. */
  targetCountry: string | null
  /** What the server sends when a sale names no currency, per way of reporting it (`readSendDefaultCurrencies`). */
  defaultCurrency: { chat: string; inStore: string }
  /** Expired trial: read, delete and cleanup only (invariant 14). */
  isExpired: boolean
}

/** `write`: send, test, rules, apply suggestions. `import`: `write`, and a member who reaches every contact (an import matches its rows against all of them). `admin`: connect, dataset, test mode. `cleanup`: disconnect, still allowed on an expired trial. `remove`: delete a rule, stop an import: the `conversions` permission, still allowed on an expired trial. */
export type ConversionsNeed =
  | "write"
  | "import"
  | "admin"
  | "cleanup"
  | "remove"

export type DisabledReason =
  | "expired"
  | "noPermission"
  | "limitedContacts"
  | "superAdminRequired"

export const disabledReasonKey = {
  expired: "conversions.disabled.expired",
  noPermission: "conversions.disabled.noPermission",
  limitedContacts: "conversions.disabled.limitedContacts",
  superAdminRequired: "conversions.disabled.superAdminRequired",
} as const satisfies Record<DisabledReason, string>

/** Why a button is disabled for this member, or null when it is not. */
export function disabledReasonFor(
  access: ConversionsAccess,
  need: ConversionsNeed,
): DisabledReason | null {
  if (need === "write" || need === "import" || need === "remove") {
    if (!access.canSend) {
      return "noPermission"
    }
    if (need !== "remove" && access.isExpired) {
      return "expired"
    }
    return need === "import" && access.mustPickContact
      ? "limitedContacts"
      : null
  }
  if (!access.isSuperAdmin) {
    return "superAdminRequired"
  }
  return need === "admin" && access.isExpired ? "expired" : null
}
