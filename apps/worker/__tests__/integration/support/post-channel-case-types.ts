import type { ChannelErrorCategory } from "@chatbotx.io/sdk"
import type { IntegrationJobReceiveComment } from "@chatbotx.io/worker-config"
import { numericId, type SeededChannel } from "./seed"

/**
 * One row per channel (and per Instagram login) of the channel-post chain tests.
 * Everything a channel needs that differs lives here; the scenarios in
 * `channel-post-comment.chain.test.ts` are written once and run for every row.
 *
 * DOCS STATUS of the fixtures (checked 2026-11-30, see each block):
 *  - VERIFIED = read on the official page; UNVERIFIED = the page is JS-rendered
 *    or does not show it, so the shape comes from the cited repo file or is
 *    labelled so. No field was invented: an UNVERIFIED value is only used where
 *    the production code reads it and the repo cites where it came from.
 */

export const CLIENT_SECRET = "e2e-client-secret"
export const VERIFY_TOKEN = "e2e-verify-token"
export const THREADS_APP_ID = "e2e-threads-app"
export const THREADS_VERSION = "v1.0"
export const META_VERSION = "v23.0"
export const CDN = "https://cdn.e2e.example.test"

/** A valid 1x1 PNG, so the thumbnail re-host's image probe accepts it. */
export const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
)

export type CaseWorld = {
  accountId: string
  inboxId: string
  /** The post id the comment webhook reports (the channel's own id). */
  postId: string
  thumbUrl: string
  workspaceId: string
}

export type Failure = {
  /** The `ChannelError` category the read must surface (`UNKNOWN` when absent: never permanent, never "deleted"). */
  category?: ChannelErrorCategory
  label: string
  respond: () => Response
}

export type PostChannelCase = {
  /** Authorization failure on the sync listing; TikTok's is a missing scope (no HTTP at all). */
  auth: {
    failure: Failure
    /** Whether the failure is a network answer (so the listing URL must be faked). */
    isNetwork: boolean
  }
  /** `inbox.channel`. */
  channel: "instagram" | "messenger" | "threads" | "tiktok"
  /** What the Posts UI's `metricsKnown` must say after the counts were read. */
  countsKnownAfterRead: {
    comments: boolean
    reactions: boolean
    shares: boolean
    views: boolean
  }
  /** Counts after the full read, as the node below reports them. */
  countsAfterRead: { comments: number; reactions: number; shares: number }
  /** Faked endpoint of the batch counts read, when it is not the single-post read. */
  armMetrics?: (world: CaseWorld) => void
  /** What a comment alone makes known before any read of the post's counts. */
  countsKnownBeforeRead: {
    comments: boolean
    reactions: boolean
    shares: boolean
    views: boolean
  }
  /** Caption and permalink the post node carries. */
  expectedDescription: (world: CaseWorld) => {
    caption: string
    permalink: string
  }
  /** Posts whose counts a batch job reads (`metricsBatchRead`). */
  hasMetricsBatch: boolean
  /** URL the post is read from for the description AND for the counts. */
  detailUrl: (world: CaseWorld) => string
  /** The webhook a comment arrives on, delivered through the REAL integration handler. */
  deliver: (
    world: CaseWorld,
    comment: { commentId: string; commenterId: string; text: string },
    /** Instagram only: the webhook field (`comments` by default, `live_comments` for a live broadcast). */
    options?: { field?: "comments" | "live_comments" },
  ) => Promise<IntegrationJobReceiveComment["data"][]>
  /** Requests `receiveComment` makes besides the post read (comment lookup, commenter identity). */
  incidental: (
    world: CaseWorld,
    comment: { commentId: string; commenterId: string },
  ) => void
  label: string
  /** URLs the sync listing reads (an auth failure is faked on every one). */
  listUrls: (world: CaseWorld) => string[]
  /** What a post read answers on success. */
  ok: (world: CaseWorld, request: Request) => Response
  /** A permalink the row keeps when the read only gives a partial answer (TikTok builds one). */
  partialPermalink: (world: CaseWorld) => string | null
  seed: (workspaceId: string, accountId: string) => Promise<SeededChannel>
  /** Seed of the auth-failure scenario (TikTok: no `video.list` scope). */
  seedAuthBroken?: (
    workspaceId: string,
    accountId: string,
  ) => Promise<SeededChannel>
  newPostId: (accountId: string) => string
  /** "Does not exist or no permission" answers: never prove the post is gone. */
  unreadable: Failure[]
  /** Transient answers that a later retry fixes. */
  transient: Failure[]
}

export const captureQueue = () => {
  const queued: IntegrationJobReceiveComment["data"][] = []
  return {
    queue: {
      add: (name: string, job: { data: unknown }) => {
        if (name === "incomingComment") {
          queued.push(job.data as IntegrationJobReceiveComment["data"])
        }
        return Promise.resolve()
      },
    },
    queued,
  }
}

export const COMMENTED_AT = 1_792_751_090

export const newThumbUrl = (): string => `${CDN}/thumb-${numericId()}.png`
