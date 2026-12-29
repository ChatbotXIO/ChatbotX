import { type DatabaseClient, db } from "@chatbotx.io/database/client"
import {
  CONNECT_LINK_BUNDLE_MAX_ACTIVE_PER_WORKSPACE,
  type ConnectLinkBundleStatus,
  connectLinkBundleTokenAad,
  type IntegrationType,
} from "@chatbotx.io/database/partials"
import {
  type ConnectLinkBundleAccountRow,
  type ConnectLinkBundleRow,
  connectLinkBundleRepository,
} from "@chatbotx.io/database/repositories"
import { encryptUtils } from "@chatbotx.io/encryption"
import { createId } from "@chatbotx.io/utils"
import { sql } from "drizzle-orm"
import { accountTokenIdFromCredential } from "../account-api-token/credential-id"
import {
  connectLinkBundleLimitReachedException,
  connectLinkBundleStaleException,
  connectLinkUnavailableException,
  issuerCredentialGoneException,
  notFoundException,
  validationException,
} from "../errors"
import {
  hashToken,
  randomUrlSafeString,
  TOKEN_BYTES,
} from "../workspace-api-token/credentials"
import {
  assertAddedProvidersEligible,
  CONNECT_LINK_BUNDLE_TOKEN_PREFIX,
  type ConnectLinkBundleView,
  decodeCursor,
  deriveConnectLinkBundleStatus,
  describeBundleUpdate,
  encodeCursor,
  normalizeName,
  normalizeProviders,
  openBundleToken,
  resolveExpiry,
} from "./helpers"
import { ConnectLinkBundleHostedService } from "./hosted-service"

export {
  CONNECT_LINK_BUNDLE_TOKEN_PREFIX,
  type ConnectLinkBundleView,
  deriveConnectLinkBundleStatus,
} from "./helpers"

const MAX_LIST_LIMIT = 100
const DEFAULT_LIST_LIMIT = 25

type ConnectLinkBundleIssuer = {
  issuerUserId?: string | null
  issuerTokenId?: string | null
  issuerCredentialId?: string | null
}

class ConnectLinkBundleService extends ConnectLinkBundleHostedService {
  /**
   * A writer passes its transaction: the count is read there, so a read that
   * fails rolls the write back instead of answering an error for a change that
   * committed.
   */
  private async toView(
    bundle: ConnectLinkBundleRow,
    tx?: DatabaseClient,
  ): Promise<ConnectLinkBundleView> {
    const counts = await connectLinkBundleRepository.countConnectedAccounts(
      {
        workspaceId: bundle.workspaceId,
        bundleIds: [bundle.id],
      },
      tx,
    )
    return {
      bundle,
      status: deriveConnectLinkBundleStatus(bundle),
      connectedAccountCount: counts.get(bundle.id) ?? 0,
    }
  }

  /** Locks the bundle and requires it to be editable: found, still active. */
  private async lockActive(
    input: { id: string; workspaceId: string },
    tx: DatabaseClient,
  ): Promise<ConnectLinkBundleRow> {
    const bundle = await connectLinkBundleRepository.lockById(input, tx)
    if (!bundle) {
      throw notFoundException("Connect link not found")
    }
    if (deriveConnectLinkBundleStatus(bundle) !== "active") {
      throw connectLinkUnavailableException()
    }
    return bundle
  }

  private async sealToken(input: {
    workspaceId: string
    bundleId: string
  }): Promise<{
    token: string
    tokenHash: string
    tokenEncrypted: Awaited<ReturnType<typeof encryptUtils.encryptObject>>
  }> {
    const token = `${CONNECT_LINK_BUNDLE_TOKEN_PREFIX}${randomUrlSafeString(TOKEN_BYTES)}`
    return {
      token,
      tokenHash: await hashToken(token),
      tokenEncrypted: await encryptUtils.encryptObject(
        { token },
        connectLinkBundleTokenAad(input.workspaceId, input.bundleId),
      ),
    }
  }

