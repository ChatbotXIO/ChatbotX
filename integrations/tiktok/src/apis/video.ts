import {
  ChannelError,
  ChannelErrorCategory,
  type ChannelPostDetails,
  type ChannelPostListItem,
  type ChannelPostListPage,
  type ChannelPostMetricsItem,
  clampPageSize,
} from "@chatbotx.io/sdk"
import { rescue, throwBusinessApiError } from "../exception"
import { createTiktokBusinessClient } from "../lib/http-client"
import { buildTiktokVideoUrl } from "../lib/post-link"
import { tiktokCanListVideos } from "../lib/scopes"
import type {
  BusinessApiResponse,
  TiktokAuthValue,
  TiktokVideo,
  TiktokVideoListResult,
} from "../schema"

/**
 * Public video posts on the connected account, newest first, for the comment
 * automation post picker.
 *
 * Note the plural path segment (`videos`, not `video`) and that a post is keyed
 * by `item_id` here while every comment endpoint calls the same id `video_id`.
 *
 * `fields` is required in practice: TikTok returns only the fields asked for,
 * so an omitted list yields entries carrying nothing but `item_id`.
 */
export const listTiktokVideos = (
  accessToken: string,
  params: {
    businessId: string
    fields?: string[]
    cursor?: number
    maxCount?: number
    filters?: { video_ids: string[] }
  },
): Promise<TiktokVideoListResult> =>
  rescue("business/videos/list", async () => {
    const client = createTiktokBusinessClient(accessToken)
    const searchParams: Record<string, string> = {
      business_id: params.businessId,
      fields: JSON.stringify(
        params.fields ?? [
          "item_id",
          "caption",
          "thumbnail_url",
          "share_url",
          "create_time",
          "comments",
          "likes",
          "shares",
          "video_views",
        ],
      ),
    }
    if (params.cursor !== undefined) {
      searchParams.cursor = `${params.cursor}`
    }
    if (params.maxCount !== undefined) {
      searchParams.max_count = `${params.maxCount}`
    }
    if (params.filters) {
      searchParams.filters = JSON.stringify(params.filters)
    }

    const response = await client.get<
      BusinessApiResponse<TiktokVideoListResult>
    >("business/videos/list/", { searchParams })

    if (response.code !== 0) {
      throwBusinessApiError(response, "business/videos/list failed")
    }
    return response.data ?? {}
  })

/**
 * One owned video by id, or `null` when the account no longer has it.
 *
 * Behind the `video.list` scope. It is approved and requested, but a connection
 * made before the approval does not carry it until its owner re-authorizes, so
 * every caller must treat a rejection as "no details available" rather than an
 * error — a comment conversation has to stay usable without it. The id is
 * re-checked against `item_id` as a defensive guard, so a response that did
 * not honor `filters.video_ids` yields `null` rather than an unrelated
 * video's caption.
 */
export const findTiktokVideo = async (
  accessToken: string,
  params: { businessId: string; videoId: string },
): Promise<TiktokVideo | null> => {
  const result = await listTiktokVideos(accessToken, {
    businessId: params.businessId,
    filters: { video_ids: [params.videoId] },
    maxCount: 1,
  })
  return (
    result.videos?.find((video) => video.item_id === params.videoId) ?? null
  )
}

/** Videos per page and per metrics batch: TikTok's documented `max_count` ceiling. */
const MANAGED_PAGE_SIZE = 20

const NUMERIC_CURSOR = /^\d+$/

/** Maps a TikTok video into the channel-neutral post description. */
export const toChannelPostDetails = (
  video: TiktokVideo,
  username: string | undefined,
): ChannelPostDetails => ({
  caption: video.caption,
  permalink: video.share_url ?? buildTiktokVideoUrl(username, video.item_id),
  publishedAt: video.create_time ? new Date(video.create_time * 1000) : null,
  thumbnailUrl: video.thumbnail_url,
})

// The video list returns the connected user's own public videos; TikTok reports
// no separate creator, so the author stays `null`.
const toManagedPostListItem = (
  video: TiktokVideo,
  username: string | undefined,
): ChannelPostListItem => ({
  authorExternalId: null,
  authorName: null,
  caption: video.caption ?? null,
  commentsCount: video.comments ?? null,
  contentType: "video",
  externalPostId: video.item_id,
  liveStatus: null,
  mediaType: null,
  permalink:
    video.share_url ?? buildTiktokVideoUrl(username, video.item_id) ?? null,
  publishedAt: video.create_time ? new Date(video.create_time * 1000) : null,
  // A count TikTok did not report is unknown (`null`), never zero.
  reactionsCount: video.likes ?? null,
  sharesCount: video.shares ?? null,
  thumbnailUrl: video.thumbnail_url ?? null,
  viewsCount: video.video_views ?? null,
})

