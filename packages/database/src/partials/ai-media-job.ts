import type { CarouselKind } from "@chatbotx.io/utils/post-studio-catalog"

export const aiMediaJobKinds = [
  "image",
  "video",
  "carousel",
  "aiVideo",
] as const
export type AiMediaJobKind = (typeof aiMediaJobKinds)[number]

export const aiMediaJobStatuses = [
  "queued",
  "running",
  "ready",
  "failed",
  "canceled",
] as const
export type AiMediaJobStatus = (typeof aiMediaJobStatuses)[number]

/**
 * Statuses whose `resultFileIds` may still be used (by a newer claim, or by a
 * reader of the finished job). A `canceled` or `failed` row's files are
 * garbage, so they are never kept for it.
 */
export const aiMediaJobStatusesWithUsableResult: readonly AiMediaJobStatus[] = [
  "queued",
  "running",
  "ready",
]

/** Why a speech provider could not read a scene (what ElevenLabs or OpenAI answered). */
export const voiceFailureReasons = [
  "voiceCreditsExhausted",
  "voiceKeyInvalid",
  "voiceQuotaExceeded",
  "voiceNotFound",
  "voiceRateLimited",
  "voiceFailed",
] as const
export type VoiceFailureReason = (typeof voiceFailureReasons)[number]

/**
 * Why a video that asked for a voice-over was made without sound: nothing
 * connected can read, a scene is longer than the model takes, or the provider
 * failed (`voiceFailureReasons`).
 */
export const voiceSkippedReasons = [
  "voiceNotConnected",
  "voiceTextTooLong",
  ...voiceFailureReasons,
] as const
export type VoiceSkippedReason = (typeof voiceSkippedReasons)[number]

/** `done` of `total` units (scenes, slides, images) finished. */
export type AiMediaJobProgress = {
  done: number
  total: number
  /**
   * A slideshow video was rendered without its voice-over (nothing connected
   * to read it, or the speech failed on a scene), although the caller asked for
   * one: why.
   */
  voiceSkippedReason?: VoiceSkippedReason
  /**
   * A video's AI-drawn scene pictures, by scene position (`null`: not drawn
   * yet), saved as library files as soon as they exist so a claim that takes
   * over a lost worker's job does not pay for them again. Not the result:
   * `resultFileIds` holds the voice-overs by position, then the video.
   */
  sceneImageFileIds?: (string | null)[]
  /** An AI video: when the provider accepted the request (ISO time); the timeout counts from it, across claims. */
  videoSubmittedAt?: string
  /** An AI video: when the provider first reported it done (ISO time), the start of the download retries. */
  videoReadyAt?: string
  /** An AI video: when the provider first rejected the key in a row of polls (ISO time); cleared by a poll it answers. */
  videoUnauthorizedSince?: string
  /** A failed job: the provider's own `code: message` for an error our codes do not name, already stripped of anything key-like and capped (see `providerErrorDetail`). */
  errorDetail?: string
}

/**
 * An AI video the provider still reports as waiting or running this long after
 * it accepted it is asked to stop (best effort) and fails (`videoTimeout`); it
 * is never submitted again.
 */
export const AI_VIDEO_TIMEOUT_MS = 60 * 60_000
/** How long the worker waits between two asks of the provider (a delayed job, never a held worker). */
export const AI_VIDEO_POLL_INTERVAL_MS = 10_000
/** After this long from the submit the wait between two asks grows to {@link AI_VIDEO_SLOW_POLL_INTERVAL_MS}. */
export const AI_VIDEO_SLOW_POLL_AFTER_MS = 10 * 60_000
export const AI_VIDEO_SLOW_POLL_INTERVAL_MS = 60_000
/**
 * A provider that keeps rejecting the key ends the job (`integrationUnavailable`)
 * this long after the first rejection, so a revoked key does not hold the
 * workspace's one-at-a-time slot for the whole wait.
 */
export const AI_VIDEO_UNAUTHORIZED_MAX_MS = 10 * 60_000
/**
 * A finished video that cannot be saved for a temporary reason is tried again
 * for this long after the provider reported it done (its link lives 24 hours).
 */
export const AI_VIDEO_DOWNLOAD_RETRY_MS = 30 * 60_000

/**
 * How long one claim owns a job. Every progress write renews it, so only a
 * worker that stopped reporting (it died) lets it run out.
 */
export const AI_MEDIA_JOB_LEASE_MS = 2 * 60_000

/**
 * How long a `queued` row may wait for a worker before the sweeper enqueues it
 * again. A new row and every re-enqueue stamp `leaseExpiresAt` this far ahead,
 * so one index range scan on `leaseExpiresAt` finds every row that is overdue.
 */
