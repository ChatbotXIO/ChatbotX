import { accessTokenMatches } from "@chatbotx.io/database/auth-cas"
import type { DatabaseClient } from "@chatbotx.io/database/client"
import {
  and,
  db,
  eq,
  findOrFail,
  inArray,
  sql,
} from "@chatbotx.io/database/client"
import { connectionRepository } from "@chatbotx.io/database/repositories"
import { integrationTiktokModel } from "@chatbotx.io/database/schema"
import type { IntegrationTiktokModel } from "@chatbotx.io/database/types"
import {
  buildTiktokVideoUrl,
  findTiktokVideo,
  getTiktokDirectReplyStatus,
  type TiktokAuthValue,
  type TiktokDirectReplyStatus,
  tiktokCanListVideos,
  tiktokCanMessage,
  updateTiktokDirectReplyStatus,
} from "@chatbotx.io/integration-tiktok"
import { distributedStore } from "@chatbotx.io/redis"
import type { AuthValue } from "@chatbotx.io/sdk"
import { BaseService } from "../base.service"
import {
  CONNECTION_STORE_BINDINGS,
  type ConnectionQuotaConsumption,
  recordRefreshedAuth,
  upsertConnectionRow,
  withQuotaCompensation,
} from "../connection"
import {
  connectionStateService,
  type DisconnectTransactionScope,
} from "../connection/state-service"
import {
  ChatbotXException,
  channelDuplicatedException,
  notFoundException,
} from "../errors"
import { flowService } from "../flow/service"
import { inboxService } from "../inbox/service"
import { makeAuthStore } from "../integration-context/auth-store"
import { logger } from "../logger"
import { assertReferencable } from "../template/installed-resource.service"

/**
 * How long a withheld comment stays eligible for a re-check. Covers the
 * scheduled re-checks (a few minutes) with room for a late `set_to_public`.
 */
const COMMENT_IDENTITY_WITHHELD_TTL_SECONDS = 60 * 60

const commentIdentityWithheldKey = (props: {
  integrationIdentifier: string
  commentId: string
}) =>
  `tiktok:comment-identity-withheld:${props.integrationIdentifier}:${props.commentId}`

/** The post a TikTok comment conversation sits on, as far as it can be resolved. */
export type TiktokPostDetails = {
  text?: string
  picture?: string
  from: { id: string; name: string }
  createdAt?: string
  link?: string
  /**
   * True when the caption and thumbnail were lost to a *transient* failure — the
   * API call threw, or answered with no video — rather than to the connection
   * simply not holding `video.list`.
   *
   * Only the transient case is worth retrying, and the caller needs to tell them
   * apart to decide how long to cache this: a missing scope is a stable state
   * that will answer identically all day, while a timeout pinned for 24 hours is
   * a caption-less post card long after TikTok recovered.
   */
  degraded?: boolean
}

/**
 * Cache tag for everything derived from one inbox's TikTok video reads.
 *
 * Shared with the builder query that writes those entries: re-authorizing is
 * the only way a connection gains `video.list`, and without dropping the
 * entries written while the scope was missing the caption and thumbnail stay
 * absent for the rest of the TTL — with no way for the owner to force a refresh
 * from the UI, which reads exactly like "granting the scope did nothing".
 */
export const tiktokPostDetailsCacheTag = (inboxId: string): string =>
  `tiktok-post-details:${inboxId}`

class TiktokIntegrationService extends BaseService {
  findById(props: { id: string; workspaceId: string }) {
    return findOrFail({
      table: integrationTiktokModel,
      where: { id: props.id, workspaceId: props.workspaceId },
      message: "Integration TikTok not found",
    })
  }

  findAll() {
    return db
      .select({
        id: integrationTiktokModel.id,
        workspaceId: integrationTiktokModel.workspaceId,
        inboxId: integrationTiktokModel.inboxId,
        auth: integrationTiktokModel.auth,
      })
      .from(integrationTiktokModel)
  }

