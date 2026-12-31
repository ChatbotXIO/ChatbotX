import {
  and,
  asc,
  type DatabaseClient,
  db,
  eq,
  inArray,
  isNotNull,
  isNull,
  sql,
} from "@chatbotx.io/database/client"
import {
  type CredentialByType,
  type CredentialNotice,
  type CredentialPublicByType,
  type CredentialType,
  credentialAadFor,
  credentialEncryptedSchema,
  credentialPublicSchemas,
  credentialSchemas,
  credentialStoredPublicConfigSchemas,
  resolveCredentialNotice,
} from "@chatbotx.io/database/partials"
import { integrationMessengerRepository } from "@chatbotx.io/database/repositories"
import { platformCredentialModel } from "@chatbotx.io/database/schema"
import type { PlatformCredentialModel } from "@chatbotx.io/database/types"
import { encryptUtils } from "@chatbotx.io/encryption"
import { withCache } from "@chatbotx.io/redis"
import type { WebhookSecretProof } from "@chatbotx.io/sdk"
import type { z } from "zod"
import { reassignSyncCredentials } from "../ads-sync/credential-reassignment"
import { BaseService } from "../base.service"
import { metaOwnAppInUseException } from "../errors"
import { logger } from "../logger"

type CredentialRow<T extends CredentialType> = Omit<
  PlatformCredentialModel,
  "type" | "publicConfig"
> & {
  type: T
  publicConfig: CredentialPublicByType[T]
}

type DecryptedCredential<T extends CredentialType> = {
  id: string
  userId: string | null
  type: T
  publicConfig: CredentialPublicByType[T]
  config: CredentialByType[T]
  isVerified: boolean
  verifiedAt: Date | null
  /** Only on a credential whose webhook secret was entered and can be proven. */
  webhookSecretProof?: WebhookSecretProof
  createdAt: Date
  updatedAt: Date
}

/** Kept by a save that leaves the verified secret unchanged; reset by default. */
type CredentialVerification = {
  isVerified?: boolean
  verifiedAt?: Date | null
}

export type MetaAppCredentialType = Extract<
  CredentialType,
  "messenger" | "instagram" | "instagramFacebook" | "threads"
>

/** An owner's own row applies unless it delegates to the platform credential. */
const isOwnCredentialInEffect = (
  row: Pick<PlatformCredentialModel, "usePlatformCredential"> | undefined,
): row is Pick<PlatformCredentialModel, "usePlatformCredential"> =>
  row !== undefined && !row.usePlatformCredential

/** Presence answers are cached; a missing credential only briefly, so a new one is picked up even if an invalidation is lost. */
const PRESENT_CREDENTIAL_TTL_SECONDS = 60 * 60
const MISSING_CREDENTIAL_TTL_SECONDS = 60
const presenceTtl = (isPresent: boolean): number =>
  isPresent ? PRESENT_CREDENTIAL_TTL_SECONDS : MISSING_CREDENTIAL_TTL_SECONDS

const OWNER_APP_VERIFY_TOKEN_BYTES = 24

/** A URL-safe random verify token for the webhook of an owner's own Meta app (Web Crypto: also valid at the Edge). */
const generateVerifyToken = (): string =>
  Array.from(
    crypto.getRandomValues(new Uint8Array(OWNER_APP_VERIFY_TOKEN_BYTES)),
    (byte) => byte.toString(16).padStart(2, "0"),
  ).join("")

class PlatformCredentialService extends BaseService {
  // ─── User-scoped ─────────────────────────────────────────────────────────────

  async findForUser<T extends CredentialType>(props: {
    userId: string
    type: T
    tx?: DatabaseClient
  }): Promise<CredentialRow<T> | undefined> {
    const { userId, type, tx = db } = props
    const row = await withCache(
      `cred:u:${userId}:${type}`,
      async () => {
        const [result] = await tx
          .select()
          .from(platformCredentialModel)
          .where(
            and(
              eq(platformCredentialModel.userId, userId),
              eq(platformCredentialModel.type, type),
            ),
          )
          .limit(1)
        return result
      },
      {
        tags: [`cred:u:${userId}`],
      },
    )
    return row as CredentialRow<T> | undefined
  }

