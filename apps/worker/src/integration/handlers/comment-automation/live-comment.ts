import { distributedStore } from "@chatbotx.io/redis"
import type {
  ChannelPostLiveState,
  ChannelPostLiveStatus,
} from "@chatbotx.io/utils/channel-post"
import { logger } from "../../../lib/logger"

/**
 * A post stays known-live for the whole private-reply window: comments keep
 * arriving on the replay after the broadcast ends, and Meta still accepts a
 * private reply to them for 7 days.
 */
const LIVE_POST_TTL_SECONDS = 7 * 24 * 60 * 60

/**
 * Holds only broadcasts Facebook confirmed. The earlier `comment-live-post:`
 * keys also held unconfirmed guesses (reels), so they must never be read again.
 */
const livePostKey = (integrationId: string, postId: string) =>
  `comment-confirmed-live-post:${integrationId}:${postId}`

const CONFIRMED_LIVE_STATES = new Set<ChannelPostLiveState | null | undefined>([
  "live",
  "ended",
])

/** Whether the stored post is a broadcast, on the air or over. */
const isStoredBroadcast = (status: ChannelPostLiveStatus | null): boolean =>
  status === "live" || status === "ended"

/**
 * Decides whether a Facebook comment was made on a live broadcast.
 *
 * Instagram needs none of this — its `live_comments` webhook field says so.
 * Facebook delivers a live comment as an ordinary `feed` comment, so the
 * answer comes from the attachment lookup `receiveComment` already makes
 * (`lookupLiveState`).
 *
 * The post is remembered once Facebook confirms the broadcast (`live` or
 * `ended`). That keeps the answer right when a later lookup cannot say (Graph
 * rate limits hit hardest exactly during a busy live) and for a comment left
 * on the replay, which may carry no broadcast timestamp.
 *
 * An unconfirmed state is never remembered and never read as live on its own:
 * reel comments produce it too, and one wrong guess would turn every comment
 * of that reel away from the `all` automations for a week. The post's stored
 * broadcast status decides it instead.
 */
export async function resolveLiveComment(params: {
  integrationId: string
  postId: string
  /** `null` is an ordinary post; `undefined` when the Graph lookup failed. */
  lookupLiveState: ChannelPostLiveState | null | undefined
  /** Read only when the lookup could not say and the post is not remembered. */
  loadStoredLiveStatus: () => Promise<ChannelPostLiveStatus | null>
}): Promise<boolean> {
  const { integrationId, postId, lookupLiveState, loadStoredLiveStatus } =
    params
  const key = livePostKey(integrationId, postId)

  if (CONFIRMED_LIVE_STATES.has(lookupLiveState)) {
    await distributedStore
      .put(key, true, LIVE_POST_TTL_SECONDS)
      .catch((err: unknown) => {
        logger.warn(
          { err, integrationId, postId },
          "resolveLiveComment: failed to remember live post",
        )
      })
    return true
  }

  const known = await distributedStore
    .get<boolean>(key)
    .catch((err: unknown) => {
      logger.warn(
        { err, integrationId, postId },
        "resolveLiveComment: failed to read live post cache",
      )
      return null
    })
  if (known) {
    return true
  }
  if (lookupLiveState === null) {
    return false
  }

  const storedLiveStatus = await loadStoredLiveStatus().catch(
    (err: unknown) => {
      logger.warn(
        { err, integrationId, postId },
        "resolveLiveComment: failed to read the stored live status",
      )
      return null
    },
  )
  if (isStoredBroadcast(storedLiveStatus)) {
    return true
  }
  logger.warn(
    { integrationId, postId, lookupLiveState },
    "resolveLiveComment: live status unknown, treating comment as a regular post comment",
  )
  return false
}