  /**
   * Runs `fn` holding the lock every TikTok token refresh takes.
   *
   * It is the SDK auth store's own lock (keyed by the mirrored `Connection`,
   * or by the row before one exists), so the scheduled job, the builder's
   * refresh buttons and the SDK's on-demand refresh can never run at once.
   * That matters because TikTok rotates refresh tokens from 2026-12-01: two
   * refreshes racing on one refresh token leave the loser holding a revoked
   * one. Read the auth inside `fn`, never before it.
   */
  async withTokenRefreshLock<T>(
    integration: { id: string; inboxId?: string | null },
    fn: () => Promise<T>,
  ): Promise<T> {
    const authStore = makeAuthStore<TiktokAuthValue>("tiktok", integration)
    return authStore.withLock ? await authStore.withLock(fn) : await fn()
  }

  findAllByWorkspaceIds(workspaceIds: string[]) {
    if (workspaceIds.length === 0) {
      return Promise.resolve([])
    }
    return db
      .select({
        id: integrationTiktokModel.id,
        workspaceId: integrationTiktokModel.workspaceId,
        inboxId: integrationTiktokModel.inboxId,
        auth: integrationTiktokModel.auth,
      })
      .from(integrationTiktokModel)
      .where(inArray(integrationTiktokModel.workspaceId, workspaceIds))
  }

  /**
   * Sets (or clears, with `null`) the flow sent to a contact's first message
   * on this account. The flow must belong to the workspace, and a flow a
   * template uninstall is removing cannot be picked: the reference commits
   * under the flow's template lock, like the Messenger/Instagram welcome flow.
   */
  async updateWelcomeFlow(props: {
    workspaceId: string
    id: string
    welcomeFlowId: string | null
  }): Promise<{ welcomeFlowId: string | null }> {
    const { workspaceId, id, welcomeFlowId } = props
    await this.findById({ id, workspaceId })
    if (welcomeFlowId) {
      await flowService.assertAllExist({
        workspaceId,
        flowIds: [welcomeFlowId],
      })
    }

    await db.transaction(async (tx) => {
      if (welcomeFlowId) {
        await assertReferencable({
          workspaceId,
          parents: [{ kind: "flow", resourceId: welcomeFlowId }],
          tx,
        })
      }
      await tx
        .update(integrationTiktokModel)
        .set({ welcomeFlowId })
        .where(
          and(
            eq(integrationTiktokModel.id, id),
            eq(integrationTiktokModel.workspaceId, workspaceId),
          ),
        )
    })

    await this.audit(
      "update",
      welcomeFlowId
        ? "set the TikTok welcome flow"
        : "cleared the TikTok welcome flow",
    )

    return { welcomeFlowId }
  }

  /** The welcome flow of the TikTok account behind an inbox, or `null`. */
  async findWelcomeFlowIdByInbox(props: {
    workspaceId: string
    inboxId: string
  }): Promise<string | null> {
    const row = await db.query.integrationTiktokModel.findFirst({
      columns: { welcomeFlowId: true },
      where: { inboxId: props.inboxId, workspaceId: props.workspaceId },
    })
    return row?.welcomeFlowId ?? null
  }

  async updateAuth(props: {
    id: string
    workspaceId: string
    auth: Record<string, unknown>
    /**
     * Compare-and-set for the refresh paths: the write lands only while this is
     * still the stored access token. Returns `false` when it was skipped.
     */
    expectedAccessToken?: string
  }): Promise<boolean> {
    const [row] = await db
      .update(integrationTiktokModel)
      .set({ auth: props.auth, tokenRefreshError: null })
      .where(
        and(
          eq(integrationTiktokModel.id, props.id),
          eq(integrationTiktokModel.workspaceId, props.workspaceId),
          props.expectedAccessToken
            ? accessTokenMatches(
                integrationTiktokModel.auth,
                props.expectedAccessToken,
              )
            : undefined,
        ),
      )
      .returning({ openId: integrationTiktokModel.openId })

    if (!row) {
      if (props.expectedAccessToken) {
        return false
      }
      throw notFoundException("TikTok integration not found")
    }

    await recordRefreshedAuth({
      workspaceId: props.workspaceId,
      provider: "tiktok",
      sourceId: row.openId,
      auth: props.auth as AuthValue,
    })
    return true
  }