  async findDecryptedForUser<T extends CredentialType>(props: {
    userId: string
    type: T
    tx?: DatabaseClient
    /** Ignore a stored row when its owner selected platform delegation. */
    requireOwnCredential?: boolean
    /** Rethrow DB/decrypt failures instead of reporting "no credential". */
    strict?: boolean
  }): Promise<DecryptedCredential<T> | undefined> {
    try {
      const row = await this.findForUser(props)
      if (!row || (props.requireOwnCredential && row.usePlatformCredential)) {
        return
      }
      // Awaited so a decrypt failure lands in the catch below instead of escaping it.
      return await this._decrypt(row)
    } catch (err) {
      if (props.strict) {
        throw err
      }
      logger.error({ props, err }, "Failed to decrypt credential")
      return
    }
  }

  /**
   * Resolves an explicitly addressed, user-owned credential for an inbound
   * broker webhook, of one of the `types` the route accepts. It intentionally
   * never follows a platform delegation.
   */
  async findDecryptedForWebhook<T extends CredentialType>(props: {
    id: string
    types: readonly T[]
  }): Promise<DecryptedCredential<T> | undefined> {
    const [row] = await db
      .select()
      .from(platformCredentialModel)
      .where(
        and(
          eq(platformCredentialModel.id, props.id),
          inArray(platformCredentialModel.type, [...props.types]),
          isNotNull(platformCredentialModel.userId),
          eq(platformCredentialModel.usePlatformCredential, false),
        ),
      )
      .limit(1)
    return row ? this._decrypt(row as CredentialRow<T>) : undefined
  }

  async upsertForUser<T extends CredentialType>(
    props: {
      id?: string
      userId: string
      type: T
      config: CredentialByType[T]
      usePlatformCredential?: boolean
      tx?: DatabaseClient
    } & CredentialVerification,
  ): Promise<{ id: string }> {
    const {
      id,
      userId,
      type,
      config,
      usePlatformCredential = false,
      isVerified = false,
      verifiedAt = null,
      tx = db,
    } = props
    const publicConfig = this._publicConfig(type, config)
    const aad = credentialAadFor({ userId, type })
    const value = await encryptUtils.encryptObject(config, aad)

    const [credential] = await tx
      .insert(platformCredentialModel)
      .values({
        ...(id ? { id } : {}),
        userId,
        type,
        publicConfig,
        value,
        usePlatformCredential,
        isVerified,
        verifiedAt,
      })
      .onConflictDoUpdate({
        targetWhere: eq(platformCredentialModel.userId, userId),
        target: [platformCredentialModel.userId, platformCredentialModel.type],
        set: {
          publicConfig,
          value,
          usePlatformCredential,
          isVerified,
          verifiedAt,
        },
      })
      .returning({ id: platformCredentialModel.id })

    if (!credential) {
      throw new Error("Failed to upsert platform credential")
    }

    await this.invalidateCacheTags([`cred:u:${userId}`, `cred:type:${type}`])
    // The ad sync follows: the owner's workspaces' accounts move to the credential they resolve now.
    await reassignSyncCredentials({
      credentialType: type,
      credentialOwnerId: userId,
    })
    return credential
  }

  async removeForUser(props: {
    userId: string
    type: CredentialType
    tx?: DatabaseClient
  }): Promise<void> {
    const { userId, type, tx = db } = props
    await tx
      .delete(platformCredentialModel)
      .where(
        and(
          eq(platformCredentialModel.userId, userId),
          eq(platformCredentialModel.type, type),
        ),
      )
    await this.invalidateCacheTags([`cred:u:${userId}`, `cred:type:${type}`])
    // The ad sync follows: the owner's workspaces' accounts move to the credential they resolve now.
    await reassignSyncCredentials({
      credentialType: type,
      credentialOwnerId: userId,
    })
  }

  // ─── Platform-scoped (system / super-admin registers these) ─────────────────

  async findPlatform<T extends CredentialType>(props: {
    type: T
    tx?: DatabaseClient
  }): Promise<CredentialRow<T> | undefined> {
    const { type, tx = db } = props
    const row = await withCache(
      `cred:p:${type}`,
      async () => {
        const [result] = await tx
          .select()
          .from(platformCredentialModel)
          .where(
            and(
              isNull(platformCredentialModel.userId),
              eq(platformCredentialModel.type, type),
            ),
          )
          .limit(1)
        return result
      },
      {
        tags: [`cred:p:${type}`],
      },
    )
    return row as CredentialRow<T> | undefined
  }

