import { type DatabaseClient, db } from "@chatbotx.io/database/client"
import {
  type SocialTargetForPublish,
  type SocialTargetOutcome,
  socialPostPartRepository,
  socialPostPublishRepository,
  socialPostRepository,
} from "@chatbotx.io/database/repositories"
import {
  normalisePublishTarget,
  type PostIssue,
  validateParts,
} from "@chatbotx.io/utils/post-publishing"
import {
  type SocialPublisherMap,
  type SocialPublishMedia,
  type SocialPublishRequest,
  type SocialPublishResult,
  startPostLookup,
} from "@chatbotx.io/utils/social-publisher"
import {
  type CheckJobFence,
  NEVER_MATCHING_LEASE_MS,
  PostPublishJobAction,
  postCheckTargetDueJobId,
  postCheckTargetJobId,
  postPublishJobId,
  postPublishQueue,
} from "@chatbotx.io/worker-config"
import { BaseService } from "../base.service"
import {
  conflictException,
  notFoundException,
  validationException,
} from "../errors"
import { logger } from "../logger"
import { resolveTenantSettings } from "../platform/settings"
import {
  loadPublishCredentials,
  type PublishCredentials,
} from "../publish-destination/credentials"
import { getPublicFileUrl } from "../utils"
import {
  API_TOKEN_CALLER,
  gateCaller,
  type PostCaller,
} from "./approval-transitions"
import { resolveCoverImage } from "./cover"
import { SOCIAL_POST_CONTENT_INVALID_CODE } from "./error-codes"
import { destinationIssue } from "./evaluate"
import { linkPublishedChannelPost } from "./link-channel-post"
import { specsOfRows } from "./media"
import {
  MEDIA_WAIT_LIMIT_MS,
  MEDIA_WAIT_RETRY_MS,
  mediaProcessingException,
  SOCIAL_POST_MEDIA_NOT_READY_CODE,
  unreadyMedia,
} from "./media-readiness"
import { announceSettledTarget, emitSocialPostChanged } from "./notify"
import { loadPostGraph } from "./post-graph"
import { recomputePostInTx } from "./post-state"
import {
  failure,
  logSafe,
  MIN_POLL_MS,
  recordPublishAuthFailureSafely,
  SOCIAL_POST_LEASE_MS,
} from "./publish-common"
import {
  recordLimitErrorSafely,
  resetLimitErrorsSafely,
  resetLimitStreakSafely,
} from "./publish-limit-errors"
import {
  classifyFailure,
  hasNoIdentity,
  toTargetError,
} from "./publish-outcome"
import {
  checkPace,
  type PaceDeferReason,
  spacingDeferral,
} from "./publish-pace"
import {
  SOCIAL_POST_HEAD_UNCONFIRMED_CODE,
  socialPostPartPublishService,
} from "./publish-parts.service"
import {
  chargePublishedTarget,
  hasRoomToPublish,
  SOCIAL_POST_QUOTA_ERROR,
  sweepPendingQuotaCharges,
} from "./publish-quota"
import {
  claimDueTarget,
  claimExpiredTargets,
  recoverClaimedTarget,
} from "./publish-recovery"
import { lateCutoffAt } from "./schedule-policy"
import { socialPostService } from "./service"
import type { SocialPostDto, SocialPostIssue } from "./types"

/** A due target is pushed this far ahead when the scan hands it to the queue. */
export const SOCIAL_POST_DUE_PUSH_BACK_MS = 5 * 60 * 1000
export const SOCIAL_POST_DUE_BATCH = 100

/** A post whose publish crashed is looked for on the network after this long. */
const LOST_POST_CHECK_DELAY_MS = 2 * 60 * 1000

export const SOCIAL_POST_NOT_PUBLISHABLE_CODE = "socialPostNotPublishable"
export const SOCIAL_POST_TARGET_NOT_RETRYABLE_CODE =
  "socialPostTargetNotRetryable"
export const SOCIAL_POST_TARGET_NOT_REVIEWABLE_CODE =
  "socialPostTargetNotReviewable"

export { SOCIAL_POST_CONTENT_INVALID_CODE } from "./error-codes"

import { claimInBatches, SOCIAL_POST_RECOVER_BATCH } from "./publish-common"

export {
  SOCIAL_POST_LEASE_MS,
  SOCIAL_POST_PROCESSING_TIMEOUT_MS,
  SOCIAL_POST_RECOVER_BATCH,
} from "./publish-common"

