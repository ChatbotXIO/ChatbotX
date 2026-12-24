import {
  asProviderFailure,
  reportingPaidCalls,
  summarisePageProfile,
} from "@chatbotx.io/ai/post-studio"
import {
  AI_DAILY_LIMIT_CODE,
  type PageFactsOps,
  publishDestinationProfileService,
  runGuardedAiCall,
} from "@chatbotx.io/business"
import { ChatbotXException } from "@chatbotx.io/business/errors"
import { createPublishProfileOps } from "@chatbotx.io/channel-registry/publish-profile-ops"
import type { PostStudioJobData } from "@chatbotx.io/worker-config"
import { type Job, UnrecoverableError } from "bullmq"
import { normalizeError } from "universal-error-normalizer"
import { logger } from "../../lib/logger"
import {
  codeOf,
  guardKeyOf,
  isAiUnavailable,
  resolveWriteModel,
  type WriteModel,
} from "../guarded-model"
import type { PostStudioHandler } from "../handlers"
import { isStalledJobError } from "../stalled"

/** One model call over the page's sources; a longer wait is a hung provider. */
const SUMMARISE_TIMEOUT_MS = 60_000

export type BuildPageProfileDeps = {
  ops: PageFactsOps
  resolveModel: (workspaceId: string) => Promise<WriteModel>
}

/** The reason retrying cannot help, or `null` for an error that may pass (rate limit, timeout, channel hiccup, lost write race). */
const permanentReasonOf = (error: unknown): string | null => {
  if (isAiUnavailable(error)) {
    return "aiNotConnected"
  }
  const code = codeOf(error)
  if (code === "creditsExhausted" || code === AI_DAILY_LIMIT_CODE) {
    return code
  }
  if (error instanceof ChatbotXException && error.httpStatusCode === 404) {
    return "destinationNotFound"
  }
  return null
}

/**
 * The model is resolved first: a workspace with no AI fails here, before the
 * channel is called or any page data is read. A thin page would also be
 * written without a model, but it needs AI to write posts anyway, and the
 * next read builds it again once AI is connected.
 */
export async function runBuildPageProfile(
  data: PostStudioJobData["data"],
  deps: BuildPageProfileDeps,
  attemptsMade: number,
): Promise<"profileUnavailable" | undefined> {
  try {
    const model = await deps.resolveModel(data.workspaceId)
    await publishDestinationProfileService.build(
      { publishDestinationId: data.jobId, workspaceId: data.workspaceId },
      {
        ops: deps.ops,
        // The paid call goes through the Posts AI guard: the workspace's
        // per-minute and per-day limits count it, and a repeat of the same
        // question is answered without paying again. The key carries the
        // attempt: the guard remembers a failure for ten minutes, so a retry
        // with the same key would only replay it.
        summarise: async (sources) =>
          await runGuardedAiCall({
            actorId: `pageProfile:${data.jobId}`,
            deadlineSeconds: SUMMARISE_TIMEOUT_MS / 1000,
            idempotencyKey: guardKeyOf(
              `pageProfile:${data.jobId}:${attemptsMade}`,
              sources,
            ),
            prepare: async (context) => reportingPaidCalls(model, context.paid),
            produce: (counted, signal) =>
              asProviderFailure(() =>
                summarisePageProfile({ model: counted, signal, sources }),
              ),
            request: sources,
            workspaceId: data.workspaceId,
          }),
      },
    )
    return
  } catch (error) {
    const reason = permanentReasonOf(error)
    if (!reason) {
      throw error
    }
    const ref = {
      publishDestinationId: data.jobId,
      workspaceId: data.workspaceId,
    }
    await publishDestinationProfileService.markBuildFailed(ref)
    logger.warn({ ...ref, reason }, "Page profile unavailable")
    return "profileUnavailable"
  }
}

export const buildPageProfileHandler: PostStudioHandler = (
  data,
  attemptsMade,
) =>
  runBuildPageProfile(
    data,
    { ops: createPublishProfileOps(), resolveModel: resolveWriteModel },
    attemptsMade,
  )

const isExpected = (err: Error): boolean =>
  codeOf(err) !== null || isStalledJobError(err)

/**
 * The `failed` listener for a profile build. Each failed try lands here; only
 * the last one (no attempt left, an unrecoverable error, or a stall) writes
 * `status: 'failed'`, so a temporary error that passes on the second try never
 * shows as failed. The write keeps a profile built earlier and the seller's
 * edits (see `markBuildFailed`). The failed job stays for
 * `PAGE_PROFILE_FAILED_RETRY_MS` as the dedupe marker, so whatever the cause
 * the next read tries again at most that often. Expected failures are logged
 * at warn.
 */
export async function onPageProfileJobFailed(
  job: Job<PostStudioJobData>,
  err: Error,
): Promise<void> {
  const settled =
    err instanceof UnrecoverableError ||
    job.attemptsMade >= (job.opts.attempts ?? 1)
  const log = { err: normalizeError(err), jobId: job.id }
  if (!settled) {
    logger.warn(log, "Page profile build failed, will try again")
    return
  }
  await publishDestinationProfileService.markBuildFailed({
    publishDestinationId: job.data.data.jobId,
    workspaceId: job.data.data.workspaceId,
  })
  if (isExpected(err)) {
    logger.warn(log, "Page profile build failed")
  } else {
    logger.error(log, "Page profile build failed")
  }
}