  async findDecryptedPlatform<T extends CredentialType>(props: {
    type: T
    tx?: DatabaseClient
    /** Rethrow DB/decrypt failures instead of reporting "no credential". */
    strict?: boolean
  }): Promise<DecryptedCredential<T> | undefined> {
    try {
      const row = await this.findPlatform(props)
      if (!row) {
        return
      }
      // Awaited so a decrypt failure lands in the catch below instead of escaping it.
      return await this._decrypt(row)
    } catch (err) {
      if (props.strict) {
        throw err
      }
      logger.error({ props, err }, "Failed to decrypt platform credential")
      return
    }
  }

  async findDecryptedThreadsByClientId(props: {
    clientId: string
    tx?: DatabaseClient
  }): Promise<DecryptedCredential<"threads"> | undefined> {
    const { clientId, tx = db } = props

    try {
      const [row] = await tx
        .select()
        .from(platformCredentialModel)
        .where(
          and(
            eq(platformCredentialModel.type, "threads"),
            eq(platformCredentialModel.usePlatformCredential, false),
            sql`${platformCredentialModel.publicConfig}->>'clientId' = ${clientId}`,
          ),
        )
        .orderBy(
          sql`CASE WHEN ${platformCredentialModel.userId} IS NULL THEN 0 ELSE 1 END`,
          asc(platformCredentialModel.userId),
          asc(platformCredentialModel.id),
        )
        .limit(1)

      if (!row) {
        return
      }

      // Awaited so a decrypt failure lands in the catch below instead of escaping it.
      return await this._decrypt(row as CredentialRow<"threads">)
    } catch (err) {
      logger.error(
        { clientId, err, type: "threads" },
        "Failed to resolve threads credential by clientId",
      )
      return
    }
  }

  async resolvePlatformAppAccessToken(
    type: MetaAppCredentialType,
  ): Promise<string | undefined> {
    const credential = await this.findDecryptedPlatform({ type })

    if (!credential) {
      return
    }

    return `${credential.config.clientId}|${credential.config.clientSecret}`
  }

  async upsertPlatform<T extends CredentialType>(
    props: {
      type: T
      config: CredentialByType[T]
      tx?: DatabaseClient
    } & CredentialVerification,
  ): Promise<{ id: string }> {
    const {
      type,
      config,
      isVerified = false,
      verifiedAt = null,
      tx = db,
    } = props
    const publicConfig = this._publicConfig(type, config)
    const aad = credentialAadFor({ userId: null, type })
    const value = await encryptUtils.encryptObject(config, aad)

    const [credential] = await tx
      .insert(platformCredentialModel)
      .values({ type, publicConfig, value, isVerified, verifiedAt })
      .onConflictDoUpdate({
        targetWhere: isNull(platformCredentialModel.userId),
        target: [platformCredentialModel.type],
        set: { publicConfig, value, isVerified, verifiedAt },
      })
      .returning({ id: platformCredentialModel.id })

    if (!credential) {
      throw new Error("Failed to upsert platform credential")
    }

    await this.invalidateCacheTags([`cred:p:${type}`, `cred:type:${type}`])
    await reassignSyncCredentials({
      credentialType: type,
      credentialOwnerId: null,
    })
    return credential
  }

  async removePlatform(props: {
    type: CredentialType
    tx?: DatabaseClient
  }): Promise<void> {
    const { type, tx = db } = props
    await tx
      .delete(platformCredentialModel)
      .where(
        and(
          isNull(platformCredentialModel.userId),
          eq(platformCredentialModel.type, type),
        ),
      )
    await this.invalidateCacheTags([`cred:p:${type}`, `cred:type:${type}`])
    await reassignSyncCredentials({
      credentialType: type,
      credentialOwnerId: null,
    })
  }

  // ─── Owner's own Meta app (`metaOwnApp`) ────────────────────────────────────

  /**
   * The owner's own Meta app: exactly this owner and type, never the platform's
   * or a reseller's (no fallback, no delegation). Rethrows a DB or decrypt
   * failure rather than reporting "no app".
   */
  findOwnerApp(props: { ownerId: string; tx?: DatabaseClient }) {
    return this.findDecryptedForUser({
      userId: props.ownerId,
      type: "metaOwnApp",
      tx: props.tx,
      requireOwnCredential: true,
      strict: true,
    })
  }