  /**
   * Turns TikTok's Comment-to-Message on or off for one connected account.
   *
   * TikTok's own rejection text is the only thing that says WHICH eligibility
   * rule an account failed — registered in Vietnam, Indonesia or Thailand;
   * owner over 18; a Registered Business Account or one that has run Messaging
   * Ads; messaging permissions set to "Requests". So it is surfaced verbatim
   * rather than replaced with a generic failure.
   *
   * A comments-only connection holds no messaging scope, so it is refused
   * before the call, with a reason TikTok's own answer would not give.
   */
  async setCommentToMessage(props: {
    workspaceId: string
    id: string
    enabled: boolean
  }): Promise<TiktokDirectReplyStatus> {
    const { workspaceId, id, enabled } = props
    const integration = await this.findById({ id, workspaceId })
    const auth = integration.auth as TiktokAuthValue
    const status: TiktokDirectReplyStatus = enabled ? "ENABLE" : "DISABLE"

    if (!tiktokCanMessage(auth)) {
      throw new ChatbotXException(
        "This TikTok connection has no messaging permission, so Comment-to-Message cannot be used. TikTok Business Messaging is not available to accounts registered in the EEA, Switzerland or the UK.",
      )
    }

    try {
      await updateTiktokDirectReplyStatus(
        auth.tokens.accessToken,
        auth.metadata.openId,
        status,
      )
    } catch (error) {
      logger.error(
        { err: error, id, workspaceId },
        "Failed to update TikTok Comment-to-Message",
      )
      throw new ChatbotXException(
        error instanceof Error
          ? error.message
          : "Failed to update TikTok Comment-to-Message",
      )
    }

    await this.cacheCommentToMessageStatus({ id, workspaceId, status })

    await this.audit(
      "update",
      `${enabled ? "enabled" : "disabled"} TikTok Comment-to-Message`,
    )

    return status
  }

  /**
   * Re-reads the setting from TikTok and re-caches it.
   *
   * Exists because the toggle can be flipped in the TikTok app, and because
   * every connection made before this shipped carries no cached value at all —
   * without a way to ask, those rows would read "off" forever. `null` when
   * TikTok answered without a status: leaving the cache alone beats recording
   * a guess the toggle would then present as fact.
   */
  async refreshCommentToMessage(props: {
    workspaceId: string
    id: string
  }): Promise<TiktokDirectReplyStatus | null> {
    const { workspaceId, id } = props
    const integration = await this.findById({ id, workspaceId })
    const auth = integration.auth as TiktokAuthValue

    let status: TiktokDirectReplyStatus | undefined
    try {
      status = await getTiktokDirectReplyStatus(
        auth.tokens.accessToken,
        auth.metadata.openId,
      )
    } catch (error) {
      logger.error(
        { err: error, id, workspaceId },
        "Failed to read the TikTok Comment-to-Message setting",
      )
      throw new ChatbotXException(
        error instanceof Error
          ? error.message
          : "Failed to read the TikTok Comment-to-Message setting",
      )
    }

    if (!status) {
      return null
    }

    await this.cacheCommentToMessageStatus({ id, workspaceId, status })
    return status
  }

  /**
   * Caches the status on the integration's auth metadata.
   *
   * A cache, never the authority — the owner can flip Comment-to-Message inside
   * the TikTok app and nothing notifies us, which is why a re-check exists.
   *
   * Writes ONLY `auth.metadata.commentToMessage`, in the database, never the
   * whole `auth` read before the TikTok call: a token refresh landing during
   * that call would otherwise be overwritten with the old tokens — and from
   * 2026-12-01 TikTok revokes a refresh token once it has been used, so the
   * restored one would leave the connection unable to refresh at all.
   */
  private async cacheCommentToMessageStatus(props: {
    id: string
    workspaceId: string
    status: TiktokDirectReplyStatus
  }): Promise<void> {
    const commentToMessage = {
      status: props.status,
      checkedAt: new Date().toISOString(),
    }
    const [row] = await db
      .update(integrationTiktokModel)
      .set({
        auth: sql`jsonb_set(
          ${integrationTiktokModel.auth},
          '{metadata}',
          coalesce(${integrationTiktokModel.auth} -> 'metadata', '{}'::jsonb)
            || jsonb_build_object('commentToMessage', ${JSON.stringify(commentToMessage)}::jsonb)
        )`,
      })
      .where(
        and(
          eq(integrationTiktokModel.id, props.id),
          eq(integrationTiktokModel.workspaceId, props.workspaceId),
        ),
      )
      .returning({ id: integrationTiktokModel.id })

    if (!row) {
      throw notFoundException("TikTok integration not found")
    }
  }