export type SocialTargetResolution = "published" | "retry"

/** What one job run did with its target. */
export type RunTargetResult =
  | "claimLost"
  /** The pace gate pushed the attempt back (spacing, cap, pause, provider slots): no attempt was spent. */
  | "deferred"
  | "settled"
  | "skipped"

export const socialPostIssuesException = (
  issues: readonly SocialPostIssue[],
) => {
  const error = validationException(
    "targets",
    issues
      .map(
        (issue) =>
          `Destination ${issue.targetIndex + 1} (${issue.field}): ${issue.message}`,
      )
      .join(" "),
    { issues: JSON.stringify(issues) },
  )
  error.code = SOCIAL_POST_CONTENT_INVALID_CODE
  return error
}

type AttemptState = {
  markerWritten: boolean
  /** Set once the pace gate let the attempt through; the job gives the provider slot back at its end. */
  releaseSlot: (() => Promise<void>) | null
}

class SocialPostPublishService extends BaseService {
  /**
   * Every issue of every target of a stored post, as `validate` would report
   * them. Publishing refuses a post with any.
   */
  async storedIssues(
    input: { id: string; workspaceId: string },
    tx: DatabaseClient = db,
  ): Promise<SocialPostIssue[]> {
    return (await this.inspect(input, tx)).issues
  }

  /** The issues of a stored post and the library files of it that are still being optimized. */
  private async inspect(
    input: { id: string; workspaceId: string },
    tx: DatabaseClient,
  ): Promise<{ issues: SocialPostIssue[]; processingFileIds: string[] }> {
    const { id, workspaceId } = input
    const post = await socialPostRepository.findForWorkspace(
      {
        id,
        workspaceId,
      },
      tx,
    )
    if (!post) {
      throw notFoundException("Post not found")
    }
    const { parts, postMedia, targetMedia, targets } = await loadPostGraph(tx, {
      postIds: [id],
      workspaceId,
    })
    const destinations = await socialPostRepository.findDestinations(
      {
        ids: targets.map((target) => target.destinationId),
        workspaceId,
      },
      tx,
    )
    const byDestination = new Map(destinations.map((row) => [row.id, row]))
    const issues: SocialPostIssue[] = []
    const processingFileIds = new Set<string>()
    for (const [targetIndex, target] of targets.entries()) {
      const media = target.overridesMedia
        ? targetMedia.filter((row) => row.socialPostTargetId === target.id)
        : postMedia
      const unready = unreadyMedia(media)
      for (const fileId of unready.processing) {
        processingFileIds.add(fileId)
      }
      const normalised = normalisePublishTarget({
        contentType: target.contentType,
        linkUrl: post.linkUrl,
        media: specsOfRows(media),
        options: target.options,
        provider: target.provider,
        text: target.textOverride ?? post.text,
        viaFacebook: byDestination.get(target.destinationId)?.viaFacebook,
      })
      const cover = await resolveCoverImage({
        contentType: target.contentType,
        options: normalised.options,
        provider: target.provider,
        workspaceId,
      })
      const blocker = destinationIssue(byDestination.get(target.destinationId))
      const partIssues = validateParts(
        target.provider,
        parts
          .filter((part) => part.socialPostTargetId === target.id)
          .map((part) => ({ kind: part.kind, text: part.text })),
        { contentType: target.contentType },
      )
      const failedMedia: PostIssue[] =
        unready.failed.length > 0
          ? [
              {
                code: "mediaProcessingFailed",
                field: "media",
                message: "A file could not be optimized for the networks",
              },
            ]
          : []
      for (const issue of [
        ...(blocker ? [blocker] : []),
        ...failedMedia,
        ...normalised.issues,
        ...(cover.issue ? [cover.issue] : []),
        ...partIssues,
      ]) {
        issues.push({
          ...issue,
          destinationId: target.destinationId,
          targetIndex,
        })
      }
    }
    return { issues, processingFileIds: [...processingFileIds] }
  }

