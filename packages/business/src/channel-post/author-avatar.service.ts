import {
  type ChannelPostAuthorKey,
  type ChannelPostAuthorRow,
  channelPostAuthorKey,
  channelPostAuthorRepository,
} from "@chatbotx.io/database/repositories"
import { toLogSafeError } from "@chatbotx.io/logger"
import { LowJobAction, lowQueue } from "@chatbotx.io/worker-config"
import { logger } from "../logger"
import { resolveTenantSettings } from "../platform/settings"
import {
  AVATAR_ENQUEUE_MAX_PER_CALL,
  type AvatarPublisherKey,
  assertMetaCdnUrl,
  avatarRetryFetchedAt,
  type DestinationAvatarView,
  isAvatarStale,
  type RefreshAvatarOutcome,
  rehostMetaPicture,
} from "../publish-destination/avatar"
import { buildPostAuthorAvatarUrls } from "../publish-destination/avatar-url"
import { loadPublishCredentials } from "../publish-destination/credentials"
import { publishDestinationService } from "../publish-destination/service"
import { getPublicFileUrl } from "../utils"

/** The network call, injected so this package stays free of channel code. */
export type PostAuthorAvatarOps = {
  /**
   * The temporary picture URL of a creator on the inbox's network, or `null`
   * when the creator has none or the network has no creator pictures.
   */
  fetchPictureUrl: (input: {
    accessToken: string
    authorExternalId: string
    publisherKey: AvatarPublisherKey
  }) => Promise<string | null>
}

/** What the on-view route does for one creator picture. */
export type PostAuthorAvatarView = DestinationAvatarView

type AuthorRef = { channelPostAuthorId: string; workspaceId: string }

type InboxReadCredentials = {
  accessToken: string
  publisherKey: AvatarPublisherKey
}

export const postAuthorAvatarJobId = (channelPostAuthorId: string): string =>
  `refresh-post-author-avatar-${channelPostAuthorId}`

/** The inbox token a creator picture is read with, or null when the inbox has none usable. */
const loadInboxReadCredentials = async (input: {
  inboxId: string
  workspaceId: string
}): Promise<InboxReadCredentials | null> => {
  const destinations = await publishDestinationService.resolveInboxDestinations(
    { inboxIds: [input.inboxId], workspaceId: input.workspaceId },
  )
  const publishDestinationId = destinations.get(input.inboxId)
  if (!publishDestinationId) {
    return null
  }
  const result = await loadPublishCredentials({
    publishDestinationId,
    workspaceId: input.workspaceId,
  })
  if (
    !result.ok ||
    result.credentials.fence.kind !== "inbox" ||
    result.credentials.publisherKey === "tiktok"
  ) {
    return null
  }
  return {
    accessToken: result.credentials.accessToken,
    publisherKey: result.credentials.publisherKey,
  }
}

class ChannelPostAuthorAvatarService {
  /**
   * The picture URL of each creator, by `<inboxId>:<externalId>`: the stored
   * copy, or the signed on-view route while none is fetched yet or the last
   * fetch is stale. A creator with a recent "no picture" or failed fetch is
   * absent (the list shows initials). Creates the missing creator rows. Never
   * throws: a picture problem must not fail the posts list, which then shows
   * initials.
   */
  async listAvatarUrls(input: {
    authors: readonly ChannelPostAuthorKey[]
    workspaceId: string
  }): Promise<Map<string, string>> {
    try {
      return await this.readAvatarUrls(input)
    } catch (err) {
      logger.warn(
        { err: toLogSafeError(err), workspaceId: input.workspaceId },
        "post author avatar: list read failed, showing initials",
      )
      return new Map()
    }
  }

  private async readAvatarUrls(input: {
    authors: readonly ChannelPostAuthorKey[]
    workspaceId: string
  }): Promise<Map<string, string>> {
    const rows = await channelPostAuthorRepository.ensureMany(input)
    const urls = new Map<string, string>()
    if (rows.length === 0) {
      return urls
    }
    const { storageUrl } = await resolveTenantSettings({
      workspaceId: input.workspaceId,
    })
    const proxyUrls = await buildPostAuthorAvatarUrls({
      channelPostAuthorIds: rows
        .filter((row) => !row.avatar && isAvatarStale(row.avatarFetchedAt))
        .map((row) => row.id),
      workspaceId: input.workspaceId,
    })
    for (const row of rows) {
      const url = row.avatar
        ? getPublicFileUrl(row.avatar, storageUrl)
        : proxyUrls.get(row.id)
      if (url) {
        urls.set(channelPostAuthorKey(row), url)
      }
    }
    return urls
  }

