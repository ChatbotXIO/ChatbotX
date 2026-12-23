import type { ChannelPostRefreshPurpose } from "@chatbotx.io/utils/channel-post"
import { zodBigintIdAsString } from "@chatbotx.io/utils/zod"
import { Queue } from "bullmq"
import { z } from "zod"
import {
  defaultJobOptions,
  fakeQueue,
  getQueueConnection,
  isNoRedisEnv,
} from "../../lib/connection"
import { queueNames } from "../../lib/types"
import type {
  IntegrationJobReceiveComment,
  LowRoutedIntegrationJob,
} from "../integration"

/**
 * Workload-class queue for jobs that are individually *light* (short, I/O-bound)
 * but arrive in *high volume* and are *low priority* — they must always yield to
 * the latency-sensitive `integration` queue that drives customer replies.
 *
 * Like `heavy`, this queue is intentionally NOT tied to one product domain:
 * enqueue work here whenever running it on a latency-sensitive domain worker
 * would starve customer-facing throughput during a burst. Current tenants are
 * the Coexist/Customer-Scan media backfill jobs (attachment mirroring, contact
 * avatar mirroring), and the bookkeeping ingress that `enqueueIntegrationJob`
 * routes here (read receipts, delivery statuses, channel echoes); future
 * light-but-bulky jobs can join with their own action.
 */
export const LowJobAction = {
  coexistAttachmentDownload: "coexistAttachmentDownload",
  updateContactAvatar: "updateContactAvatar",
  replayMissedComment: "replayMissedComment",
  resyncConversationMessages: "resyncConversationMessages",
  syncChannelPosts: "syncChannelPosts",
  refreshChannelPost: "refreshChannelPost",
  refreshChannelPostMetrics: "refreshChannelPostMetrics",
  reconnectPublishFanOut: "reconnectPublishFanOut",
  refreshPublishDestinationAvatar: "refreshPublishDestinationAvatar",
  refreshPostAuthorAvatar: "refreshPostAuthorAvatar",
  recheckPublishDestinationScopes: "recheckPublishDestinationScopes",
  zaloPersonalQrLogin: "zaloPersonalQrLogin",
  tiktokPersonalQrLogin: "tiktokPersonalQrLogin",
  backfillFirstCustomerMessageAt: "backfillFirstCustomerMessageAt",
  // Routed here by `enqueueIntegrationJob`; same strings as IntegrationJobAction.
  messageStatus: "messageStatus",
  contactMarkAsRead: "contactMarkAsRead",
  incomingMessageEcho: "incomingMessageEcho",
  liveVideoStatusChange: "liveVideoStatusChange",
} as const

export type LowJobAction = (typeof LowJobAction)[keyof typeof LowJobAction]

/**
 * BullMQ priority for bulk producers on this queue (attachment mirroring,
 * avatar mirroring, missed-comment replay). Jobs without a priority run first,
 * so the unprioritized receipts/echoes always pass a backlog of these.
 */
export const LOW_BULK_PRIORITY = 10

/**
 * Mirror a Coexist historical attachment's bytes to object storage and persist
 * the resulting S3 path on the `Attachment` row. `originPath` carries a pending
 * sentinel (Graph URL or `wa-media:<id>`) until this job resolves it.
 *
 * Idempotency: jobId `att-${attachmentId}` dedups concurrent enqueues; the
 * handler additionally checks the originPath prefix to no-op on retries where a
 * prior worker already finished the upload.
 *
 * `restore` re-uploads an already mirrored attachment into its existing storage
 * key instead (its object was evicted); that path never writes the row.
 */
export type LowJobCoexistAttachmentDownload = {
  type: typeof LowJobAction.coexistAttachmentDownload
  data: {
    attachmentId: string
    workspaceId: string
    channel: "messenger" | "whatsapp" | "instagram"
    integrationId: string
    restore?: boolean
    // Parent message createdAt (epoch ms): routes the sharded lookup.
    messageCreatedAt?: number
  }
}