  /**
   * Publishes a draft or scheduled post now: its pending targets become due and
   * one job per target is enqueued after the commit. A post with any content
   * issue is refused whole, with every issue in one response.
   */
  async publishNow(input: {
    caller?: PostCaller
    id: string
    workspaceId: string
  }): Promise<SocialPostDto> {
    const { id, workspaceId } = input
    const now = new Date()
    const targetIds = await db.transaction(async (tx) => {
      const post = await socialPostPublishRepository.lockPost(
        { id, workspaceId },
        tx,
      )
      if (!post) {
        throw notFoundException("Post not found")
      }
      if (post.status !== "draft" && post.status !== "scheduled") {
        throw conflictException(
          "Only a draft or scheduled post can be published",
          SOCIAL_POST_NOT_PUBLISHABLE_CODE,
        )
      }
      // A token is refused on a post that waits for a person or that a person
      // approved (403); a member must approve a waiting post first (409).
      gateCaller(
        post.approvalState,
        input.caller ?? API_TOKEN_CALLER,
        "publish",
      )
      // Validated under the post lock: an edit that commits before the lock is
      // seen here, and none can commit between this check and the due-marking.
      const { issues, processingFileIds } = await this.inspect(input, tx)
      if (issues.length > 0) {
        throw socialPostIssuesException(issues)
      }
      // A file still being optimized: publishing now would send the original.
      // Scheduling is allowed; the target waits for the file when it is due.
      if (processingFileIds.length > 0) {
        throw mediaProcessingException(processingFileIds)
      }
      const ids = await socialPostPublishRepository.requestPublishNow(
        { now, socialPostId: id, workspaceId },
        tx,
      )
      if (ids.length === 0) {
        throw conflictException(
          "The post has nothing left to publish",
          SOCIAL_POST_NOT_PUBLISHABLE_CODE,
        )
      }
      // Not recomputed: every target is still pending, which keeps a draft or
      // scheduled post as it was and leaves it publishable a second time.
      await socialPostPublishRepository.setPostStatus(
        { completedAt: null, id, status: "publishing", workspaceId },
        tx,
      )
      return ids
    })
    await this.enqueue(targetIds, workspaceId)
    const post = await socialPostService.get({ id, workspaceId })
    await emitSocialPostChanged({
      socialPostId: id,
      status: post.status,
      workspaceId,
    })
    return post
  }

  /** A failed or unconfirmed target tries again from the start, with a fresh attempt count. */
  async retryTarget(input: {
    id: string
    /** Names the part to resume; it must be the first one not published. */
    partId?: string
    targetId: string
    workspaceId: string
  }): Promise<SocialPostDto> {
    const { id, targetId, workspaceId } = input
    const current = await this.assertTargetOfPost(input)
    // A target whose head is out resumes at its first unsettled part: the head
    // is never published again.
    if (current.externalPostId && current.status !== "published") {
      return await socialPostPartPublishService.retryPart(input)
    }
    const done = await db.transaction(async (tx) => {
      await socialPostPublishRepository.lockPost({ id, workspaceId }, tx)
      const postId = await socialPostPublishRepository.resetForRetry(
        { id: targetId, now: new Date(), workspaceId },
        tx,
      )
      if (!postId) {
        return false
      }
      await this.recomputePost(tx, id, workspaceId)
      return true
    })
    if (!done) {
      throw conflictException(
        "Only a failed target, one waiting for review, or one sent back to draft can be retried",
        SOCIAL_POST_TARGET_NOT_RETRYABLE_CODE,
      )
    }
    await this.enqueue([targetId], workspaceId)
    return await this.getAndAnnounce({ id, targetId, workspaceId })
  }

  /**
   * Settles a target waiting for review. `published`: a person saw the post on
   * the network. `retry`: they accept the risk of a second post and publish again.
   */
  async resolveTarget(input: {
    id: string
    outcome: SocialTargetResolution
    partId?: string
    targetId: string
    workspaceId: string
  }): Promise<SocialPostDto> {
    const { id, targetId, workspaceId } = input
    if (input.outcome === "retry") {
      const target = await this.assertTargetOfPost(input)
      if (target.status !== "needsReview") {
        throw conflictException(
          "Only a target waiting for review can be resolved",
          SOCIAL_POST_TARGET_NOT_REVIEWABLE_CODE,
        )
      }
      return await this.retryTarget(input)
    }
    const current = await this.assertTargetOfPost(input)
    if (current.externalPostId && current.status === "needsReview") {
      return await socialPostPartPublishService.resolvePartAsPublished(input)
    }
    if (
      current.status === "needsReview" &&
      (await this.hasParts(targetId, workspaceId))
    ) {
      throw conflictException(
        "The first post is not confirmed, so its follow-up parts cannot be published after it. Retry the destination instead.",
        SOCIAL_POST_HEAD_UNCONFIRMED_CODE,
      )
    }
    const done = await db.transaction(async (tx) => {
      await socialPostPublishRepository.lockPost({ id, workspaceId }, tx)
      const postId = await socialPostPublishRepository.resolveAsPublished(
        { id: targetId, now: new Date(), workspaceId },
        tx,
      )
      if (!postId) {
        return false
      }
      await this.recomputePost(tx, id, workspaceId)
      return true
    })
    if (!done) {
      throw conflictException(
        "Only a target waiting for review can be resolved",
        SOCIAL_POST_TARGET_NOT_REVIEWABLE_CODE,
      )
    }
    await chargePublishedTarget({ id: targetId, workspaceId })
    return await this.getAndAnnounce({ id, targetId, workspaceId })
  }