  /**
   * The on-view path, the creator twin of the publish destination picture: a
   * stored copy wins; a recent "no picture" or failure serves the placeholder
   * without calling the network; otherwise the picture is resolved live so the
   * first view shows it, and the refresh job mirrors it. `null` when the row is
   * not the workspace's. Never throws for a network or credential problem.
   */
  async resolveForView(
    input: AuthorRef,
    ops: PostAuthorAvatarOps,
    now: Date = new Date(),
  ): Promise<PostAuthorAvatarView | null> {
    const row = await channelPostAuthorRepository.findById({
      id: input.channelPostAuthorId,
      workspaceId: input.workspaceId,
    })
    if (!row) {
      return null
    }
    if (row.avatar) {
      return { kind: "stored", path: row.avatar }
    }
    if (!isAvatarStale(row.avatarFetchedAt, now)) {
      return { kind: "placeholder" }
    }
    try {
      const url = await this.fetchPictureUrl(row, input.workspaceId, ops)
      if (!url) {
        await this.record(input, null, now)
        return { kind: "placeholder" }
      }
      await assertMetaCdnUrl(url)
      await this.enqueueRefresh({
        channelPostAuthorIds: [row.id],
        workspaceId: input.workspaceId,
      })
      return { kind: "fresh", url }
    } catch (err) {
      logger.warn(
        { err: toLogSafeError(err), ...input },
        "post author avatar: live resolve failed",
      )
      await this.record(input, null, avatarRetryFetchedAt(now))
      return { kind: "placeholder" }
    }
  }

  /**
   * The job body: fetches the creator picture with the inbox token, re-hosts it
   * under a workspace path and stores the path. Every outcome records
   * `avatarFetchedAt` (a failure back-dated, so it is retried a day later).
   * Never throws for a network, storage or credential problem.
   */
  async refresh(
    input: AuthorRef,
    ops: PostAuthorAvatarOps,
    now: Date = new Date(),
  ): Promise<RefreshAvatarOutcome> {
    const row = await channelPostAuthorRepository.findById({
      id: input.channelPostAuthorId,
      workspaceId: input.workspaceId,
    })
    if (!row) {
      return "skipped"
    }
    try {
      const url = await this.fetchPictureUrl(row, input.workspaceId, ops)
      if (!url) {
        await this.record(input, null, now)
        return "noPicture"
      }
      const path = await rehostMetaPicture({
        storagePath: `public/space/${input.workspaceId}/post-authors/${row.id}`,
        url,
      })
      await this.record(input, path, now)
      return "stored"
    } catch (err) {
      logger.warn(
        { err: toLogSafeError(err), ...input },
        "post author avatar: fetch failed",
      )
      await this.record(input, null, avatarRetryFetchedAt(now))
      return "failed"
    }
  }

  /**
   * Asks the `low` queue to refresh these creators' pictures, one fixed job id
   * per creator so repeated views collapse into one run. Best effort: never
   * throws, so a Redis outage cannot fail a list or a picture view.
   */
  async enqueueRefresh(input: {
    channelPostAuthorIds: readonly string[]
    workspaceId: string
  }): Promise<void> {
    const ids = [...new Set(input.channelPostAuthorIds)].slice(
      0,
      AVATAR_ENQUEUE_MAX_PER_CALL,
    )
    for (const channelPostAuthorId of ids) {
      try {
        await lowQueue.add(
          LowJobAction.refreshPostAuthorAvatar,
          {
            data: { channelPostAuthorId, workspaceId: input.workspaceId },
            type: LowJobAction.refreshPostAuthorAvatar,
          },
          {
            jobId: postAuthorAvatarJobId(channelPostAuthorId),
            removeOnComplete: { age: 60, count: 1000 },
            removeOnFail: { age: 3600, count: 1000 },
          },
        )
      } catch (err) {
        logger.warn(
          { err: toLogSafeError(err), channelPostAuthorId },
          "post author avatar: failed to enqueue a refresh",
        )
      }
    }
  }

  /** Throws when the inbox has no usable token, so the caller records a failure. */
  private async fetchPictureUrl(
    row: ChannelPostAuthorRow,
    workspaceId: string,
    ops: PostAuthorAvatarOps,
  ): Promise<string | null> {
    const credentials = await loadInboxReadCredentials({
      inboxId: row.inboxId,
      workspaceId,
    })
    if (!credentials) {
      throw new Error("The inbox has no usable token")
    }
    return await ops.fetchPictureUrl({
      accessToken: credentials.accessToken,
      authorExternalId: row.externalId,
      publisherKey: credentials.publisherKey,
    })
  }

  private async record(
    input: AuthorRef,
    avatar: string | null,
    fetchedAt: Date,
  ): Promise<void> {
    try {
      await channelPostAuthorRepository.recordAvatarFetch({
        avatar,
        fetchedAt,
        id: input.channelPostAuthorId,
        workspaceId: input.workspaceId,
      })
    } catch (err) {
      logger.warn(
        { err: toLogSafeError(err), ...input },
        "post author avatar: failed to record the fetch",
      )
    }
  }
}

export const channelPostAuthorAvatarService =
  new ChannelPostAuthorAvatarService()