export const AI_MEDIA_JOB_QUEUED_GRACE_MS = 2 * 60_000

/**
 * A `queued` row older than this is never claimed any more: the worker is
 * missing, not slow. Readers treat it as failed, the sweeper writes that.
 */
export const AI_MEDIA_JOB_QUEUED_MAX_AGE_MS = 15 * 60_000

/**
 * Whether no worker is going to finish the row: `running` with its lease run
 * out (the worker died), or `queued` for longer than the maximum wait. The one
 * rule the sweeper writes to the database and readers apply at read time, so
 * limits never jam when no sweeper runs.
 */
export function isAiMediaJobAbandoned(
  job: {
    status: AiMediaJobStatus
    leaseExpiresAt: Date | null
    queuedAt: Date
  },
  now: Date,
): boolean {
  if (job.status === "running") {
    return job.leaseExpiresAt !== null && job.leaseExpiresAt < now
  }
  return (
    job.status === "queued" &&
    now.getTime() - job.queuedAt.getTime() > AI_MEDIA_JOB_QUEUED_MAX_AGE_MS
  )
}

/** `errorCode` written when no worker finished the job. */
export const AI_MEDIA_JOB_WORKER_UNAVAILABLE = "workerUnavailable"
/** `errorCode` written when a handler threw instead of settling the job. */
export const AI_MEDIA_JOB_INTERNAL_ERROR = "internalError"
/** `errorCode` of paid work that may have reached the provider but left no trace. */
export const AI_MEDIA_JOB_RESULT_UNKNOWN = "resultUnknown"

/**
 * What a lost worker means for each kind of job. Data, not branches: adding a
 * kind is one entry (the type forces it).
 * - `paid`: the work calls a paid provider, so it is never submitted twice. A
 *   lost run with a `providerTaskId` only polls for the result; without one the
 *   provider may or may not have the request, so the job fails.
 * - `maxClaims`: how often the job may be claimed (the first run included).
 *   Polling a task already submitted is cheap, so paid work may be polled a few
 *   times; unpaid work is simply run again, once.
 */
export const aiMediaJobKindPolicy = {
  image: { paid: true, maxClaims: 3 },
  video: { paid: false, maxClaims: 2 },
  carousel: { paid: false, maxClaims: 2 },
  aiVideo: { paid: true, maxClaims: 5 },
} as const satisfies Record<
  AiMediaJobKind,
  { paid: boolean; maxClaims: number }
>

/**
 * A slideshow video: the longest sentence on a scene. The fewest scenes is
 * `VIDEO_MIN_SCENES` and the most is `POST_STUDIO_MAX_SCENES` (`postAiLimits()`,
 * shown to clients as `getStatus` `limits.maxScenes`); there is no other copy.
 */
export const AI_MEDIA_VIDEO_SCENE_MAX_CHARS = 120

// The structures a carousel's slides can follow live in the catalog.
export {
  type CarouselKind,
  carouselKinds,
} from "@chatbotx.io/utils/post-studio-catalog"

/** The text of one carousel slide. */
export type CarouselSlide = { body: string | null; headline: string }

/** What `suggestCarousel` returns. */
export type CarouselSuggestion = {
  kind: CarouselKind
  /** Names of the facts the slides still need (`[GIÁ]` is `GIÁ`). */
  missingFacts: string[]
  /** One sentence: why this structure fits the post. */
  reason: string
  slides: CarouselSlide[]
}

/** A carousel: how many slides the AI suggests at least and `createMedia` takes at most (the fewest is `CAROUSEL_MIN_SLIDES`), and the longest texts on one. */
export const AI_MEDIA_CAROUSEL_SUGGESTED_MIN_SLIDES = 4
export const AI_MEDIA_CAROUSEL_MAX_SLIDES = 8
export const AI_MEDIA_CAROUSEL_HEADLINE_MAX_CHARS = 60
export const AI_MEDIA_CAROUSEL_BODY_MAX_CHARS = 140

/** Jobs of one kind a workspace may have queued or running at once. */
export const AI_MEDIA_JOB_MAX_ACTIVE = {
  aiVideo: 1,
  carousel: 1,
  image: 3,
  video: 1,
} as const

/**
 * How long an identical `createMedia` call without a caller-chosen
 * `idempotencyKey` returns the job already made (the same window as
 * `POST_AI_REPLAY_TTL_SECONDS` of AI text calls). After it, the same call makes
 * a new job. A key the caller chose has no window: it always names its job.
 */
export const AI_MEDIA_JOB_REPLAY_WINDOW_MS = 10 * 60_000