  /**
   * The owner's own Meta app as the builder shows it: ids and the verify token
   * the owner types into Meta, never the secret.
   */
  async findOwnerAppSummary(props: { ownerId: string }) {
    const app = await this.findOwnerApp(props)
    if (!app) {
      return
    }
    return {
      credentialId: app.id,
      appId: app.config.clientId,
      verifyToken: app.config.verifyToken,
    }
  }

  /**
   * Adds the owner's own Meta app, the way WhatsApp's manual connect does: by
   * its id alone, with no App Secret (webhook signatures are then not verified
   * on its route). The verify token is generated on the first save and kept on
   * every later one. Saving the app already held changes nothing. Under an
   * exclusive row lock: the app id cannot change while Pages connected with a
   * System User token use the current one (they would keep signing with an app
   * the row no longer holds). `defaultVersion` is used on the first save when
   * the platform has no Messenger credential to take the Graph version from.
   * An app ChatbotX already holds as the workspace's effective Messenger app
   * of `credentialType` (`credentialOwnerId`'s: the owner's, a reseller's or
   * the platform's) is never saved as an own app, so the Page keeps binding to that credential:
   * `null`, nothing written.
   */
  async saveOwnerApp(props: {
    ownerId: string
    /** Whose credential of `credentialType` the workspace uses (the tenant owner under a reseller). */
    credentialOwnerId: string
    /** The channel credential whose held app the saved one must differ from, and whose Graph version is the first-save default. */
    credentialType: MetaAppCredentialType
    appId: string
    defaultVersion: string
  }): Promise<{ id: string } | null> {
    const { ownerId, appId } = props
    const saved = await db.transaction(async (tx) => {
      const existing = await this._lockOwnerApp(ownerId, tx)
      if (existing?.config.clientId === appId) {
        return { id: existing.id }
      }
      const held = await this.resolveForOwner({
        ownerId: props.credentialOwnerId,
        type: props.credentialType,
        strict: true,
        tx,
      })
      if (held?.config.clientId === appId) {
        return null
      }
      if (existing) {
        await this._assertOwnerAppUnused(ownerId, existing.config.clientId, tx)
      }
      const version =
        existing?.config.version ??
        (await this.findDecryptedPlatform({ type: props.credentialType, tx }))
          ?.config.version ??
        props.defaultVersion
      return await this.upsertForUser({
        userId: ownerId,
        type: "metaOwnApp",
        config: {
          clientId: appId,
          clientSecret: "",
          verifyToken: existing?.config.verifyToken ?? generateVerifyToken(),
          version,
        },
        tx,
      })
    })
    // Again after the commit: the invalidation inside the transaction could
    // be refilled with the old row by a read that ran before it committed.
    if (saved) {
      await this.invalidateCacheTags(`cred:u:${ownerId}`)
    }
    return saved
  }

  /**
   * Locks the owner's own-app credential `FOR SHARE` inside `tx` and returns
   * its decrypted config, or `undefined` when it is gone. Pages bind
   * concurrently under this lock; replacing the app (exclusive lock)
   * waits for them, so a Page never binds to an app or secret that changed
   * under it.
   */
  async lockOwnerAppShared(props: {
    credentialId: string
    tx: DatabaseClient
  }): Promise<CredentialByType["metaOwnApp"] | undefined> {
    const [row] = await props.tx
      .select()
      .from(platformCredentialModel)
      .where(
        and(
          eq(platformCredentialModel.id, props.credentialId),
          eq(platformCredentialModel.type, "metaOwnApp"),
        ),
      )
      .for("share")
    return row
      ? (await this._decrypt(row as CredentialRow<"metaOwnApp">)).config
      : undefined
  }