  /**
   * Remembers the `unique_identifier` this account comments under, so a comment
   * whose lookup comes back empty can still be told apart from the account's
   * own (see `TiktokAuthValue.metadata.ownerUniqueIdentifier`).
   *
   * Writes ONLY that one metadata field, in the database, for the same reason
   * `cacheCommentToMessageStatus` does: writing back a whole `auth` read
   * earlier could restore tokens a refresh has just replaced. A refresh racing
   * this write may drop the field; the next own comment records it again.
   */
  async rememberOwnerUniqueIdentifier(props: {
    id: string
    workspaceId: string
    uniqueIdentifier: string
  }): Promise<void> {
    await db
      .update(integrationTiktokModel)
      .set({
        auth: sql`jsonb_set(
          ${integrationTiktokModel.auth},
          '{metadata}',
          coalesce(${integrationTiktokModel.auth} -> 'metadata', '{}'::jsonb)
            || jsonb_build_object('ownerUniqueIdentifier', ${props.uniqueIdentifier}::text)
        )`,
      })
      .where(
        and(
          eq(integrationTiktokModel.id, props.id),
          eq(integrationTiktokModel.workspaceId, props.workspaceId),
        ),
      )
  }

  /**
   * Marks a comment whose commenter lookup came back empty, so its automation
   * was withheld. Only a marked comment is looked at again — by the scheduled
   * re-checks, or when TikTok reports it `set_to_public` — which keeps a shop
   * un-hiding an old comment from triggering a reply to it.
   *
   * Holds the comment as first delivered: a later `set_to_public` event is
   * not documented to carry the text, and the automation matches on it.
   */
  markCommentIdentityWithheld<T>(props: {
    integrationIdentifier: string
    commentId: string
    comment: T
  }): Promise<void> {
    return distributedStore.put(
      commentIdentityWithheldKey(props),
      props.comment,
      COMMENT_IDENTITY_WITHHELD_TTL_SECONDS,
    )
  }

  /** The comment `markCommentIdentityWithheld` stored, or `null` once settled or expired. */
  findCommentIdentityWithheld<T>(props: {
    integrationIdentifier: string
    commentId: string
  }): Promise<T | null> {
    return distributedStore.get<T>(commentIdentityWithheldKey(props))
  }

  clearCommentIdentityWithheld(props: {
    integrationIdentifier: string
    commentId: string
  }): Promise<void> {
    return distributedStore.delete(commentIdentityWithheldKey(props))
  }

  async markTokenRefreshError(props: {
    id: string
    workspaceId: string
    error: string
    isRevoked: boolean
  }): Promise<void> {
    const [row] = await db
      .update(integrationTiktokModel)
      .set({ tokenRefreshError: props.error })
      .where(
        and(
          eq(integrationTiktokModel.id, props.id),
          eq(integrationTiktokModel.workspaceId, props.workspaceId),
        ),
      )
      .returning({
        openId: integrationTiktokModel.openId,
        inboxId: integrationTiktokModel.inboxId,
      })

    if (!row) {
      logger.warn(
        { integrationId: props.id, workspaceId: props.workspaceId },
        "Unable to mark TikTok token refresh error: integration not found",
      )
      return
    }

    if (props.isRevoked) {
      await connectionStateService.markUnhealthyByIdentifier({
        provider: "tiktok",
        identifier: row.openId,
        workspaceId: props.workspaceId,
        inboxId: row.inboxId,
        reason: "token_revoked",
      })
      return
    }

    await connectionStateService.markDegradedByIdentifier({
      provider: "tiktok",
      identifier: row.openId,
      reason: "refresh_failed",
      workspaceId: props.workspaceId,
    })
  }

  async listByWorkspace(
    where: Partial<Pick<IntegrationTiktokModel, "workspaceId">>,
  ): Promise<IntegrationTiktokModel[]> {
    return await db.query.integrationTiktokModel.findMany({
      where,
      orderBy: {
        createdAt: "asc",
      },
    })
  }

  /**
   * An inbox's connection, scoped to the workspace that claims it.
   *
   * Never look one up by `inboxId` alone: an inbox id is not a secret, so an
   * unscoped lookup lets a member of one workspace read another's connection by
   * passing its id. Same contract as the messenger/instagram equivalents —
   * throws rather than returning null, so a caller cannot forget the check.
   */
  findByInboxIdForWorkspace(props: {
    inboxId: string
    workspaceId: string
  }): Promise<IntegrationTiktokModel> {
    return findOrFail({
      table: integrationTiktokModel,
      where: { inboxId: props.inboxId, workspaceId: props.workspaceId },
      message: "Integration TikTok not found",
    })
  }