  private async hasParts(
    targetId: string,
    workspaceId: string,
  ): Promise<boolean> {
    const parts = await socialPostPartRepository.listForTargets({
      targetIds: [targetId],
      workspaceId,
    })
    return parts.length > 0
  }

  /** The post as stored after a change to one of its targets, announced to the Posts pages. */
  private async getAndAnnounce(input: {
    id: string
    targetId: string
    workspaceId: string
  }): Promise<SocialPostDto> {
    const { id, targetId, workspaceId } = input
    const post = await socialPostService.get({ id, workspaceId })
    await emitSocialPostChanged({
      socialPostId: id,
      status:
        post.targets.find((target) => target.id === targetId)?.status ??
        post.status,
      targetId,
      workspaceId,
    })
    return post
  }

  /** One scan tick: hands the due targets to the queue. Returns how many. */
  async scanDue(now: Date = new Date()): Promise<number> {
    const queued = await claimInBatches({
      batchSize: SOCIAL_POST_DUE_BATCH,
      claim: () =>
        socialPostPublishRepository.claimDue({
          lateCutoff: lateCutoffAt(now),
          limit: SOCIAL_POST_DUE_BATCH,
          now,
          pushBackUntil: new Date(now.getTime() + SOCIAL_POST_DUE_PUSH_BACK_MS),
        }),
      handle: async (due) => {
        for (const target of due) {
          await this.enqueue([target.id], target.workspaceId)
        }
      },
    })
    return queued + (await socialPostPartPublishService.scanDue(now))
  }

  /**
   * One attempt for one target: claim it, check it, write the attempt marker,
   * call the network, store the result. No network call runs inside a
   * transaction, and every write presents the claim's lease.
   */
  async runTarget(
    input: { id: string; workspaceId: string },
    publishers: SocialPublisherMap,
  ): Promise<RunTargetResult> {
    const now = new Date()
    const claim = await socialPostPublishRepository.claim({
      id: input.id,
      lateCutoff: lateCutoffAt(now),
      leaseUntil: new Date(now.getTime() + SOCIAL_POST_LEASE_MS),
      now,
      workspaceId: input.workspaceId,
    })
    if (!claim) {
      return "skipped"
    }
    const target = await socialPostPublishRepository.findForPublish(input)
    if (!target) {
      return "skipped"
    }
    const state: AttemptState = { markerWritten: false, releaseSlot: null }
    try {
      return await this.attempt(target, claim.leaseUntil, publishers, state)
    } catch (err) {
      logger.error(
        { err: logSafe(err), targetId: target.id },
        "social-post publish: attempt crashed",
      )
      if (
        state.markerWritten &&
        hasNoIdentity(target.continuation) &&
        publishers[target.provider]?.looksUpLostPosts
      ) {
        // The post may be live: the next check looks for it on the network.
        await this.settle(target, claim.leaseUntil, {
          continuation: startPostLookup(now),
          kind: "processing",
          nextCheckAt: new Date(Date.now() + LOST_POST_CHECK_DELAY_MS),
        })
        return "settled"
      }
      // Before the marker nothing could have been created: retry. After it,
      // classifyFailure retries only when no provider-side identity was stored
      // (the network's first call only makes a container); with one, a person
      // decides.
      const classified = classifyFailure(
        failure(
          "unknown",
          "internalError",
          "The publish attempt stopped unexpectedly.",
          !state.markerWritten,
        ),
        {
          attemptCount: target.attemptCount,
          now: new Date(),
          rateLimitAttempts: target.rateLimitAttempts,
          retryUnknownOutcome: hasNoIdentity(target.continuation),
        },
      )
      await this.settle(target, claim.leaseUntil, classified.outcome)
      return "settled"
    } finally {
      await state.releaseSlot?.()
    }
  }