/**
 * Fetch a contact's profile picture from the channel's Graph/API, mirror the
 * bytes to our object storage, and persist the storage path on the Contact row.
 * Dispatched per-contact after Coexist historical sync / Automatic Customer Scan
 * upsert contacts (which only carry name/sourceId, not avatar).
 */
export type LowJobUpdateContactAvatar = {
  type: typeof LowJobAction.updateContactAvatar
  data: {
    workspaceId: string
    contactInboxId: string
    sourceId: string
  }
}

/**
 * One comment of a "process missed comments" run: ingested exactly like its
 * channel's webhook, then run through the one automation in `replay`. A run can
 * hold thousands of these, which is why they live here and never on the
 * `integration` queue that answers live customers. `workspaceId` is the
 * automation's, carried so the worker can apply `withBlockedOwnerGuard`.
 */
export type LowJobReplayMissedComment = {
  type: typeof LowJobAction.replayMissedComment
  data: IntegrationJobReceiveComment["data"] & {
    workspaceId: string
    replay: { automationId: string }
  }
}

/**
 * Reads one contact inbox's Messenger/Instagram thread back from Meta and
 * stores what no webhook delivered (the replies an ad sends by itself), with
 * the same operation as the inbox "sync messages" button.
 */
export type LowJobResyncConversationMessages = {
  type: typeof LowJobAction.resyncConversationMessages
  data: {
    workspaceId: string
    conversationId: string
    contactId: string
    contactInboxId: string
  }
}

/**
 * One slice of a channel's post sync: reads up to a few pages of the inbox's
 * posts and hands the rest to the next scanner tick.
 */
export type LowJobSyncChannelPosts = {
  type: typeof LowJobAction.syncChannelPosts
  data: { inboxId: string; workspaceId: string }
}

/** Re-reads one post from its channel: its counts, or that it is gone. */
export type LowJobRefreshChannelPost = {
  type: typeof LowJobAction.refreshChannelPost
  data: {
    channelPostId: string
    /** Set when the refresh follows a publish from Posts: the composed post is told once the counts are read. */
    publishedTarget?: { socialPostId: string; targetId: string }
    /** Absent: the plain refresh (publish follow-up, button). `enrich`: fill a post a comment created, retried until it succeeds. */
    purpose?: ChannelPostRefreshPurpose
    workspaceId: string
  }
}

/**
 * Re-reads the counts of several posts of ONE inbox in a single channel call
 * (at most 50 posts). Best effort: runs once, never retried.
 */
export type LowJobRefreshChannelPostMetrics = {
  type: typeof LowJobAction.refreshChannelPostMetrics
  data: {
    channelPostIds: string[]
    inboxId: string
    workspaceId: string
  }
}

/**
 * The rest of a Facebook-login reconnect fan-out that did not fit the inline
 * budget (100 pages / 20 s): refresh the other inbox integrations of the same
 * person in the same workspace. Idempotent (a refreshed row is simply matched
 * again) and guarded exactly like the inline run: same workspace, same app
 * client id, same stored authorizer, connected inbox only, never creates one.
 *
 * `encryptedPages` is the JSON of an `EncryptedData` blob (AAD bound to the
 * workspace and the Facebook user) holding the page ids and page tokens; no
 * token ever sits in Redis in plaintext. jobId `reconnect-fan-out-<workspace>-<facebookUserId>-h<hop>`
 * dedups a second reconnect while one is queued or running; a job that runs out
 * of budget enqueues the next hop (never its own id), up to a bounded hop count.
 */
