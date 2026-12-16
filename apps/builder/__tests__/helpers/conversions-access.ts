import type { ConversionsAccess } from "@/features/conversions/lib/access"

/** A member who may send and reaches every contact; override only what a test is about. */
export const makeConversionsAccess = (
  overrides: Partial<ConversionsAccess> = {},
): ConversionsAccess => ({
  canSend: true,
  isSuperAdmin: false,
  canManageAds: true,
  mustPickContact: false,
  targetCountry: null,
  canUseOrders: true,
  canSearchContacts: true,
  defaultCurrency: { chat: "USD", inStore: "USD" },
  isExpired: false,
  ...overrides,
})