const assertCanListVideos = (auth: TiktokAuthValue): void => {
  if (!tiktokCanListVideos(auth)) {
    // A connection made before `video.list` was approved needs to re-authorize.
    throw new ChannelError(
      "The TikTok connection does not carry the video.list permission",
      ChannelErrorCategory.AUTH_FAILED,
    )
  }
}

/** One page of the account's videos, newest first. */
export const listManagedVideos = async (props: {
  auth: TiktokAuthValue
  cursor?: string
  limit: number
}): Promise<ChannelPostListPage> => {
  const { auth, cursor, limit } = props
  assertCanListVideos(auth)

  if (cursor !== undefined && !NUMERIC_CURSOR.test(cursor)) {
    throw new ChannelError(
      "Invalid TikTok video cursor",
      ChannelErrorCategory.PAYLOAD_INVALID,
    )
  }

  const result = await listTiktokVideos(auth.tokens.accessToken, {
    businessId: auth.metadata.openId,
    cursor: cursor === undefined ? undefined : Number(cursor),
    maxCount: clampPageSize(limit, MANAGED_PAGE_SIZE),
  })

  return {
    items: (result.videos ?? []).map((video) =>
      toManagedPostListItem(video, auth.metadata.username),
    ),
    nextCursor:
      result.has_more && result.cursor !== undefined
        ? String(result.cursor)
        : null,
  }
}

/**
 * One owned video by id for the callers that need it to exist. Throws before any
 * network call without the `video.list` grant. The lookup passes the documented
 * `filters.video_ids` parameter: an empty answer proves the filter was applied
 * and the video is not there (`NOT_FOUND`); a list without the requested id
 * means the filter was ignored, which says nothing about the video.
 */
const requireVideo = async (props: {
  auth: TiktokAuthValue
  postId: string
}): Promise<TiktokVideo> => {
  const { auth, postId } = props
  assertCanListVideos(auth)

  const result = await listTiktokVideos(auth.tokens.accessToken, {
    businessId: auth.metadata.openId,
    filters: { video_ids: [postId] },
    maxCount: 1,
  })
  const videos = result.videos ?? []
  const video = videos.find((candidate) => candidate.item_id === postId)
  if (video) {
    return video
  }
  throw new ChannelError(
    videos.length === 0
      ? "The TikTok video was not found"
      : "TikTok ignored the video filter, so the video could not be looked up",
    videos.length === 0
      ? ChannelErrorCategory.NOT_FOUND
      : ChannelErrorCategory.UNKNOWN,
  )
}

/**
 * Describes the video a comment was left on, for post tracking; the caller
 * treats every failure as best-effort.
 */
export const getTrackedVideoDetails = async (props: {
  auth: TiktokAuthValue
  postId: string
}): Promise<ChannelPostDetails> =>
  toChannelPostDetails(await requireVideo(props), props.auth.metadata.username)

/** One video by id with the listing's fields; throws when the account no longer has it. */
export const getManagedVideo = async (props: {
  auth: TiktokAuthValue
  postId: string
}): Promise<ChannelPostListItem> =>
  toManagedPostListItem(await requireVideo(props), props.auth.metadata.username)

/**
 * The counts of several videos, `MANAGED_PAGE_SIZE` ids per `video/list` call.
 * A video TikTok does not answer for (or one it returns without having been
 * asked for, when the filter is ignored) is absent from the result, so its
 * stored counts stay. A count TikTok did not report is `null` (unknown). TikTok
 * counts lag the real ones by 24-48 hours. An auth or API failure is thrown and
 * ends the batch.
 */
export const getVideosMetrics = async (props: {
  auth: TiktokAuthValue
  postIds: string[]
}): Promise<ChannelPostMetricsItem[]> => {
  const { auth, postIds } = props
  if (postIds.length === 0) {
    return []
  }
  assertCanListVideos(auth)

  const items: ChannelPostMetricsItem[] = []
  for (let start = 0; start < postIds.length; start += MANAGED_PAGE_SIZE) {
    const chunk = postIds.slice(start, start + MANAGED_PAGE_SIZE)
    const requested = new Set(chunk)
    const result = await listTiktokVideos(auth.tokens.accessToken, {
      businessId: auth.metadata.openId,
      filters: { video_ids: chunk },
      maxCount: chunk.length,
    })
    for (const video of result.videos ?? []) {
      if (!requested.has(video.item_id)) {
        continue
      }
      items.push({
        commentsCount: video.comments ?? null,
        externalPostId: video.item_id,
        reactionsCount: video.likes ?? null,
        sharesCount: video.shares ?? null,
        viewsCount: video.video_views ?? null,
      })
    }
  }
  return items
}
