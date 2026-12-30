import type { ChannelType } from "@chatbotx.io/utils/channel"
import { sql } from "drizzle-orm"
import {
  type AnyPgColumn,
  boolean,
  check,
  integer,
  jsonb,
  pgTable,
  text,
  uniqueIndex,
} from "drizzle-orm/pg-core"
import type { HiddenFeature } from "../../partials/hidden-feature"
import {
  AI_CREDIT_MARKUP_BPS_DEFAULT,
  AI_CREDIT_MARKUP_BPS_MAX,
} from "../../partials/platform-ai"
import { bigintAsString, sharedColumns } from "../../partials/shared"
import { userModel } from "../auth-user"

// Re-exported from its definition site (`partials/shared`) so the documented
// public location stays `@chatbotx.io/database/schema`, while the eager const
// itself lives outside the tenant↔user circular import. See `shared.ts`.
export { ROOT_TENANT_ID } from "../../partials/shared"

/**
 * A `Tenant` is a white-label instance: the root tenant (id = `ROOT_TENANT_ID`,
 * `ownerId` NULL) is the platform / main site; every other tenant is a reseller's
 * branded instance, owned by the reseller `User` via `ownerId`. Identity +
 * lifecycle + branding config all live on this one row (formerly
 * `PlatformSetting`). Sub-accounts are isolated `User` rows whose `tenantId`
 * points here.
 */
export const tenantModel = pgTable(
  "Tenant",
  {
    ...sharedColumns,
    // The reseller who owns this tenant. NULL only for the seeded root tenant.
    ownerId: bigintAsString().references((): AnyPgColumn => userModel.id, {
      onDelete: "restrict",
      onUpdate: "cascade",
    }),
    // Lifecycle flag — replaces the old `isEnabled` boolean. 'active' | 'suspended'.
    status: text().notNull().default("active"),
    disabledReason: text(),
    // Branding config (unchanged from PlatformSetting).
    brandName: text(),
    // The reseller's own name for the LeadConnector integration. NULL = default.
    leadConnectorName: text(),
    logoLightPath: text(),
    logoDarkPath: text(),
    faviconPath: text(),
    customCss: text(),
    customJs: text(),
    theme: text(),
    storageUrl: text(),
    policyUrl: text(),
    termsOfServiceUrl: text(),
    signupEmailTemplate: jsonb().$type<{ subject?: string; body?: string }>(),
    forgotPasswordEmailTemplate: jsonb().$type<{
      subject?: string
      body?: string
    }>(),
    magicLinkEmailTemplate: jsonb().$type<{
      subject?: string
      body?: string
    }>(),
    accountCredentialsEmailTemplate: jsonb().$type<{
      subject?: string
      body?: string
    }>(),
    // Channel types this tenant's owner has opted to hide from the "create
    // channel" picker and settings accordion for their users. `null`/`[]` =
    // hide nothing (opt-out default, zero regression on rollout). Purely a
    // creation-time UI policy — never consulted by webhooks, outbound send,
    // or `Inbox` itself, so toggling this never affects already-connected
    // channels. See `resolveVisibleChannels` in
    // `packages/business/src/enterprise/tenant/service.ts`.
    hiddenChannels: jsonb().$type<ChannelType[]>(),
    // Product features (`ads`, `ads.meta`, `ads.google`) hidden from this
    // tenant's users; same two-tier, UI-only semantics as `hiddenChannels`.
    // Nullable with no default: `null` = nothing hidden, so no insert path has
    // to write it. See `resolveHiddenFeatures` in the tenant service.
    hiddenFeatures: text().$type<HiddenFeature>().array(),
    // Reseller opt-out of self-service sign-up on this tenant's domain. Blocks
    // every sign-up path (email, magic link, social, SSO) with no invitation
    // bypass; existing accounts still sign in. Ignored on the root tenant,
    // which stays controlled by `AUTH_DISABLE_SIGNUP`.
    signupDisabled: boolean().notNull().default(false),
    // AI Platform markup on the provider cost price, in basis points (3000 =
    // 30%). The root tenant's value applies to ChatbotX users, a reseller's to
    // that reseller's users. 1 credit = $0.001 is fixed in code, not stored.
    aiCreditMarkupBps: integer()
      .notNull()
      .default(AI_CREDIT_MARKUP_BPS_DEFAULT),
  },
  (table) => [
    uniqueIndex("Tenant_ownerId_key").on(table.ownerId),
    check(
      "Tenant_aiCreditMarkupBps_check",
      sql`${table.aiCreditMarkupBps} BETWEEN 0 AND ${sql.raw(String(AI_CREDIT_MARKUP_BPS_MAX))}`,
    ),
  ],
)