  /**
   * Takes over targets whose lease ran out, then the parts', and hands each
   * claim to its own job (`runTargetCheck` / `runPartCheck`): the network reads
   * run with the worker's concurrency instead of one after the other here. A
   * job that cannot be queued is not lost: its lease expires and the next tick
   * claims it again.
   */
  async recoverExpired(now: Date = new Date()): Promise<number> {
    const recovered = await claimInBatches({
      batchSize: SOCIAL_POST_RECOVER_BATCH,
      claim: () => claimExpiredTargets(now),
      handle: async (expired) => {
        for (const target of expired) {
          await this.enqueueCheck(target)
        }
      },
    })
    const recoveredParts =
      await socialPostPartPublishService.recoverExpired(now)
    // Targets published whose charge crashed or failed: charged here, bounded.
    await sweepPendingQuotaCharges(SOCIAL_POST_RECOVER_BATCH)
    return recovered + recoveredParts
  }

  /** One recovery job: reads the network for one claimed target while its lease is held. */
  async runTargetCheck(
    input: {
      /** The delayed job's stored check time: claimed first, no claim means no network call. */
      expectedDueAt?: Date
      id: string
      leaseUntil: Date
      workspaceId: string
    },
    publishers: SocialPublisherMap,
  ): Promise<boolean> {
    const { expectedDueAt, ...claim } = input
    if (expectedDueAt) {
      const claimed = await claimDueTarget({
        expectedDueAt,
        id: claim.id,
        now: new Date(),
        workspaceId: claim.workspaceId,
      })
      if (!claimed) {
        return false
      }
      return await this.runTargetCheck(
        { ...claim, leaseUntil: claimed.leaseUntil },
        publishers,
      )
    }
    return await recoverClaimedTarget(
      {
        applyResult: (target, fence, result, credentials) =>
          this.applyResult(target, fence, result, credentials),
        settle: (target, fence, outcome) => this.settle(target, fence, outcome),
      },
      claim,
      publishers,
    )
  }

  /**
   * Queues the read of a target. The cron passes the lease it just took; a
   * `pending` answer passes `expectedDueAt` (its stored check time, also its
   * lease) and the job waits until then, claiming the target itself.
   */
  private async enqueueCheck(
    target: { id: string; leaseUntil: Date; workspaceId: string },
    expectedDueAt?: Date,
  ): Promise<void> {
    const expectedDueAtMs = expectedDueAt?.getTime()
    // A delayed job's stored fence is `expectedDueAtMs`, which a worker from
    // before delayed checks would read as its claimed lease and act on while
    // the cron may be doing the same. The legacy field therefore carries a
    // value no stored lease can equal, so such a worker finds no claim and
    // does nothing; current workers fence on `expectedDueAtMs` instead.
    const fence: CheckJobFence =
      expectedDueAtMs === undefined
        ? { leaseUntilMs: target.leaseUntil.getTime() }
        : { expectedDueAtMs, leaseUntilMs: NEVER_MATCHING_LEASE_MS }
    try {
      await postPublishQueue.add(
        PostPublishJobAction.checkTarget,
        {
          data: {
            ...fence,
            socialPostTargetId: target.id,
            workspaceId: target.workspaceId,
          },
          type: PostPublishJobAction.checkTarget,
        },
        expectedDueAtMs === undefined
          ? {
              jobId: postCheckTargetJobId(
                target.id,
                target.leaseUntil.getTime(),
              ),
            }
          : {
              delay: Math.max(0, expectedDueAtMs - Date.now()),
              jobId: postCheckTargetDueJobId(target.id, expectedDueAtMs),
            },
      )
    } catch (err) {
      // The lease expires and the next tick claims the target again.
      logger.warn(
        { err: logSafe(err), targetId: target.id },
        "social-post publish: failed to enqueue the recovery job",
      )
    }
  }

