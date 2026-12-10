import type { AiMediaJobKind } from "@chatbotx.io/database/partials"
import { type Job, type JobsOptions, Queue } from "bullmq"
import {
  fakeQueue,
  getQueueConnection,
  isNoRedisEnv,
} from "../../lib/connection"
import { queueNames } from "../../lib/types"

/**
 * The AI work behind Posts (page profile, images, videos, plan drafts). Its own
 * queue and worker: every job calls a model, and some run for minutes, so they
 * must never share slots with publishing.
 *
 * The worker's handler table is a `Record<PostStudioJobAction, ...>`, so a
 * declared action without a handler does not compile.
 *
 * Rollout: a build that predates this queue never enqueues here, and a worker
 * that predates it never consumes it; rows in `AiMediaJob` are the source of
 * truth either way (see `reconcile-stale-jobs`).
 */
export const PostStudioJobAction = {
  buildPageProfile: "buildPageProfile",
  generateAiVideo: "generateAiVideo",
  generateImage: "generateImage",
  pollAiVideo: "pollAiVideo",
  prepareAiSeriesRun: "prepareAiSeriesRun",
  renderCarousel: "renderCarousel",
  renderVideo: "renderVideo",
  writePlanDrafts: "writePlanDrafts",
} as const

export type PostStudioJobAction = keyof typeof PostStudioJobAction

/** Where a plan's drafts were asked for: the app (`ui`) or the public API (`api`). The drafts are made via the same. */
export type PlanDraftsOrigin = "api" | "ui"

/**
 * The claim a `prepareAiSeriesRun` job works under (what `claimDuePreparations`
 * returned, the slot as an ISO string): the job's `jobId` is the series id.
 * The database decides whether the claim still holds (the fence), never BullMQ.
 */
export type AiSeriesRunClaim = {
  attempt: number
  fence: number
  leaseToken: string
  slot: string
}

export type PostStudioJobData = {
  type: PostStudioJobAction
  /** The row the action works on (an `AiMediaJob` id for media actions, a `SocialPostPlan` id for `writePlanDrafts`). */
  data: {
    /** `prepareAiSeriesRun` only: the claim the job prepares a run under. */
    claim?: AiSeriesRunClaim
    /** `writePlanDrafts` only: where `startPlanDrafts` was called from, carried through every step. */
    createdVia?: PlanDraftsOrigin
    jobId: string
    /** `pollAiVideo` only: the claim whose poll this is and which poll (each is its own job). */
    poll?: { attempt: number; step: number }
    /** `writePlanDrafts` and `prepareAiSeriesRun`: consecutive times a step waited for the rate limit. */
    waits?: number
    workspaceId: string
  }
}

/**
 * The action that runs each kind of media job, for callers that start one
 * (the service) and for the sweeper that enqueues it again. A kind without an
 * entry has no handler in this build.
 */
export const postStudioActionByMediaKind: Partial<
  Record<AiMediaJobKind, PostStudioJobAction>
> = {
  aiVideo: PostStudioJobAction.generateAiVideo,
  carousel: PostStudioJobAction.renderCarousel,
  image: PostStudioJobAction.generateImage,
  video: PostStudioJobAction.renderVideo,
}

/** One job per poll of one claim of an AI video: `step` goes up with every poll. No `:` (BullMQ refuses it). */
export const pollAiVideoJobId = (props: {
  attempt: number
  jobId: string
  step: number
}): string =>
  `post-studio-pollAiVideo-${props.jobId}-${props.attempt}-${props.step}`

/**
 * Asks the provider about an AI video again after `delayMs`, without holding a
 * worker meanwhile. The poll belongs to claim `attempt`: a newer claim makes
 * it a no-op (the database fence decides, not BullMQ).
 */
export async function enqueuePollAiVideo(props: {
  attempt: number
  delayMs: number
  jobId: string
  step: number
  workspaceId: string
}): Promise<void> {
  const action = PostStudioJobAction.pollAiVideo
  await postStudioQueue.add(
    action,
    {
      type: action,
      data: {
        jobId: props.jobId,
        poll: { attempt: props.attempt, step: props.step },
        workspaceId: props.workspaceId,
      },
    },
    { delay: props.delayMs, jobId: pollAiVideoJobId(props) },
  )
}

