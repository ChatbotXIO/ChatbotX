import type {
  PostStudioJobAction,
  PostStudioJobData,
} from "@chatbotx.io/worker-config"
import type { Job } from "bullmq"
import {
  buildPageProfileHandler,
  onPageProfileJobFailed,
} from "./handlers/build-page-profile"
import {
  generateAiVideoHandler,
  pollAiVideoHandler,
} from "./handlers/generate-ai-video"
import { generateImageHandler } from "./handlers/generate-image"
import { runPrepareAiSeriesRun } from "./handlers/prepare-ai-series-run"
import { renderCarouselHandler } from "./handlers/render-carousel"
import { renderVideoHandler } from "./handlers/render-video"
import { runWritePlanDraftsStep } from "./handlers/write-plan-drafts"

/**
 * `attemptsMade` is how many tries of this job already failed (BullMQ's
 * count): a handler whose paid call is remembered by the guard keys it with
 * the attempt, so a retry asks again instead of replaying the failure.
 */
export type PostStudioHandler = (
  data: PostStudioJobData["data"],
  attemptsMade: number,
) => Promise<void> | Promise<"profileUnavailable" | undefined>

/**
 * Action to handler. A `Record` over every declared action: declaring an action
 * in `PostStudioJobAction` without its entry here does not compile, and adding
 * one is one entry.
 */
export const postStudioHandlers: Readonly<
  Record<PostStudioJobAction, PostStudioHandler>
> = {
  buildPageProfile: buildPageProfileHandler,
  generateAiVideo: generateAiVideoHandler,
  generateImage: generateImageHandler,
  pollAiVideo: pollAiVideoHandler,
  prepareAiSeriesRun: (data) => runPrepareAiSeriesRun(data),
  renderCarousel: renderCarouselHandler,
  renderVideo: renderVideoHandler,
  writePlanDrafts: (data) => runWritePlanDraftsStep(data),
}

export type PostStudioFailureHandler = (
  job: Job<PostStudioJobData>,
  err: Error,
) => Promise<void>

/**
 * Actions that settle their own failures (write the outcome, decide whether
 * the job id stays as a dedupe marker, choose the log level). An action
 * without an entry gets the queue's default: the stall and error log.
 */
const postStudioFailureHandlers: Readonly<
  Partial<Record<PostStudioJobAction, PostStudioFailureHandler>>
> = {
  buildPageProfile: onPageProfileJobFailed,
}

export const failureHandlerOf = (
  action: string,
): PostStudioFailureHandler | undefined =>
  Object.hasOwn(postStudioFailureHandlers, action)
    ? postStudioFailureHandlers[action as PostStudioJobAction]
    : undefined