  /**
   * The video a comment conversation sits on.
   *
   * Unlike the Meta channels, this cannot rely on the API call succeeding. The
   * caption and thumbnail live behind `business/video/list/`, and while its
   * `video.list` scope is approved, a connection made before that approval does
   * not carry it until its owner re-authorizes. So the call is attempted only
   * when the connection actually granted the scope, and a failure is never
   * fatal — a comment conversation has to stay usable without it.
   *
   * What always works is derived from the connection itself: the account that
   * owns the video is the connected account, so its name and the canonical video
   * URL need no network at all.
   *
   * The two ways of ending up on that fallback are NOT the same, so the result
   * says which one happened (`degraded`): a connection without the scope will
   * answer identically until its owner re-authorizes, while a thrown call or a
   * video the API did not return is worth asking about again shortly.
   */
  async getPostDetails(props: {
    workspaceId: string
    inboxId: string
    postId: string
  }): Promise<TiktokPostDetails> {
    const { workspaceId, inboxId, postId } = props
    const integration = await this.findByInboxIdForWorkspace({
      inboxId,
      workspaceId,
    })

    const auth = integration.auth as TiktokAuthValue
    const from = { id: integration.openId, name: integration.name }
    const fallback: TiktokPostDetails = {
      from,
      link: buildTiktokVideoUrl(auth.metadata?.username, postId),
    }

    if (!tiktokCanListVideos(auth)) {
      return fallback
    }

    try {
      const video = await findTiktokVideo(auth.tokens.accessToken, {
        businessId: auth.metadata.openId,
        videoId: postId,
      })
      if (!video) {
        // The scope is there and the call worked, so an absent video is either
        // a deletion or a list that has not caught up yet — the second is worth
        // re-asking about, and telling them apart costs another call.
        return { ...fallback, degraded: true }
      }
      return {
        text: video.caption,
        picture: video.thumbnail_url,
        from,
        createdAt: video.create_time
          ? new Date(video.create_time * 1000).toISOString()
          : undefined,
        link: video.share_url ?? fallback.link,
      }
    } catch (err) {
      logger.warn(
        { err, inboxId, postId },
        "Unable to load TikTok video details; falling back to the derived link",
      )
      return { ...fallback, degraded: true }
    }
  }

  /**
   * Inboxes of the workspace's TikTok connections that cannot read a video's
   * caption (no `video.list` grant — connected before the scope was approved,
   * or the owner unticked it). A `hashtags` comment automation skips every
   * comment on these until the owner reconnects, so the form warns about them.
   * Returns ids only: the rows carry tokens that must never reach a client.
   */
  async listInboxIdsWithoutCaptionAccess(props: {
    workspaceId: string
  }): Promise<string[]> {
    const integrations = await this.listByWorkspace({
      workspaceId: props.workspaceId,
    })
    return integrations
      .filter(
        (integration) =>
          !tiktokCanListVideos(integration.auth as TiktokAuthValue),
      )
      .map((integration) => integration.inboxId)
  }

  async findByOpenId(openId: string): Promise<IntegrationTiktokModel | null> {
    return (
      (await db.query.integrationTiktokModel.findFirst({
        where: { openId },
      })) ?? null
    )
  }

  /**
   * Whether another workspace still holds a TikTok row for this account. Any
   * such row blocks the connect — `IntegrationTiktok_openId_key` is global —
   * whatever state its inbox is in, so status is deliberately not filtered.
   */
  private async isOpenIdHeldByAnotherWorkspace(input: {
    tx: DatabaseClient
    openId: string
    workspaceId: string
  }): Promise<boolean> {
    const row = await input.tx.query.integrationTiktokModel.findFirst({
      columns: { id: true },
      where: {
        openId: input.openId,
        workspaceId: { ne: input.workspaceId },
      },
    })
    return row !== undefined
  }