  private async attempt(
    target: SocialTargetForPublish,
    fence: Date,
    publishers: SocialPublisherMap,
    state: AttemptState,
  ): Promise<RunTargetResult> {
    const loaded = await loadPublishCredentials({
      publishDestinationId: target.destinationId,
      workspaceId: target.workspaceId,
    })
    if (!loaded.ok) {
      await this.settle(target, fence, {
        error: toTargetError(loaded.blocker),
        kind: "failed",
      })
      return "settled"
    }
    const { credentials } = loaded
    const publisher = publishers[credentials.publisherKey]
    if (!publisher) {
      await this.settle(target, fence, {
        error: toTargetError(
          failure(
            "unknown",
            "publisherUnavailable",
            "No publisher is registered for this network.",
            true,
          ),
        ),
        kind: "failed",
      })
      return "settled"
    }
    const built = await this.buildRequest(target, credentials)
    if ("waitingForMedia" in built) {
      return await this.waitForMedia(target, fence)
    }
    if ("failed" in built) {
      await this.settle(target, fence, {
        error: built.failed,
        kind: "failed",
      })
      return "settled"
    }
    // The authoritative message-quota gate, after the claim and before the pace
    // gate (a refused target must not hold the destination's spacing slot) and
    // the marker: nothing was sent, so the destination goes back to draft
    // (no time, counters reset) saying why, to publish again after a top-up.
    if (!(await hasRoomToPublish(target.workspaceId))) {
      const settled = await this.settle(target, fence, {
        error: SOCIAL_POST_QUOTA_ERROR,
        kind: "returnedToDraft",
      })
      return settled ? "settled" : "claimLost"
    }
    // The pace gate, before anything is sent and before the marker: a deferral
    // gives the claim back, so it spends no attempt.
    const now = new Date()
    const paceInput = {
      accessToken: credentials.accessToken,
      destinationExternalId: credentials.destinationExternalId,
      now,
      publisher,
      target,
    }
    const pace = await checkPace(paceInput)
    if (pace.kind === "defer") {
      await this.deferTarget(target, fence, pace.until, pace.reason)
      return "deferred"
    }
    state.releaseSlot = pace.releaseSlot
    // The marker first: from here on a crash is never a safe retry.
    const marked = await socialPostPublishRepository.markAttemptStarted({
      id: target.id,
      leaseUntil: fence,
      now: new Date(),
      // The pace gate reserved the destination at `now`.
      reservedAt: now,
      workspaceId: target.workspaceId,
    })
    if (marked === "leaseLost") {
      return "claimLost"
    }
    if (marked === "reservationTaken") {
      // A newer attempt reserved the destination: nothing was sent, so give
      // the claim back like a spacing deferral (no attempt spent; the
      // provider slot is released by the caller's `finally`).
      await this.deferTarget(
        target,
        fence,
        await spacingDeferral(paceInput),
        "spacing",
      )
      return "deferred"
    }
    state.markerWritten = true
    const result = await publisher.publish(built.request)
    return (await this.applyResult(target, fence, result, credentials))
      ? "settled"
      : "claimLost"
  }

  /**
   * A file of the target is still being optimized: look again in a minute,
   * without spending an attempt, until 2 h after the target's time; then fail
   * it (`mediaNotReady`) so it does not wait for ever.
   */
  private async waitForMedia(
    target: SocialTargetForPublish,
    fence: Date,
  ): Promise<RunTargetResult> {
    const now = Date.now()
    const waitingSince = target.scheduledAt?.getTime() ?? now
    if (now - waitingSince > MEDIA_WAIT_LIMIT_MS) {
      const settled = await this.settle(target, fence, {
        error: toTargetError(
          failure(
            "payloadInvalid",
            SOCIAL_POST_MEDIA_NOT_READY_CODE,
            "A file of the post was not ready within 2 hours of its time.",
            true,
          ),
        ),
        giveAttemptBack: true,
        kind: "failed",
      })
      return settled ? "settled" : "claimLost"
    }
    await this.deferTarget(
      target,
      fence,
      new Date(now + MEDIA_WAIT_RETRY_MS),
      "mediaProcessing",
    )
    return "deferred"
  }

  /** Gives the claim back, due again at `until`; the attempt is not counted. */
  private async deferTarget(
    target: Pick<SocialTargetForPublish, "id" | "socialPostId" | "workspaceId">,
    fence: Date,
    until: Date,
    reason: PaceDeferReason | "mediaProcessing",
  ): Promise<void> {
    const released = await socialPostPublishRepository.releaseClaim({
      fence,
      id: target.id,
      nextAttemptAt: until,
      workspaceId: target.workspaceId,
    })
    logger.info(
      { reason, released, targetId: target.id, until },
      "social-post publish: deferred by the pace gate",
    )
  }

