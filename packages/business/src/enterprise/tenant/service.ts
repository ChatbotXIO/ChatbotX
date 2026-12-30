import { db } from "@chatbotx.io/database/client"
import {
  type ChannelType,
  CREATABLE_CHANNELS,
  type HiddenFeature,
  ROOT_TENANT_ID,
} from "@chatbotx.io/database/partials"
import {
  connectionRepository,
  inboxRepository,
  tenantRepository,
} from "@chatbotx.io/database/repositories"
import { tenantModel } from "@chatbotx.io/database/schema"
import { LEADCONNECTOR_DEFAULT_NAME } from "@chatbotx.io/integration-leadconnector/constants"
import { invalidateCacheByTags, withCache } from "@chatbotx.io/redis"
import { connectionStateService } from "../../connection/state-service"
import { inboxService } from "../../inbox/service"
import { integrationContextEnv } from "../../integration-context/keys"
import { logger } from "../../logger"
import { deriveUrls } from "../../platform/derive-urls"
import type { EmailTemplate } from "../../platform/settings"
import { userQuotaService } from "../../user-quota/service"
import { workspaceLifecycleService } from "../../workspace-lifecycle/service"
import { customDomainCacheTags } from "../custom-domain/service"
import { tenantHelpCacheTag } from "../tenant-help-item/service"

type TenantStatus = "active" | "suspended"

type TenantBrandingData = {
  brandName?: string | null
  customCss?: string | null
  customJs?: string | null
  faviconPath?: string | null
  forgotPasswordEmailTemplate?: EmailTemplate | null
  hiddenChannels?: ChannelType[] | null
  hiddenFeatures?: HiddenFeature[] | null
  leadConnectorName?: string | null
  logoDarkPath?: string | null
  logoLightPath?: string | null
  magicLinkEmailTemplate?: EmailTemplate | null
  policyUrl?: string | null
  signupDisabled?: boolean
  signupEmailTemplate?: EmailTemplate | null
  status?: string
  storageUrl?: string | null
  termsOfServiceUrl?: string | null
  theme?: string | null
}

/** What the reseller set on the Branding page; `null` = not set. */
export type TenantOwnBranding = {
  /** The brand name, or the domain when none is set. */
  name: string
  logoLightUrl: string | null
  logoDarkUrl: string | null
  policyUrl: string | null
  termsOfServiceUrl: string | null
}

/** Tag shared by `findByOwner`'s cache entry and every write that must bust it. */
const ownerCacheTag = (ownerId: string) => `tenant:owner:${ownerId}`

/** Tag shared by `findById`'s cache entry and every write that must bust it. */
const idCacheTag = (tenantId: string) => `tenant:${tenantId}`

const statusCacheTags = (tenantId: string, ownerId: string): string[] => [
  idCacheTag(tenantId),
  ownerCacheTag(ownerId),
]

/** Best-effort cache bust: logs and swallows a failure. */
async function bustTenantCaches(
  tags: string[],
  logCtx: Record<string, unknown>,
  message: string,
): Promise<void> {
  try {
    await invalidateCacheByTags(tags)
  } catch (error) {
    logger.error({ err: error, ...logCtx }, message)
  }
}

/**
 * Read/write access to the `Tenant` row (identity + lifecycle + branding). A
 * tenant is keyed by its own id; the reseller that owns it is `Tenant.ownerId`.
 * Branding writes can target the tenant owned by a reseller (`upsertByOwner`)
 * or an explicit platform tenant row (`upsertById`).
 */