  /**
   * `providers` must already be restricted to what the workspace may offer
   * (`eligibleProviders`); the token is returned once here and can be read
   * again with `revealToken` while the link is active.
   */
  async create(
    input: {
      workspaceId: string
      name?: string
      providers: readonly IntegrationType[]
      eligibleProviders: readonly IntegrationType[]
      /** Omitted = the default lifetime; `null` = until turned off. */
      expiresInDays?: number | null
    } & ConnectLinkBundleIssuer,
  ): Promise<{ view: ConnectLinkBundleView; token: string }> {
    const now = new Date()
    const providers = normalizeProviders(input.providers)
    assertAddedProvidersEligible({
      providers,
      current: [],
      eligible: input.eligibleProviders,
    })
    const id = createId()
    const sealed = await this.sealToken({
      workspaceId: input.workspaceId,
      bundleId: id,
    })
    const values = {
      id,
      workspaceId: input.workspaceId,
      name: normalizeName(input.name, now),
      providers,
      tokenHash: sealed.tokenHash,
      tokenEncrypted: sealed.tokenEncrypted,
      expiresAt: resolveExpiry(input.expiresInDays, now),
      issuerUserId: input.issuerUserId ?? null,
      issuerTokenId: input.issuerTokenId ?? null,
      issuerCredentialId: input.issuerCredentialId ?? null,
    }
    // A per-workspace transaction lock makes the count and the insert one
    // step, so concurrent creates cannot overshoot the cap.
    const bundle = await db.transaction(async (tx) => {
      // Every issuer row first, user -> workspace token -> account token (the
      // order of every deletion of an issuer). An account token's credential id
      // has no foreign key, so its lock is what makes `deleteToken` wait for
      // this insert, or this create see the token gone.
      const issuerExists =
        await connectLinkBundleRepository.lockIssuersForKeyShare(
          {
            issuerUserId: values.issuerUserId,
            issuerTokenId: values.issuerTokenId,
            issuerAccountTokenId: accountTokenIdFromCredential(
              values.issuerCredentialId,
            ),
          },
          tx,
        )
      if (!issuerExists) {
        throw issuerCredentialGoneException()
      }
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${`connect-link-bundle-cap:${input.workspaceId}`}, 0))`,
      )
      const active = await connectLinkBundleRepository.countActive(
        { workspaceId: input.workspaceId },
        tx,
      )
      if (active >= CONNECT_LINK_BUNDLE_MAX_ACTIVE_PER_WORKSPACE) {
        throw connectLinkBundleLimitReachedException()
      }
      return await connectLinkBundleRepository.insert(values, tx)
    })
    await this.safeAudit("create", `created connect link bundle "${id}"`)
    return {
      view: {
        bundle,
        status: deriveConnectLinkBundleStatus(bundle, now),
        connectedAccountCount: 0,
      },
      token: sealed.token,
    }
  }

  /** The row alone (no counts): for callers that only authorize or read the channels. */
  async getBundle(input: {
    id: string
    workspaceId: string
  }): Promise<ConnectLinkBundleRow> {
    const bundle = await connectLinkBundleRepository.findById(input)
    if (!bundle) {
      throw notFoundException("Connect link not found")
    }
    return bundle
  }

  async get(input: {
    id: string
    workspaceId: string
  }): Promise<ConnectLinkBundleView> {
    return await this.toView(await this.getBundle(input))
  }

  /**
   * The plaintext token, only while the link is active (it is cleared on
   * turn-off and expiry). Callers decide who may see it.
   */
  async revealToken(
    bundle: Pick<
      ConnectLinkBundleRow,
      "id" | "workspaceId" | "revokedAt" | "expiresAt"
    >,
  ): Promise<string | null> {
    if (deriveConnectLinkBundleStatus(bundle) !== "active") {
      return null
    }
    const input = { id: bundle.id, workspaceId: bundle.workspaceId }
    const sealed = await connectLinkBundleRepository.findTokenEncrypted(input)
    if (!sealed) {
      return null
    }
    return await openBundleToken(sealed, input)
  }

  /**
   * Keyset page, active links first. `allowedProviders` keeps only links whose
   * channels are all in the list, in SQL, so a caller authorized for a subset
   * never sees a thinned page.
   */
  async list(input: {
    workspaceId: string
    cursor?: string
    limit?: number
    allowedProviders?: readonly IntegrationType[]
    status?: ConnectLinkBundleStatus
  }): Promise<{ data: ConnectLinkBundleView[]; nextCursor: string | null }> {
    const limit = Math.min(input.limit ?? DEFAULT_LIST_LIMIT, MAX_LIST_LIMIT)
    const decoded = decodeCursor(input.cursor)
    const asOf =
      decoded?.asOf ?? (await connectLinkBundleRepository.databaseNow())
    const rows = await connectLinkBundleRepository.list({
      workspaceId: input.workspaceId,
      asOf,
      after: decoded?.after,
      limit: limit + 1,
      allowedProviders: input.allowedProviders && [...input.allowedProviders],
      status: input.status,
    })
    const page = rows.slice(0, limit)
    const counts = await connectLinkBundleRepository.countConnectedAccounts({
      workspaceId: input.workspaceId,
      bundleIds: page.map((row) => row.id),
    })
    const last = page.at(-1)
    return {
      data: page.map(({ rank: _rank, ...bundle }) => ({
        bundle,
        status: deriveConnectLinkBundleStatus(bundle),
        connectedAccountCount: counts.get(bundle.id) ?? 0,
      })),
      nextCursor:
        rows.length > limit && last ? encodeCursor({ ...last, asOf }) : null,
    }
  }

  /** `bundle` is a row the caller already read with `getBundle` (and authorized). */
  async listAccounts(input: {
    bundle: Pick<ConnectLinkBundleRow, "id" | "workspaceId">
    before?: string
    limit?: number
  }): Promise<{
    data: ConnectLinkBundleAccountRow[]
    nextCursor: string | null
  }> {
    const limit = Math.min(input.limit ?? DEFAULT_LIST_LIMIT, MAX_LIST_LIMIT)
    const rows = await connectLinkBundleRepository.listAccounts({
      workspaceId: input.bundle.workspaceId,
      bundleId: input.bundle.id,
      before: input.before,
      limit: limit + 1,
    })
    const data = rows.slice(0, limit)
    return {
      data,
      nextCursor: rows.length > limit ? (data.at(-1)?.id ?? null) : null,
    }
  }

  /**
   * Renames and/or changes the channels. Removing a channel cancels that
   * channel's unfinished attempts at once. `eligibleProviders` is required
   * only when `providers` is given.
   */
  async update(input: {
    id: string
    workspaceId: string
    expectedRevision: number
    name?: string
    providers?: readonly IntegrationType[]
    eligibleProviders?: readonly IntegrationType[]
  }): Promise<ConnectLinkBundleView> {
    if (input.name === undefined && input.providers === undefined) {
      throw validationException("name", "Provide `name` or `providers`.")
    }
    const { before, view } = await db.transaction(async (tx) => {
      const bundle = await this.lockActive(input, tx)
      if (bundle.revision !== input.expectedRevision) {
        throw connectLinkBundleStaleException()
      }
      const providers = input.providers
        ? normalizeProviders(input.providers)
        : undefined
      if (providers) {
        assertAddedProvidersEligible({
          providers,
          current: bundle.providers,
          eligible: input.eligibleProviders ?? [],
        })
        const removed = bundle.providers.filter(
          (provider) => !providers.includes(provider),
        )
        if (removed.length > 0) {
          await connectLinkBundleRepository.revokeUnfinishedChildren(
            {
              workspaceId: bundle.workspaceId,
              bundleId: bundle.id,
              providers: removed,
              keepBrowserNonce: true,
            },
            tx,
          )
        }
      }
      const row = await connectLinkBundleRepository.update(
        {
          id: bundle.id,
          workspaceId: bundle.workspaceId,
          expectedRevision: input.expectedRevision,
          values: {
            ...(input.name === undefined
              ? {}
              : { name: normalizeName(input.name, new Date()) }),
            ...(providers ? { providers } : {}),
          },
        },
        tx,
      )
      if (!row) {
        throw connectLinkBundleStaleException()
      }
      return { before: bundle, view: await this.toView(row, tx) }
    })
    await this.safeAudit("update", describeBundleUpdate(before, view.bundle))
    return view
  }

  /** "New link": a fresh token on the same row. Every unfinished attempt of the old one is cancelled. */
  async rotate(input: {
    id: string
    workspaceId: string
    expectedRevision: number
  }): Promise<{ view: ConnectLinkBundleView; token: string }> {
    const sealed = await this.sealToken({
      workspaceId: input.workspaceId,
      bundleId: input.id,
    })
    const view = await db.transaction(async (tx) => {
      const bundle = await this.lockActive(input, tx)
      if (bundle.revision !== input.expectedRevision) {
        throw connectLinkBundleStaleException()
      }
      await connectLinkBundleRepository.revokeUnfinishedChildren(
        { workspaceId: bundle.workspaceId, bundleId: bundle.id },
        tx,
      )
      // The old address stops here: a browser that finished an attempt a moment
      // ago must not be handed the new one through its cookie.
      await connectLinkBundleRepository.clearBrowserNonces(
        { workspaceId: bundle.workspaceId, bundleId: bundle.id },
        tx,
      )
      const row = await connectLinkBundleRepository.update(
        {
          id: bundle.id,
          workspaceId: bundle.workspaceId,
          expectedRevision: input.expectedRevision,
          values: {
            tokenHash: sealed.tokenHash,
            tokenEncrypted: sealed.tokenEncrypted,
          },
        },
        tx,
      )
      if (!row) {
        throw connectLinkBundleStaleException()
      }
      return await this.toView(row, tx)
    })
    await this.safeAudit("update", `rotated connect link bundle "${input.id}"`)
    return { view, token: sealed.token }
  }

  /**
   * "Turn off": irreversible. Idempotent for a link that is already off; an
   * expired link is read-only (410).
   */
  async revoke(input: {
    id: string
    workspaceId: string
  }): Promise<ConnectLinkBundleView> {
    const result = await db.transaction(async (tx) => {
      const bundle = await connectLinkBundleRepository.lockById(input, tx)
      if (!bundle) {
        throw notFoundException("Connect link not found")
      }
      const status = deriveConnectLinkBundleStatus(bundle)
      if (status === "turned_off") {
        return { view: await this.toView(bundle, tx), changed: false }
      }
      if (status === "expired") {
        throw connectLinkUnavailableException()
      }
      // The cookies stay: a browser returning from a provider is told the link
      // is turned off. The address itself is unreadable once it is off.
      await connectLinkBundleRepository.revokeUnfinishedChildren(
        {
          workspaceId: bundle.workspaceId,
          bundleId: bundle.id,
          keepBrowserNonce: true,
        },
        tx,
      )
      const row = await connectLinkBundleRepository.revoke(input, tx)
      return {
        view: await this.toView(row ?? bundle, tx),
        changed: Boolean(row),
      }
    })
    if (result.changed) {
      await this.safeAudit(
        "delete",
        `turned off connect link bundle "${input.id}"`,
      )
    }
    return result.view
  }
}

export const connectLinkBundleService = new ConnectLinkBundleService()