/** A page profile older than this is built again (silently). */
export const PAGE_PROFILE_REFRESH_MS = 7 * 24 * 60 * 60 * 1000

/** A failed profile build blocks a new one (by job id) for this long: a read retries a failure at most this often. */
export const PAGE_PROFILE_FAILED_RETRY_MS = 15 * 60_000

/** Tries a profile build gets: one more for a temporary error (rate limit, timeout). */
const PAGE_PROFILE_ATTEMPTS = 2
const PAGE_PROFILE_BACKOFF_MS = 60_000

/**
 * Differs from the queue's defaults (paid media work: one attempt, nothing
 * kept). The page profile costs little, so a temporary error is tried once
 * more. A failed job stays for `PAGE_PROFILE_FAILED_RETRY_MS`: its id is the
 * dedupe key, so reads (which retry a failed profile) cost at most one build
 * per destination per interval, whatever failed. A reconnect or a manual
 * rebuild replaces it (`force`).
 */
export const PAGE_PROFILE_JOB_OPTIONS: JobsOptions = {
  attempts: PAGE_PROFILE_ATTEMPTS,
  backoff: { delay: PAGE_PROFILE_BACKOFF_MS, type: "fixed" },
  removeOnFail: { age: PAGE_PROFILE_FAILED_RETRY_MS / 1000 },
}

/**
 * One build per destination at a time (not an `AiMediaJob` row: no claim
 * generation). The plan's `page-profile:<id>` is refused by BullMQ ("Custom Id
 * cannot contain :", unless the id has exactly three colon parts).
 */
export const pageProfileJobId = (publishDestinationId: string): string =>
  `page-profile-${publishDestinationId}`

/**
 * One job per row, action and claim generation (`attempt`: 0 when the row is
 * created, the claims so far when the sweeper enqueues it again). A repeated
 * enqueue of the same generation is dropped while that job waits or runs. A
 * new generation must not be: after a worker dies its job stays `active` until
 * the lock runs out, and an id without the generation would drop every
 * re-enqueue meanwhile. Which attempt runs is decided by the database
 * (`AiMediaJob.attempt`), never by BullMQ.
 */
export const postStudioJobId = (props: {
  action: PostStudioJobAction
  jobId: string
  attempt: number
}): string => `post-studio-${props.action}-${props.jobId}-${props.attempt}`

export const postStudioQueue = isNoRedisEnv()
  ? fakeQueue
  : new Queue<PostStudioJobData>(queueNames.enum.postStudio, {
      connection: getQueueConnection(queueNames.enum.postStudio),
      defaultJobOptions: {
        // Paid work must never run again on its own (a timeout would be
        // charged twice): no BullMQ retry, recovery belongs to the sweeper.
        attempts: 1,
        removeOnComplete: true,
        removeOnFail: true,
      },
    })

export async function enqueuePostStudioJob(props: {
  action: PostStudioJobAction
  /** The row's claims so far (0 for a new row); part of the BullMQ job id. */
  attempt: number
  jobId: string
  workspaceId: string
}): Promise<void> {
  await postStudioQueue.add(
    props.action,
    {
      type: props.action,
      data: { jobId: props.jobId, workspaceId: props.workspaceId },
    },
    { jobId: postStudioJobId(props) },
  )
}

/**
 * Whether a failed build kept as the dedupe marker must go before a new one
 * is added: always for `force`, else once it is older than
 * `PAGE_PROFILE_FAILED_RETRY_MS`. BullMQ applies `removeOnFail.age` only when
 * a later job of the queue fails, so on a quiet queue an old failure would
 * otherwise block every rebuild long after the interval.
 */
const isStaleFailedMarker = async (
  job: Job,
  force: boolean | undefined,
): Promise<boolean> =>
  (await job.isFailed()) &&
  (force === true ||
    Date.now() - (job.finishedOn ?? 0) >= PAGE_PROFILE_FAILED_RETRY_MS)

/**
 * Builds the page profile in the background. A build that is waiting, running
 * or failed within `PAGE_PROFILE_FAILED_RETRY_MS` keeps its id, so this adds
 * nothing then. An older failed build, or any failed build when `force` (the
 * seller asked for a rebuild), is dropped first; a waiting or running one
 * stays.
 */