  /** The request the publisher receives, re-validated against the registry at the moment of publishing. */
  private async buildRequest(
    target: SocialTargetForPublish,
    credentials: PublishCredentials,
  ): Promise<
    | { request: SocialPublishRequest }
    | { failed: ReturnType<typeof toTargetError> }
    | { waitingForMedia: true }
  > {
    const { workspaceId } = target
    const media = target.overridesMedia
      ? await socialPostRepository.listTargetMedia({
          targetIds: [target.id],
          workspaceId,
        })
      : await socialPostRepository.listPostMedia({
          postIds: [target.socialPostId],
          workspaceId,
        })
    const unready = unreadyMedia(media)
    if (unready.failed.length > 0) {
      return {
        failed: toTargetError(
          failure(
            "payloadInvalid",
            "mediaProcessingFailed",
            "A file could not be optimized for the networks.",
            true,
          ),
        ),
      }
    }
    if (unready.processing.length > 0) {
      return { waitingForMedia: true }
    }
    const normalised = normalisePublishTarget({
      contentType: target.contentType,
      linkUrl: target.linkUrl,
      media: specsOfRows(media),
      options: target.options,
      provider: target.provider,
      text: target.textOverride ?? target.postText,
    })
    const [issue] = normalised.issues
    if (issue) {
      return {
        failed: toTargetError(
          failure("payloadInvalid", issue.code, issue.message, true),
        ),
      }
    }
    const cover = await resolveCoverImage({
      contentType: target.contentType,
      options: normalised.options,
      provider: target.provider,
      workspaceId,
    })
    if (cover.issue) {
      return {
        failed: toTargetError(
          failure(
            "payloadInvalid",
            cover.issue.code,
            cover.issue.message,
            true,
          ),
        ),
      }
    }
    const { storageUrl } = await resolveTenantSettings({ workspaceId })
    const files: SocialPublishMedia[] = media.map((row) => ({
      aiGenerated: row.aiGenerated,
      altText: row.altText,
      durationMs: row.durationMs,
      mimeType: row.mimeType,
      url: getPublicFileUrl(row.path, storageUrl),
    }))
    return {
      request: {
        accessToken: credentials.accessToken,
        contentType: target.contentType,
        ...(cover.path
          ? { coverUrl: getPublicFileUrl(cover.path, storageUrl) }
          : {}),
        destinationExternalId: credentials.destinationExternalId,
        linkUrl: normalised.linkUrl,
        media: files,
        options: normalised.options,
        text: normalised.text,
      },
    }
  }

  /** Stores what a network call decided. `false` when the claim was lost. */
  private async applyResult(
    target: SocialTargetForPublish,
    fence: Date,
    result: SocialPublishResult,
    credentials: PublishCredentials,
  ): Promise<boolean> {
    const now = new Date()
    if (result.status === "published") {
      const hasParts = target.partCount > 0
      const stored = await this.settle(target, fence, {
        externalPostId: result.externalPostId,
        kind: hasParts ? "headPublished" : "published",
        permalink: result.permalink,
        publishedAt: now,
      })
      if (stored) {
        await resetLimitErrorsSafely(target)
      }
      // With parts the link is made when the last one is out.
      if (stored && !hasParts) {
        await this.linkChannelPost(
          target,
          result.externalPostId,
          credentials.destinationExternalId,
          result.permalink,
          now,
        )
      }
      return stored
    }
    if (result.status === "pending") {
      // Stored before the next call: the container id is the identity a
      // recovery reads.
      const nextCheckAt = new Date(
        now.getTime() + Math.max(result.retryAfterMs, MIN_POLL_MS),
      )
      const stored = await this.settle(target, fence, {
        continuation: result.continuation,
        kind: "processing",
        nextCheckAt,
      })
      if (stored) {
        // The stored check time is the lease: the delayed job claims it when
        // due, and the minute scan stays the fallback if it is lost.
        await this.enqueueCheck(
          {
            id: target.id,
            leaseUntil: nextCheckAt,
            workspaceId: target.workspaceId,
          },
          nextCheckAt,
        )
      }
      return stored
    }
    const classified = classifyFailure(result, {
      attemptCount: target.attemptCount,
      now,
      rateLimitAttempts: target.rateLimitAttempts,
      retryUnknownOutcome: hasNoIdentity(target.continuation),
    })
    const stored = await this.settle(target, fence, classified.outcome)
    if (stored && classified.pauseReason) {
      await recordLimitErrorSafely(target, classified.pauseReason, now)
    } else if (
      stored &&
      result.category !== "networkError" &&
      result.scope !== "token" &&
      result.scope !== "app"
    ) {
      // The network answered with something that is not an account-level
      // limit: the streak of consecutive limit answers is over. A transport
      // error or a token / app throttle is not the network's decision about
      // the account, so it keeps the streak.
      await resetLimitStreakSafely(target)
    }
    if (stored && classified.authFailure) {
      await recordPublishAuthFailureSafely({
        category: classified.authFailure,
        credentials,
        workspaceId: target.workspaceId,
      })
    }
    return stored
  }