export type LowJobReconnectPublishFanOut = {
  type: typeof LowJobAction.reconnectPublishFanOut
  data: {
    workspaceId: string
    /**
     * ISO time the reconnect began (its authorization generation): rows written
     * after it are never overwritten with this job's older snapshot, and rows
     * this job writes are stamped with it.
     */
    authorizedAt: string
    clientId: string
    facebookUserId: string
    encryptedPages: string
    /** Permissions the reconnect saw (same user, same app); null when unknown. */
    grantedScopes: string[] | null
    kinds: ("messenger" | "instagramFacebook")[]
    /** The row the reconnect already refreshed; the job never touches it. */
    selectedIntegrationId?: string
    /** Continuation count: 0 for the first job, +1 per continuation, capped by the service. */
    hop: number
  }
}

/**
 * Fetches and re-hosts the page or profile picture of one inbox publish
 * destination (Facebook Page, Instagram, Threads). Carries ids only: the worker
 * loads the token itself, so no credential sits in Redis. jobId
 * `refresh-publish-destination-avatar-<destinationId>` dedups a connect, a
 * reconnect and the list backfill that all ask for the same destination.
 */
export type LowJobRefreshPublishDestinationAvatar = {
  type: typeof LowJobAction.refreshPublishDestinationAvatar
  data: { workspaceId: string; publishDestinationId: string }
}

/**
 * Fetches and re-hosts the picture of one post creator (`ChannelPostAuthor`).
 * Ids only: the worker loads the inbox token itself. jobId
 * `refresh-post-author-avatar-<id>` dedups the list views that ask for it.
 */
export type LowJobRefreshPostAuthorAvatar = {
  type: typeof LowJobAction.refreshPostAuthorAvatar
  data: { workspaceId: string; channelPostAuthorId: string }
}

/**
 * Re-reads the granted permissions of the inbox publish destinations a Posts
 * Connect tab showed, from the platform (`debug_token` of the stored token),
 * one destination after the other. Ids only (the worker loads the token). One
 * job per request with a generated job id: the per-destination Redis claims
 * (not the job id) keep overlapping requests from reading a destination twice.
 */
export type LowJobRecheckPublishDestinationScopes = {
  type: typeof LowJobAction.recheckPublishDestinationScopes
  data: { destinationIds: string[]; workspaceId: string }
}

/**
 * One personal Zalo QR login. It mostly waits for a person to scan a code and
 * confirm on the phone (up to three minutes); the worker caps how many run at
 * once per process (`ZALO_PERSONAL_QR_CONCURRENCY`) and parks the rest, so they
 * never fill the queue's slots. The QR image and progress live in Redis
 * (`zaloPersonalQrSessionStore`), never in the job payload.
 */
export type LowJobZaloPersonalQrLogin = {
  type: typeof LowJobAction.zaloPersonalQrLogin
  data: {
    /** The `zaloPersonalQrSessionStore` login this job drives. */
    sessionId: string
    workspaceId: string
  }
}

/**
 * One TikTok personal account QR login: the worker runs a headless Chrome on
 * TikTok's QR page until the QR is scanned, expires or is cancelled. Like the
 * Zalo login it mostly waits on a person, so each process runs a few at once
 * (`TIKTOK_PERSONAL_QR_CONCURRENCY`) and parks the rest. The QR image and
 * progress live in Redis (`tiktokPersonalQrSessionStore`), never in the job.
 */
export type LowJobTiktokPersonalQrLogin = {
  type: typeof LowJobAction.tiktokPersonalQrLogin
  data: {
    /** The `tiktokPersonalQrSessionStore` login this job drives. */
    sessionId: string
    workspaceId: string
  }
}