export const tenantService = {
  findById(tenantId: string) {
    return withCache(
      `${idCacheTag(tenantId)}:v2`,
      () =>
        db.query.tenantModel.findFirst({
          where: { id: tenantId },
        }),
      { tags: [idCacheTag(tenantId)] },
    )
  },

  /**
   * The tenant's own branding, for a client that has its own defaults. Unlike
   * `resolveTenantSettings`, nothing falls back to the platform's name, logos
   * or legal links.
   */
  async findOwnBranding(props: {
    tenantId: string
    domain: string
  }): Promise<TenantOwnBranding> {
    const tenant = await this.findById(props.tenantId)
    const { storageUrl } = deriveUrls(
      `https://${props.domain}`,
      tenant?.storageUrl || integrationContextEnv().NEXT_PUBLIC_STORAGE_URL,
    )
    const toLogoUrl = (path: string | null | undefined) =>
      path ? new URL(path, storageUrl).toString() : null
    return {
      name: tenant?.brandName?.trim() || props.domain,
      logoLightUrl: toLogoUrl(tenant?.logoLightPath),
      logoDarkUrl: toLogoUrl(tenant?.logoDarkPath),
      policyUrl: tenant?.policyUrl || null,
      termsOfServiceUrl: tenant?.termsOfServiceUrl || null,
    }
  },

  /**
   * The two tiers of visibility policy for one tenant's workspaces: the platform
   * (root tenant) row, plus the tenant's own row when it is a reseller tenant
   * and `active`. A suspended tenant contributes nothing.
   *
   * Keyed by the workspace's tenant, not its owner: a reseller also owns
   * platform (root-tenant) workspaces, which their white-label policy must not
   * narrow.
   */
  async findVisibilityPolicies(tenantId: string) {
    const [root, own] = await Promise.all([
      this.findById(ROOT_TENANT_ID),
      tenantId === ROOT_TENANT_ID ? undefined : this.findById(tenantId),
    ])
    return [root, own?.status === "active" ? own : undefined]
  },

  /**
   * Channel types a workspace of `tenantId` may create. The hidden sets of both
   * tiers (`findVisibilityPolicies`) are unioned, never overridden — a reseller
   * can only narrow what the platform already allows, never widen it. For a
   * workspace that does not exist yet, pass the request host's tenant.
   *
   * Pure UI-visibility policy: never consulted by webhook handling, outbound
   * send, or `Inbox` itself, so a channel a user already connected keeps
   * working unaffected — hiding only blocks *new* creation.
   */
  async resolveVisibleChannels(props: {
    tenantId: string
  }): Promise<ChannelType[]> {
    const policies = await this.findVisibilityPolicies(props.tenantId)
    const hidden = new Set(
      policies.flatMap((policy) => policy?.hiddenChannels ?? []),
    )
    return CREATABLE_CHANNELS.filter((channel) => !hidden.has(channel))
  },

  /**
   * Product features hidden in a workspace of `tenantId`. Same two-tier rule as
   * `resolveVisibleChannels`; `null` columns mean nothing hidden.
   *
   * Pure UI-visibility policy: sync, CAPI and conversions of an already
   * connected account are unaffected.
   */
  async resolveHiddenFeatures(props: {
    tenantId: string
  }): Promise<ReadonlySet<HiddenFeature>> {
    const policies = await this.findVisibilityPolicies(props.tenantId)
    return new Set(policies.flatMap((policy) => policy?.hiddenFeatures ?? []))
  },

  /**
   * The name customers see for the LeadConnector integration in a workspace of
   * `tenantId`: the reseller's own, only while that tenant is active. Plain
   * text: render it escaped, never as part of HTML or rich text.
   */
  async resolveLeadConnectorName(props: { tenantId: string }): Promise<string> {
    if (props.tenantId === ROOT_TENANT_ID) {
      return LEADCONNECTOR_DEFAULT_NAME
    }
    const tenant = await this.findById(props.tenantId)
    const name =
      tenant?.status === "active" ? tenant.leadConnectorName?.trim() : undefined
    return name || LEADCONNECTOR_DEFAULT_NAME
  },

  /**
   * Whether the reseller owning `tenantId` turned off self-service sign-up.
   * The root tenant is never disabled this way (it uses `AUTH_DISABLE_SIGNUP`).
   */
  async isSignUpDisabled(tenantId: string): Promise<boolean> {
    if (tenantId === ROOT_TENANT_ID) {
      return false
    }
    const tenant = await this.findById(tenantId)
    // A suspended tenant behaves like root, so its flag no longer applies.
    return tenant?.status === "active" && tenant.signupDisabled
  },

  findByOwner(ownerId: string) {
    return withCache(
      `${ownerCacheTag(ownerId)}:v2`,
      () =>
        db.query.tenantModel.findFirst({
          where: { ownerId },
        }),
      { tags: [ownerCacheTag(ownerId)] },
    )
  },

  /**
   * The id of the tenant owned by `ownerId`, provisioning one if none exists.
   * Idempotent — every reseller is guaranteed exactly one tenant.
   */
  async provisionForOwner(ownerId: string): Promise<string> {
    const existing = await db.query.tenantModel.findFirst({
      where: { ownerId },
      columns: { id: true },
    })
    if (existing) {
      return existing.id
    }

    // Race-safe insert: rely on the `Tenant_ownerId_key` partial unique index,
    // not the read above. Two concurrent callers both miss the `findFirst`; the
    // loser's insert is a no-op (`onConflictDoNothing`) and returns nothing, so
    // we re-read to hand back the row the winner created. Provisioning stays
    // idempotent — exactly one tenant per reseller.
    const [created] = await db
      .insert(tenantModel)
      .values({ ownerId })
      .onConflictDoNothing({ target: tenantModel.ownerId })
      .returning({ id: tenantModel.id })
    await invalidateCacheByTags([ownerCacheTag(ownerId)])
    if (created) {
      return created.id
    }

    const winner = await db.query.tenantModel.findFirst({
      where: { ownerId },
      columns: { id: true },
    })
    if (!winner) {
      throw new Error(`Failed to provision tenant for owner ${ownerId}`)
    }
    return winner.id
  },

  /**
   * Owner ids of every active, owned tenant (the seeded root tenant has a null
   * owner and is excluded). Used by the provisioning reconcile to find tenants
   * whose owner may have lost their white-label entitlement and should be
   * suspended.
   */
  async listActiveOwnerIds(): Promise<string[]> {
    const rows = await db.query.tenantModel.findMany({
      where: { status: "active" },
      columns: { ownerId: true },
    })
    return rows
      .map((row) => row.ownerId)
      .filter((ownerId): ownerId is string => ownerId !== null)
  },

  /**
   * Bring the reseller's tenant into line with their stored white-label
   * entitlement. The single idempotent unit both the upgrade server action and
   * the worker reconcile call, so a tenant is created exactly when (and only
   * when) the owner holds a purchased white-label plan:
   *   - has entitlement, no tenant      → provision one;
   *   - has entitlement, tenant suspended → reactivate it;
   *   - no entitlement, tenant active    → downgrade (suspend + clear flags).
   * Every branch is a no-op when already in the target state, so repeated or
   * concurrent calls are safe.
   */
  async reconcileOwnerEntitlement(ownerId: string): Promise<void> {
    const [hasWhiteLabel, tenant] = await Promise.all([
      userQuotaService.hasWhiteLabelEntitlement(ownerId),
      this.findByOwner(ownerId),
    ])

    if (hasWhiteLabel) {
      if (!tenant) {
        await this.provisionForOwner(ownerId)
      } else if (tenant.status !== "active") {
        await this.reactivate(ownerId)
      }
      return
    }

    if (tenant?.status === "active") {
      await this.downgrade(ownerId)
    }
  },

  /** Update the branding/config of the tenant owned by `ownerId`; the tenant id, or `null` when the owner has no tenant row (nothing was updated). */
  async upsertByOwner(
    ownerId: string,
    data: TenantBrandingData,
  ): Promise<string | null> {
    const tenantId = await tenantRepository.updateByOwner(ownerId, data)
    if (!tenantId) {
      return null
    }
    await invalidateCacheByTags(statusCacheTags(tenantId, ownerId))
    return tenantId
  },

  /** Update the branding/config of a tenant by id, busting tenant cache. */
  async upsertById(tenantId: string, data: TenantBrandingData) {
    const updatedId = await tenantRepository.updateById(tenantId, data)
    if (updatedId) {
      await invalidateCacheByTags([idCacheTag(updatedId)])
    }
  },

  /**
   * Sets the tenant's AI Platform markup (basis points, validated by the
   * caller and the `Tenant` CHECK) and busts both tenant cache entries, since
   * `findById` and `findByOwner` both return the row. `false` = no such tenant.
   */
  async setAiCreditMarkup(
    tenantId: string,
    aiCreditMarkupBps: number,
  ): Promise<boolean> {
    const updated = await tenantRepository.setTenantAiCreditMarkup({
      tenantId,
      aiCreditMarkupBps,
    })
    if (!updated) {
      return false
    }
    await invalidateCacheByTags(
      updated.ownerId
        ? statusCacheTags(updated.id, updated.ownerId)
        : [idCacheTag(updated.id)],
    )
    return true
  },

  /** Flip the lifecycle status of the tenant owned by `ownerId`, busting caches. */
  async setStatusByOwner(ownerId: string, status: TenantStatus): Promise<void> {
    const tenantId = await tenantRepository.setStatusByOwner(ownerId, status)
    if (tenantId) {
      await invalidateCacheByTags(statusCacheTags(tenantId, ownerId))
    }
  },

  /**
   * Busts every cache entry keyed by a tenant that was just deleted along with
   * its owner: the tenant row, the owner lookup, help items and custom domains.
   */
  async invalidateDeletedTenant(input: {
    tenantId: string
    ownerId: string
    domains: string[]
  }): Promise<void> {
    await bustTenantCaches(
      [
        ...statusCacheTags(input.tenantId, input.ownerId),
        tenantHelpCacheTag(input.tenantId),
        customDomainCacheTags.tenant(input.tenantId),
        customDomainCacheTags.active,
        ...input.domains.map(customDomainCacheTags.domain),
      ],
      { tenantId: input.tenantId },
      "account-deletion: failed to invalidate deleted tenant caches",
    )
  },

  /**
   * Best-effort cache bust after a status change committed elsewhere (e.g. in
   * the account-deletion transaction). Never throws.
   */
  async invalidateStatusCaches(
    tenantId: string,
    ownerId: string,
  ): Promise<void> {
    await bustTenantCaches(
      statusCacheTags(tenantId, ownerId),
      { tenantId, ownerId },
      "tenant: failed to invalidate status caches",
    )
  },

  /**
   * Suspend the tenant owned by `ownerId`. Sub-accounts can no longer sign in
   * (auth falls back to the root tenant) and quota enforcement stops treating
   * the owner as a reseller (the pool is gated on an active tenant). Reversible
   * via `reactivate` — no data is deleted.
   */
  async suspend(ownerId: string): Promise<void> {
    // Only the tenant's own workspaces: the owner's root (platform) workspaces
    // are outside the white-label plan and must keep running.
    const tenant = await this.findByOwner(ownerId)
    if (!tenant) {
      // No tenant row: an undefined `tenantId` would tear down every workspace
      // the owner has, root ones included.
      return
    }
    await workspaceLifecycleService.deactivateOwnerWorkspaces({
      ownerId,
      reason: "tenant_suspended",
      teardownLevel: "pause",
      tenantId: tenant.id,
    })
    return this.setStatusByOwner(ownerId, "suspended")
  },

  /**
   * Restore a suspended tenant to active, re-enabling its sub-accounts, then
   * resume every `Connection` its `suspend()` call paused — the
   * `teardown.resume` edge mirrors `Inbox.status` back to `connected` and
   * re-consumes the `channels` quota unit `teardown.pause` released. Each
   * connection's resume is its own try/catch: a quota-exhausted owner (a
   * `channelLimitReached` rejection from the engine) must not abort the rest
   * of the sweep, it just leaves that one connection `paused` — logged, not
   * thrown — so every other eligible connection still comes back.
   *
   * Also sweeps `Inbox` rows `suspend()` paused directly because no
   * `Connection` row existed yet to route the pause through the engine (the
   * pre-backfill fallback in `workspaceLifecycleService.disconnectWorkspaceInbox`).
   * Temporary until the `Connection` backfill lands everywhere — remove this
   * block alongside `inboxRepository.listTenantSuspendedWithoutConnectionByOwner`
   * once the backfill's `--verify` is 0.
   */
  async reactivate(ownerId: string): Promise<void> {
    const tenant = await this.findByOwner(ownerId)
    if (!tenant) {
      return
    }
    // An owner who asked to delete their account stays suspended; the check
    // lives in the UPDATE so it cannot race the deletion request.
    const activatedId =
      await tenantRepository.activateByOwnerUnlessDeleting(ownerId)
    if (!activatedId) {
      return
    }
    await invalidateCacheByTags(statusCacheTags(activatedId, ownerId))
    const pausedConnections = await connectionRepository.listPausedByOwner({
      ownerId,
      tenantId: tenant.id,
    })
    for (const connection of pausedConnections) {
      try {
        await connectionStateService.transition({
          connectionId: connection.id,
          event: "teardown.resume",
          ownerId,
        })
      } catch (err) {
        logger.error(
          { err, connectionId: connection.id, ownerId },
          "tenant reactivate: connection resume failed, left paused",
        )
      }
    }

    const pausedInboxesWithoutConnection =
      await inboxRepository.listTenantSuspendedWithoutConnectionByOwner({
        ownerId,
        tenantId: tenant.id,
      })
    for (const inbox of pausedInboxesWithoutConnection) {
      try {
        await inboxService.resumeTenantSuspended({
          inboxId: inbox.id,
          workspaceId: inbox.workspaceId,
          ownerId,
        })
      } catch (err) {
        logger.error(
          { err, inboxId: inbox.id, ownerId },
          "tenant reactivate: inbox resume failed, left disconnected",
        )
      }
    }
  },

  /**
   * Full downgrade from a white-label plan: suspend the reseller's tenant
   * (disabling all sub-accounts, reversibly) and clear the white-label /
   * enterprise entitlement flags on the owner's quota row. The new plan's
   * numeric limits are written separately by the billing layer
   * (`publishEntitlements`).
   */
  async downgrade(ownerId: string): Promise<void> {
    await this.suspend(ownerId)
    await userQuotaService.clearWhiteLabelEntitlements(ownerId)
  },
}