  private async settle(
    target: Pick<
      SocialTargetForPublish,
      "attemptCount" | "id" | "socialPostId" | "workspaceId"
    >,
    fence: Date,
    outcome: SocialTargetOutcome,
  ): Promise<boolean> {
    let startedPartId: string | null = null
    const settled = await db.transaction(async (tx) => {
      // Lock order everywhere: the post row first, then its targets. Taking the
      // target row first (the UPDATE below) would deadlock with cancel,
      // reschedule and the missed scan, which lock the post and then the targets.
      await socialPostPublishRepository.lockPost(
        { id: target.socialPostId, workspaceId: target.workspaceId },
        tx,
      )
      const postId = await socialPostPublishRepository.settle(
        { fence, id: target.id, outcome, workspaceId: target.workspaceId },
        tx,
      )
      if (!postId) {
        return null
      }
      if (outcome.kind === "headPublished") {
        // The head and the first part's turn are stored together: no moment
        // where the head is out and nothing says a part is next.
        startedPartId = await socialPostPartRepository.startFirst(
          {
            now: new Date(),
            socialPostTargetId: target.id,
            workspaceId: target.workspaceId,
          },
          tx,
        )
      }
      await this.recomputePost(tx, postId, target.workspaceId)
      return postId
    })
    if (!settled) {
      logger.info(
        { targetId: target.id },
        "social-post publish: claim lost, the result was not stored",
      )
      return false
    }
    if (outcome.kind === "published") {
      await chargePublishedTarget(target)
    }
    await announceSettledTarget({ ...target, claimFence: fence }, outcome)
    if (startedPartId) {
      await socialPostPartPublishService.enqueue(
        startedPartId,
        target.workspaceId,
      )
    }
    // A retry is not enqueued here: this runs inside the job that holds the
    // target's job id (BullMQ drops an add while it is active), so the scan
    // picks the target up at `nextAttemptAt`.
    return true
  }

  /** Recomputes the post's state from its targets, under the post's row lock. */
  private async recomputePost(
    tx: DatabaseClient,
    socialPostId: string,
    workspaceId: string,
  ): Promise<void> {
    await recomputePostInTx(tx, socialPostId, workspaceId)
  }

  private async assertTargetOfPost(input: {
    id: string
    targetId: string
    workspaceId: string
  }) {
    const target = await socialPostPublishRepository.findTargetStatus({
      id: input.targetId,
      workspaceId: input.workspaceId,
    })
    if (!target || target.socialPostId !== input.id) {
      throw notFoundException("Target not found")
    }
    return target
  }

  private async linkChannelPost(
    target: SocialTargetForPublish,
    externalPostId: string,
    destinationExternalId: string,
    permalink: string | null,
    publishedAt: Date,
  ): Promise<void> {
    await linkPublishedChannelPost(target, {
      destinationExternalId,
      externalPostId,
      permalink,
      publishedAt,
    })
  }

  private async enqueue(
    targetIds: readonly string[],
    workspaceId: string,
  ): Promise<void> {
    for (const socialPostTargetId of targetIds) {
      try {
        await postPublishQueue.add(
          PostPublishJobAction.publishTarget,
          {
            data: { socialPostTargetId, workspaceId },
            type: PostPublishJobAction.publishTarget,
          },
          { jobId: postPublishJobId(socialPostTargetId) },
        )
      } catch (err) {
        // The scan finds the target again: it is pending and due.
        logger.warn(
          { err: logSafe(err), targetId: socialPostTargetId },
          "social-post publish: failed to enqueue the job",
        )
      }
    }
  }
}

export const socialPostPublishService = new SocialPostPublishService()