/**
 * One step of the `Conversation.firstCustomerMessageAt` backfill. The job IS
 * the durable cursor: `runStart` (when the run began) is set by whoever starts
 * the run and carried unchanged by every later job; `afterConversationId` is the
 * primary-key position the previous step reached (`null` = from the first
 * conversation).
 *
 * Why: the live writers only propose the time of the message they record, so a
 * stored marker may be later than the true earliest contact message. Each step
 * selects EVERY conversation created before `runStart`, whatever its marker, and
 * lowers or fills it (it never raises one), scanning a bounded global
 * primary-key window per statement. The job covers every workspace, frozen ones
 * included (it only fills a column derived from existing data, so a renewed plan
 * or a cancelled deletion needs no rerun), which is why it has no top-level
 * `workspaceId`. Rerunning the whole backfill is safe.
 *
 * An unfinished step queues the next one with the new `afterConversationId`. A
 * failed job (including a statement timeout) keeps its payload (`removeOnFail`
 * age), so a stalled run resumes from exactly where it stopped by retrying that
 * failed job, or by removing it and then re-adding its payload (the retained job
 * holds its id, so a bare re-add is a duplicate and does nothing).
 *
 * Nothing enqueues the first job but `pnpm --filter worker
 * backfill:first-customer-message`. Built to be started by hand, once an
 * `EXPLAIN (ANALYZE, BUFFERS)` of its queries is approved.
 */
const firstCustomerMessageBackfillCursorSchema = z.object({
  /** ISO timestamp taken once when the run started: conversations created at or after it are the live writers' alone. */
  runStart: z.iso.datetime(),
  /** Primary-key position the previous step reached; `null` starts the walk. */
  afterConversationId: zodBigintIdAsString().nullable(),
})

export type FirstCustomerMessageBackfillCursor = z.infer<
  typeof firstCustomerMessageBackfillCursorSchema
>

export type LowJobBackfillFirstCustomerMessageAt = {
  type: typeof LowJobAction.backfillFirstCustomerMessageAt
  data: {
    cursor: FirstCustomerMessageBackfillCursor
  }
}

/** `first-customer-message-backfill-<runStart ms>-<after|start>`: one job per run and cursor position, so a double enqueue of a step is a no-op and a later run (another start time) is not swallowed by an earlier run's retained ids. */
export const firstCustomerMessageBackfillJobId = (
  cursor: FirstCustomerMessageBackfillCursor,
): string =>
  `first-customer-message-backfill-${new Date(cursor.runStart).getTime()}-${cursor.afterConversationId ?? "start"}`

/** `zalo-qr-<sessionId>`: one job per login, so a double enqueue is a no-op. */
export const zaloPersonalQrLoginJobId = (sessionId: string): string =>
  `zalo-qr-${sessionId}`

/** `tiktok-qr-<sessionId>`: one job per login, so a double enqueue is a no-op. */
export const tiktokPersonalQrLoginJobId = (sessionId: string): string =>
  `tiktok-qr-${sessionId}`

export type LowJobData =
  | LowJobBackfillFirstCustomerMessageAt
  | LowJobZaloPersonalQrLogin
  | LowJobTiktokPersonalQrLogin
  | LowJobRecheckPublishDestinationScopes
  | LowJobReconnectPublishFanOut
  | LowJobRefreshPublishDestinationAvatar
  | LowJobRefreshPostAuthorAvatar
  | LowJobCoexistAttachmentDownload
  | LowJobSyncChannelPosts
  | LowJobRefreshChannelPost
  | LowJobRefreshChannelPostMetrics
  | LowJobUpdateContactAvatar
  | LowJobReplayMissedComment
  | LowJobResyncConversationMessages
  | LowRoutedIntegrationJob

export const lowQueue = isNoRedisEnv()
  ? fakeQueue
  : new Queue<LowJobData>(queueNames.enum.low, {
      connection: getQueueConnection(queueNames.enum.low),
      defaultJobOptions,
    })

/**
 * Queues a personal Zalo QR login on `low`. One attempt: a retried login would
 * show the user a second QR the dialog never asked for; a failed login ends as
 * `failed` and the user starts again.
 */
export const enqueueZaloPersonalQrLogin = (
  data: LowJobZaloPersonalQrLogin["data"],
) =>
  lowQueue.add(
    LowJobAction.zaloPersonalQrLogin,
    { type: LowJobAction.zaloPersonalQrLogin, data },
    {
      jobId: zaloPersonalQrLoginJobId(data.sessionId),
      attempts: 1,
      removeOnComplete: true,
      removeOnFail: { count: 1000 },
    },
  )