  private async _lockOwnerApp(ownerId: string, tx: DatabaseClient) {
    // A row lock locks nothing while the owner has no app yet, so two first
    // saves would both see "no app" and race on the insert (and on the verify
    // token each generated). The transaction-scoped advisory lock serializes
    // them per owner before the existence check; it comes first, then the row.
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${`metaOwnApp:${ownerId}`}, 0))`,
    )
    const [row] = await tx
      .select()
      .from(platformCredentialModel)
      .where(
        and(
          eq(platformCredentialModel.userId, ownerId),
          eq(platformCredentialModel.type, "metaOwnApp"),
        ),
      )
      .for("update")
    return row
      ? await this._decrypt(row as CredentialRow<"metaOwnApp">)
      : undefined
  }

  private async _assertOwnerAppUnused(
    ownerId: string,
    appId: string,
    tx: DatabaseClient,
  ): Promise<void> {
    const connectedPageCount =
      await integrationMessengerRepository.countSystemUserPagesForOwnerApp(
        { ownerId, appId },
        tx,
      )
    if (connectedPageCount > 0) {
      throw metaOwnAppInUseException(connectedPageCount)
    }
  }

  // ─── Scoped helpers (userId=undefined → platform-scoped) ────────────────────

  find<T extends CredentialType>(props: {
    userId: string | undefined
    type: T
    tx?: DatabaseClient
  }): Promise<CredentialRow<T> | undefined> {
    if (props.userId !== undefined) {
      return this.findForUser({ ...props, userId: props.userId })
    }
    return this.findPlatform(props)
  }

  findDecrypted<T extends CredentialType>(props: {
    userId: string | undefined
    type: T
    tx?: DatabaseClient
    /** Rethrow DB/decrypt failures instead of reporting "no credential". */
    strict?: boolean
  }): Promise<DecryptedCredential<T> | undefined> {
    if (props.userId !== undefined) {
      return this.findDecryptedForUser({ ...props, userId: props.userId })
    }
    return this.findDecryptedPlatform(props)
  }

  upsert<T extends CredentialType>(
    props: {
      id?: string
      userId: string | undefined
      type: T
      config: CredentialByType[T]
      tx?: DatabaseClient
    } & CredentialVerification,
  ): Promise<{ id: string }> {
    if (props.userId !== undefined) {
      return this.upsertForUser({ ...props, userId: props.userId })
    }
    return this.upsertPlatform(props)
  }

  remove(props: {
    userId: string | undefined
    type: CredentialType
    tx?: DatabaseClient
  }): Promise<void> {
    if (props.userId !== undefined) {
      return this.removeForUser({ ...props, userId: props.userId })
    }
    return this.removePlatform(props)
  }

  // ─── Resolver: user → platform fallback ─────────────────────────────────────

  async resolveForOwner<T extends CredentialType>(props: {
    ownerId: string
    type: T
    tx?: DatabaseClient
    /** Rethrow DB/decrypt failures instead of falling back / reporting "no credential". */
    strict?: boolean
  }): Promise<DecryptedCredential<T> | undefined> {
    try {
      const ownRow = await this.findForUser({
        userId: props.ownerId,
        type: props.type,
        tx: props.tx,
      })
      if (isOwnCredentialInEffect(ownRow)) {
        return await this._decrypt(ownRow)
      }
    } catch (err) {
      if (props.strict) {
        throw err
      }
      logger.error({ props, err }, "Failed to resolve own credential")
      return
    }

    // Existing user-owned credentials are grandfathered after an entitlement
    // downgrade. New writes remain gated at the action boundary.
    return this.findDecryptedPlatform({
      type: props.type,
      tx: props.tx,
      strict: props.strict,
    })
  }

  /**
   * The id of the row `resolveForOwner` would use (the owner's own one, else
   * the platform one), without decrypting it; null when there is none. Cached,
   * a missing one included; every credential write of the owner or the
   * platform clears it.
   */
  async resolveEffectiveCredentialId(props: {
    ownerId: string
    type: CredentialType
  }): Promise<string | null> {
    const { ownerId, type } = props
    const { credentialId } = await withCache(
      `cred:eff:${ownerId}:${type}`,
      async () => {
        const ownRow = await this.findForUser({ userId: ownerId, type })
        if (ownRow && isOwnCredentialInEffect(ownRow)) {
          return { credentialId: ownRow.id }
        }
        return { credentialId: (await this.findPlatform({ type }))?.id ?? null }
      },
      {
        ttlFor: (value) => presenceTtl(value.credentialId !== null),
        tags: [`cred:u:${ownerId}`, `cred:p:${type}`],
      },
    )
    return credentialId
  }

  /** Whether any owner or the platform holds a credential of `type` (a cheap fleet-wide pre-check). Cached like `resolveEffectiveCredentialId`. */
  async hasAnyCredential(type: CredentialType): Promise<boolean> {
    return await withCache(
      `cred:any:${type}`,
      async () => {
        const [row] = await db
          .select({ id: platformCredentialModel.id })
          .from(platformCredentialModel)
          .where(eq(platformCredentialModel.type, type))
          .limit(1)
        return row !== undefined
      },
      { ttlFor: presenceTtl, tags: [`cred:type:${type}`] },
    )
  }

  /**
   * The agency **System User** access token from the owner's WhatsApp platform
   * credential. Used to create WhatsApp assets (e.g. CAPI datasets) on behalf
   * of a client WABA so Meta attributes the dataset "Creator" to the business
   * system user instead of the personal user who connected the integration —
   * the embedded-signup flow already grants this system user access to the WABA
   * (`addSystemUser`). Returns `null` when the owner has no WhatsApp credential,
   * so callers can fall back to the connecting user's token and never break
   * provisioning.
   */
  async resolveWhatsappSystemUserToken(props: {
    ownerId: string
    tx?: DatabaseClient
  }): Promise<string | null> {
    const credential = await this.resolveForOwner({
      ownerId: props.ownerId,
      type: "whatsapp",
      tx: props.tx,
    })

    return credential?.config.systemUserToken ?? null
  }

  /**
   * Resolve the public (non-secret) credential config for a user, falling back
   * to the platform-global default when the user has not configured their own.
   * Used by the manage UI so a reseller sees the credential their workspaces
   * actually inherit. `isInherited` is `true` when the returned config is the
   * platform default rather than the user's own.
   */
  async resolvePublicForUser<T extends CredentialType>(props: {
    userId: string
    type: T
    tx?: DatabaseClient
  }): Promise<
    | {
        credentialId?: string
        publicConfig: CredentialPublicByType[T]
        isInherited: boolean
        isVerified: boolean
        notice: CredentialNotice | null
      }
    | undefined
  > {
    const userRow = await this.findForUser(props)
    if (userRow && !userRow.usePlatformCredential) {
      return {
        credentialId: userRow.id,
        publicConfig: await this._publicWithDerivedFlags(userRow),
        isInherited: false,
        isVerified: userRow.isVerified,
        notice: resolveCredentialNotice(props.type, userRow.publicConfig),
      }
    }

    const platformRow = await this.findPlatform({
      type: props.type,
      tx: props.tx,
    })
    if (platformRow) {
      return {
        publicConfig: await this._publicWithDerivedFlags(platformRow),
        isInherited: true,
        isVerified: platformRow.isVerified,
        // The reseller cannot act on the platform's credential.
        notice: null,
      }
    }

    return
  }

  /**
   * Public (non-secret) config of the platform-global credential for the admin
   * view. Unlike `findPlatform(...).publicConfig`, flags that older rows never
   * persisted are derived at read time (see `_publicWithDerivedFlags`).
   */
  async findPlatformPublic<T extends CredentialType>(props: {
    type: T
    tx?: DatabaseClient
  }): Promise<
    | {
        publicConfig: CredentialPublicByType[T]
        isVerified: boolean
        notice: CredentialNotice | null
      }
    | undefined
  > {
    const row = await this.findPlatform(props)
    return row
      ? {
          publicConfig: await this._publicWithDerivedFlags(row),
          isVerified: row.isVerified,
          notice: resolveCredentialNotice(props.type, row.publicConfig),
        }
      : undefined
  }

  // ─── Private helpers ─────────────────────────────────────────────────────────

  private _publicConfig<T extends CredentialType>(
    type: T,
    config: CredentialByType[T],
  ): CredentialPublicByType[T] {
    const schema = credentialPublicSchemas[type] as unknown as z.ZodType<
      CredentialPublicByType[T]
    >
    return schema.parse(config)
  }

  /**
   * Rows saved before `hasDeveloperToken` existed lack the flag in their stored
   * `publicConfig` even though the encrypted value holds a token. For googleAds
   * rows missing it, decrypt server-side and derive the boolean. The secret
   * itself never leaves this method.
   */
  private async _publicWithDerivedFlags<T extends CredentialType>(
    row: CredentialRow<T>,
  ): Promise<CredentialPublicByType[T]> {
    const stored = this._storedPublicConfig(row)
    if (
      row.type !== "googleAds" ||
      typeof (stored as { hasDeveloperToken?: unknown }).hasDeveloperToken ===
        "boolean"
    ) {
      return stored
    }
    try {
      const { config } = await this._decrypt(row)
      const hasDeveloperToken = Boolean(
        (config as { developerToken?: string }).developerToken,
      )
      return { ...stored, hasDeveloperToken } as CredentialPublicByType[T]
    } catch (err) {
      logger.error(
        { err, credentialId: row.id },
        "Failed to derive credential public flags",
      )
      return stored
    }
  }

  /** The stored `publicConfig` minus fields older code kept in it that are no longer public. */
  private _storedPublicConfig<T extends CredentialType>(
    row: CredentialRow<T>,
  ): CredentialPublicByType[T] {
    return (
      credentialStoredPublicConfigSchemas[row.type]?.parse(row.publicConfig) ??
      row.publicConfig
    )
  }

  /**
   * One credential by id, decrypted — for a resource that remembers which
   * credential it was made with (a Stripe Connect store, a webhook URL).
   * Undefined when it is gone or of another type.
   */
  async findDecryptedById<T extends CredentialType>(props: {
    id: string
    type: T
    tx?: DatabaseClient
  }): Promise<DecryptedCredential<T> | undefined> {
    const { tx = db } = props
    const [row] = await tx
      .select()
      .from(platformCredentialModel)
      .where(
        and(
          eq(platformCredentialModel.id, props.id),
          eq(platformCredentialModel.type, props.type),
        ),
      )
      .limit(1)
    if (!row) {
      return
    }
    return await this._decrypt(row as CredentialRow<T>)
  }

  private async _decrypt<T extends CredentialType>(
    row: CredentialRow<T>,
  ): Promise<DecryptedCredential<T>> {
    const blob = credentialEncryptedSchema.parse(row.value)
    const schema = credentialSchemas[row.type] as unknown as z.ZodType<
      CredentialByType[T]
    >
    const config = await encryptUtils.decryptObject(
      blob,
      schema,
      credentialAadFor(row),
    )
    const publicConfig = this._storedPublicConfig(row)
    return {
      id: row.id,
      userId: row.userId ?? null,
      type: row.type,
      publicConfig,
      config,
      isVerified: row.isVerified,
      verifiedAt: row.verifiedAt,
      webhookSecretProof: this._webhookSecretProof(row, publicConfig),
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    }
  }

  /**
   * Bound to the encrypted value that was read, so a delivery signed with a
   * secret replaced meanwhile neither proves nor enforces the new one. A secret
   * not entered through a form that says what it is (`hasVerifyToken`) cannot be
   * proven: anyone who guessed a made-up value could sign one event with it and
   * have every real delivery rejected.
   */
  private _webhookSecretProof<T extends CredentialType>(
    row: CredentialRow<T>,
    publicConfig: CredentialPublicByType[T] | undefined,
  ): WebhookSecretProof | undefined {
    if (
      !(
        publicConfig &&
        "hasVerifyToken" in publicConfig &&
        publicConfig.hasVerifyToken
      )
    ) {
      return
    }
    const sameSecret = and(
      eq(platformCredentialModel.id, row.id),
      eq(platformCredentialModel.value, row.value),
    )
    const refreshCache = async () => {
      try {
        await this.invalidateCacheTags(
          row.userId ? `cred:u:${row.userId}` : `cred:p:${row.type}`,
        )
      } catch (err) {
        // The cache expires on its own; a failed purge must not fail the delivery.
        logger.warn(
          { err, credentialId: row.id },
          "Failed to refresh the credential cache",
        )
      }
    }
    return {
      isProven: row.isVerified,
      markProven: async () => {
        try {
          await db
            .update(platformCredentialModel)
            .set({ isVerified: true, verifiedAt: new Date() })
            .where(
              and(sameSecret, eq(platformCredentialModel.isVerified, false)),
            )
          await refreshCache()
        } catch (err) {
          // The next signed delivery tries again.
          logger.error(
            { err, credentialId: row.id },
            "Failed to record a proven webhook secret",
          )
        }
      },
      isCurrentlyProven: async () => {
        const [current] = await db
          .select({ isVerified: platformCredentialModel.isVerified })
          .from(platformCredentialModel)
          .where(sameSecret)
          .limit(1)
        const isProven = current?.isVerified ?? false
        if (isProven !== row.isVerified) {
          await refreshCache()
        }
        return isProven
      },
    }
  }
}

export const platformCredentialService = new PlatformCredentialService()