  async connect(input: {
    workspaceId: string
    ownerId: string
    openId: string
    username: string
    displayName: string
    auth: Record<string, unknown>
  }): Promise<{
    wasCreated: boolean
    integration: { id: string } | undefined
  }> {
    const { workspaceId, ownerId, openId, username, displayName, auth } = input

    const quotaConsumption: ConnectionQuotaConsumption = {
      consumed: false,
      workspaceUsageIncremented: false,
    }

    const { wasCreated, inboxId, integration } = await withQuotaCompensation(
      {
        ownerId,
        quotaConsumption,
        context: { provider: "tiktok", workspaceId },
      },
      () =>
        db.transaction(async (tx) => {
          // Guards against two different workspaces claiming the same TikTok
          // account. The OAuth callback turns the `channelDuplicated` code
          // into the "already connected to another workspace" toast.
          //
          // Checked by `openId` first: it is what `IntegrationTiktok_openId_key`
          // enforces across every workspace, and it never changes. The inbox
          // `sourceId` the username check below reads does not identify the
          // account reliably — a connect through a connect session stores the
          // `openId` there, the OAuth callback the username, and the owner can
          // rename the account. Missing it here let the insert hit the unique
          // index instead, which surfaced as a 500 page.
          if (
            await this.isOpenIdHeldByAnotherWorkspace({
              tx,
              openId,
              workspaceId,
            })
          ) {
            throw channelDuplicatedException()
          }
          if (
            await inboxService.isConnected({
              tx,
              channel: "tiktok",
              sourceId: username,
              workspaceId,
            })
          ) {
            throw channelDuplicatedException()
          }

          const { inbox, wasCreated: inboxWasCreated } =
            await inboxService.create({
              tx,
              ownerId,
              data: {
                workspaceId,
                name: displayName,
                channel: "tiktok",
                sourceId: username,
              },
              skipQuota: true,
            })

          const existing = await connectionRepository.findByProviderSourceId(
            { workspaceId, provider: "tiktok", sourceId: openId },
            tx,
          )

          await upsertConnectionRow({
            tx,
            workspaceId,
            provider: "tiktok",
            kind: "channel",
            descriptor: { sourceId: openId, displayName },
            auth: auth as AuthValue,
            // A fresh token clears the last refresh-cron error (needs
            // `tokenRefreshError` in the tiktok store binding).
            extraConfig: { tokenRefreshError: null },
            existing,
            store: CONNECTION_STORE_BINDINGS.tiktok as NonNullable<
              (typeof CONNECTION_STORE_BINDINGS)["tiktok"]
            >,
            ownerId,
            quotaConsumption,
            inboxId: inbox.id,
          })

          const row = await findOrFail({
            table: integrationTiktokModel,
            where: { inboxId: inbox.id },
            client: tx,
            message: "Integration TikTok not found",
          })

          return {
            wasCreated: inboxWasCreated,
            inboxId: inbox.id,
            integration: row,
          }
        }),
    )

    // Re-authorizing is how a connection gains `video.list`, so anything cached
    // from the scope-less state has to go now — otherwise the post card stays
    // caption-less for the rest of the TTL and the owner has no way to refresh
    // it. Best-effort by design: a failed invalidation must not undo a
    // successful connect.
    await this.invalidateCacheTags(tiktokPostDetailsCacheTag(inboxId)).catch(
      (err) => {
        // The connection itself is already committed. A cache the invalidation
        // could not reach costs a stale post card until its TTL runs out, which
        // is not a reason to report a successful connect as failed.
        logger.warn(
          { err, inboxId },
          "Connected TikTok but could not drop its cached post details",
        )
      },
    )

    return { wasCreated, integration }
  }

  async disconnect(input: {
    workspaceId: string
    id: string
    inboxId: string
    ownerId: string
    tx?: DatabaseClient
    pendingRelease?: DisconnectTransactionScope["pendingRelease"]
  }): Promise<void> {
    const { workspaceId, id, inboxId, ownerId } = input

    await connectionStateService.runDisconnectInTransaction(
      input,
      async (client, pendingRelease) => {
        await client
          .delete(integrationTiktokModel)
          .where(
            and(
              eq(integrationTiktokModel.id, id),
              eq(integrationTiktokModel.workspaceId, workspaceId),
            ),
          )
        await connectionStateService.disconnectInbox({
          inboxId,
          workspaceId,
          ownerId,
          tx: client,
          pendingRelease,
        })
      },
    )
  }
}

export const tiktokIntegrationService = new TiktokIntegrationService()