/**
 * Queues a TikTok personal QR login. One attempt: a retry would show a QR
 * nobody asked for; a failed login is recorded as `failed` and the user
 * starts again.
 */
export const enqueueTiktokPersonalQrLogin = (
  data: LowJobTiktokPersonalQrLogin["data"],
) =>
  lowQueue.add(
    LowJobAction.tiktokPersonalQrLogin,
    { type: LowJobAction.tiktokPersonalQrLogin, data },
    {
      jobId: tiktokPersonalQrLoginJobId(data.sessionId),
      attempts: 1,
      removeOnComplete: true,
      removeOnFail: { count: 1000 },
    },
  )

/**
 * How long a conversation stays quiet before its thread is read back: an ad's
 * automatic replies follow the customer's message within a second or two.
 */
const CONVERSATION_RESYNC_DEBOUNCE_MS = 30_000
const CONVERSATION_RESYNC_RETRY_MS = 60_000
const CONVERSATION_RESYNC_FAILED_RETENTION_SECONDS = 24 * 60 * 60

/**
 * Queues one read-back of a contact inbox's thread on `low`, debounced: a
 * burst of messages ends in a single sync, run once the conversation has been
 * quiet for the debounce time.
 */
export const enqueueConversationMessageResync = (
  data: LowJobResyncConversationMessages["data"],
) =>
  lowQueue.add(
    LowJobAction.resyncConversationMessages,
    { type: LowJobAction.resyncConversationMessages, data },
    {
      delay: CONVERSATION_RESYNC_DEBOUNCE_MS,
      attempts: 3,
      backoff: { type: "exponential", delay: CONVERSATION_RESYNC_RETRY_MS },
      removeOnComplete: true,
      removeOnFail: { age: CONVERSATION_RESYNC_FAILED_RETENTION_SECONDS },
      deduplication: {
        id: `inbox-resync-${data.contactInboxId}`,
        ttl: CONVERSATION_RESYNC_DEBOUNCE_MS,
        extend: true,
        replace: true,
        // A message arriving while the sync runs gets its own sync after it.
        keepLastIfActive: true,
      },
    },
  )

const FIRST_CUSTOMER_MESSAGE_BACKFILL_RETRY_MS = 60_000
const FIRST_CUSTOMER_MESSAGE_BACKFILL_RETENTION_SECONDS = 7 * 24 * 60 * 60

/**
 * Queues the batch at `cursor` on `low`, behind the latency-sensitive work
 * (`LOW_BULK_PRIORITY`) and after `delayMs`, the pause that spreads a run's
 * batches out. Three attempts with backoff: a batch is idempotent (`LEAST`).
 * Completed ids are kept for the retention so the same step cannot be queued
 * twice; failed ones are kept for the same time, payload included, so the run
 * can be resumed.
 */
export const enqueueFirstCustomerMessageBackfill = (
  cursor: FirstCustomerMessageBackfillCursor,
  delayMs = 0,
) => {
  const validCursor = firstCustomerMessageBackfillCursorSchema.parse(cursor)
  return lowQueue.add(
    LowJobAction.backfillFirstCustomerMessageAt,
    {
      type: LowJobAction.backfillFirstCustomerMessageAt,
      data: { cursor: validCursor },
    },
    {
      jobId: firstCustomerMessageBackfillJobId(validCursor),
      delay: delayMs,
      priority: LOW_BULK_PRIORITY,
      attempts: 3,
      backoff: {
        type: "exponential",
        delay: FIRST_CUSTOMER_MESSAGE_BACKFILL_RETRY_MS,
      },
      removeOnComplete: {
        age: FIRST_CUSTOMER_MESSAGE_BACKFILL_RETENTION_SECONDS,
      },
      removeOnFail: {
        age: FIRST_CUSTOMER_MESSAGE_BACKFILL_RETENTION_SECONDS,
      },
    },
  )
}