export async function enqueueBuildPageProfile(props: {
  /** Wait this long first (a caller inside a transaction lets it commit). */
  delayMs?: number
  force?: boolean
  publishDestinationId: string
  workspaceId: string
}): Promise<void> {
  const action = PostStudioJobAction.buildPageProfile
  const jobId = pageProfileJobId(props.publishDestinationId)
  const previous = await postStudioQueue.getJob(jobId)
  if (previous && (await isStaleFailedMarker(previous, props.force))) {
    // `Queue.remove` answers 0 (never throws) when a concurrent rebuild or
    // BullMQ's own clean-up already removed it.
    await postStudioQueue.remove(jobId)
  }
  await postStudioQueue.add(
    action,
    {
      type: action,
      data: {
        jobId: props.publishDestinationId,
        workspaceId: props.workspaceId,
      },
    },
    {
      ...PAGE_PROFILE_JOB_OPTIONS,
      ...(props.delayMs ? { delay: props.delayMs } : {}),
      jobId,
    },
  )
}

/**
 * What a `writePlanDrafts` step follows. One job writes ONE line and then
 * queues the next step, so a plan never holds the queue's only worker slot for
 * longer than one line. The id of a step is made of what it follows, so it is
 * unique and the same step queued twice is dropped:
 * - `start`: the first step of one start of the plan (`generation` tells a
 *   restart from the start before it, whose job may still exist);
 * - `item`: the step after the claim `attempt` of line `itemId` (written,
 *   failed, or released to wait: each claim has exactly one next step).
 */
export type PlanDraftsStep =
  | { generation: number; kind: "start" }
  | { attempt: number; itemId: string; kind: "item" }

export const writePlanDraftsJobId = (
  planId: string,
  after: PlanDraftsStep,
): string =>
  after.kind === "start"
    ? `post-studio-writePlanDrafts-${planId}-start-${after.generation}`
    : `post-studio-writePlanDrafts-${planId}-${after.itemId}-${after.attempt}`

export async function enqueuePlanDraftsStep(props: {
  after: PlanDraftsStep
  createdVia: PlanDraftsOrigin
  /** Wait this long first (the rate limit's window). */
  delayMs?: number
  planId: string
  waits?: number
  workspaceId: string
}): Promise<void> {
  const action = PostStudioJobAction.writePlanDrafts
  await postStudioQueue.add(
    action,
    {
      type: action,
      data: {
        createdVia: props.createdVia,
        jobId: props.planId,
        ...(props.waits ? { waits: props.waits } : {}),
        workspaceId: props.workspaceId,
      },
    },
    {
      ...(props.delayMs ? { delay: props.delayMs } : {}),
      jobId: writePlanDraftsJobId(props.planId, props.after),
    },
  )
}

/**
 * One job per claim of a run: `fence` goes up with every claim and edit, so a
 * run claimed again (its lease ran out) is a new job and a scan that enqueues
 * the same claim twice is dropped. `waits` tells the delayed re-enqueue of the
 * same claim (the rate limit) from the first job. No `:` (BullMQ refuses it).
 */
export const prepareAiSeriesRunJobId = (props: {
  fence: number
  recurrenceId: string
  waits?: number
}): string =>
  `post-studio-prepareAiSeriesRun-${props.recurrenceId}-${props.fence}${props.waits ? `-w${props.waits}` : ""}`

export async function enqueuePrepareAiSeriesRun(props: {
  claim: AiSeriesRunClaim
  /** Wait this long first (the rate limit's window). */
  delayMs?: number
  recurrenceId: string
  waits?: number
  workspaceId: string
}): Promise<void> {
  const action = PostStudioJobAction.prepareAiSeriesRun
  await postStudioQueue.add(
    action,
    {
      type: action,
      data: {
        claim: props.claim,
        jobId: props.recurrenceId,
        ...(props.waits ? { waits: props.waits } : {}),
        workspaceId: props.workspaceId,
      },
    },
    {
      ...(props.delayMs ? { delay: props.delayMs } : {}),
      jobId: prepareAiSeriesRunJobId({
        fence: props.claim.fence,
        recurrenceId: props.recurrenceId,
        waits: props.waits,
      }),
    },
  )
}

/** Jobs waiting for a worker slot (not the delayed or running ones): what a producer checks before it adds more. */
export const countWaitingPostStudioJobs = async (): Promise<number> =>
  await postStudioQueue.getWaitingCount()
