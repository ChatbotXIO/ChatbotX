import {
  resolveVideoProvider,
  VideoProviderError,
} from "@chatbotx.io/ai/server"
import {
  aiMediaJobService,
  MediaImportRefusedError,
  mediaLibraryService,
  registeredMediaUrlImporter,
} from "@chatbotx.io/business"
import {
  AI_MEDIA_JOB_QUEUED_MAX_AGE_MS,
  AI_MEDIA_JOB_RESULT_UNKNOWN,
  AI_VIDEO_DOWNLOAD_RETRY_MS,
  AI_VIDEO_POLL_INTERVAL_MS,
  AI_VIDEO_SLOW_POLL_AFTER_MS,
  AI_VIDEO_SLOW_POLL_INTERVAL_MS,
  AI_VIDEO_TIMEOUT_MS,
  AI_VIDEO_UNAUTHORIZED_MAX_MS,
} from "@chatbotx.io/database/partials"
import { uploader } from "@chatbotx.io/filesystem"
import { createId } from "@chatbotx.io/utils"
import { isSeedanceModel } from "@chatbotx.io/utils/video-models"
import { enqueuePollAiVideo } from "@chatbotx.io/worker-config"
import { normalizeError } from "universal-error-normalizer"
import { z } from "zod"
import { logger } from "../../lib/logger"
import { generatedFileName } from "../generated-file-name"
import { RATE_LIMIT_MAX_WAITS, RATE_LIMIT_WAIT_MS } from "../guarded-model"
import type { PostStudioHandler } from "../handlers"
import {
  type ClaimedAiMediaJob,
  runClaimedAiMediaJob,
} from "../run-claimed-media-job"
import { prepareReferenceImages, prepareStartImage } from "../start-image"

const VIDEO_MIME_TYPE = "video/mp4"
/** Object storage often serves a video as one of these: the file's own signature decides then. */
const OCTET_STREAM_TYPES = ["binary/octet-stream", "application/octet-stream"]
/** The largest finished video the importer accepts (a 30 s 720p video is well under it). */
const VIDEO_MAX_BYTES = 200 * 1024 * 1024
/** Downloading the finished video, at most. */
const DOWNLOAD_TIMEOUT_MS = 2 * 60_000
/** An mp4 (ISO base media file) names its brand in an `ftyp` box right after the box size. */
const FTYP_OFFSET = 4
const FTYP_END = 8
const isMp4 = (head: Buffer): boolean =>
  head.subarray(FTYP_OFFSET, FTYP_END).toString("latin1") === "ftyp"

/** `AiMediaJob.input` of an AI video (what `createMedia` stored). */
const aiVideoJobInput = z.object({
  aspect: z.string(),
  audio: z.boolean(),
  /** The model the seller confirmed the cost for. */
  model: z.string(),
  prompt: z.string(),
  /** Library images the video follows (reference-to-video); none for a text or first-frame video. */
  referenceMediaFileIds: z.array(z.string()).default([]),
  /** Always stored by `createMedia`. */
  resolution: z.string(),
  seconds: z.number(),
  startMediaFileId: z.string().nullable(),
  watermark: z.boolean(),
})

type SavedVideo =
  | { fileId: string; ok: true }
  | { ok: false; retryable: boolean }

/**
 * Downloads the finished video through the SSRF-guarded importer (it connects
 * only to vetted addresses and stops at the size cap; the provider's link lives
 * 24 hours) and saves it as a library file made by AI. A video served as
 * `octet-stream` is accepted when its first bytes are an mp4 and is stored as
 * `video/mp4`. `retryable`: the same link may work a little later (a reset
 * connection, a timeout, a 5xx, a storage error); false for a definite
 * refusal (an unsafe address, a wrong type, too large).
 */
async function saveFinishedVideo(
  claimed: ClaimedAiMediaJob,
  videoUrl: string,
  prompt: string,
): Promise<SavedVideo> {
  const { job, signal, track } = claimed
  const importer = registeredMediaUrlImporter()
  if (!importer) {
    logger.error({ jobId: job.id }, "No media importer is registered")
    return { ok: false, retryable: false }
  }
  const path = `public/space/${job.workspaceId}/media-library/${createId()}`
  try {
    const imported = await importer({
      allowedMimeTypes: [VIDEO_MIME_TYPE, ...OCTET_STREAM_TYPES],
      maxBytes: VIDEO_MAX_BYTES,
      path,
      signal: AbortSignal.any([
        signal,
        AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
      ]),
      storeMimeType: VIDEO_MIME_TYPE,
      url: videoUrl,
      verifyHead: isMp4,
    })
    try {
      const file = await mediaLibraryService.createFile({
        aiGenerated: true,
        mimeType: imported.mimeType,
        name: generatedFileName(prompt, "ai-video", "mp4"),
        path,
        size: imported.size,
        workspaceId: job.workspaceId,
      })
      track(file.id)
      return { fileId: file.id, ok: true }
    } catch (err) {
      await uploader.deleteObject(path).catch((deleteErr: unknown) => {
        logger.warn(
          { err: normalizeError(deleteErr), path },
          "Could not remove the object of an AI video that failed to save",
        )
      })
      throw err
    }
  } catch (err) {
    if (signal.aborted) {
      // This claim is gone: the run that owns the job decides.
      throw err
    }
    const retryable =
      err instanceof MediaImportRefusedError ? err.retryable : true
    logger.warn(
      { err: normalizeError(err), jobId: job.id, retryable },
      "The finished AI video could not be saved",
    )
    return { ok: false, retryable }
  }
}

/** Asks the provider to drop a task, once and best effort: a failure is logged and never fails the job. */
async function stopProviderTask(props: {
  jobId: string
  provider: NonNullable<Awaited<ReturnType<typeof resolveVideoProvider>>>
  signal: AbortSignal
  taskId: string
}): Promise<void> {
  try {
    await props.provider.cancel({ signal: props.signal, taskId: props.taskId })
  } catch (err) {
    logger.warn(
      { err: normalizeError(err), jobId: props.jobId },
      "Could not ask the video provider to stop a task",
    )
  }
}

/** The provider's own "busy, try later" answer to a submit: nothing was created or charged. */
const PROVIDER_RATE_LIMITED = "rateLimited"

/**
 * Pushes the claim's lease out past `delayMs` (under its fence) and queues
 * the next step of the same claim. `null` leaves the row running; `[]` when
 * the claim is gone.
 */
async function queueNextStep(
  claimed: ClaimedAiMediaJob,
  step: number,
  delayMs: number,
): Promise<string[] | null> {
  const { attempt, job } = claimed
  // The wait before the next step must not look like a dead worker: the lease
  // covers the delay plus as long as any job may wait for a free worker (a long
  // render can hold the queue), under this claim's fence (a lost claim stops here).
  const leased = await aiMediaJobService.renewLease({
    attempt,
    id: job.id,
    until: new Date(Date.now() + delayMs + AI_MEDIA_JOB_QUEUED_MAX_AGE_MS),
  })
  if (!leased) {
    return []
  }
  try {
    await enqueuePollAiVideo({
      attempt,
      delayMs,
      jobId: job.id,
      step: step + 1,
      workspaceId: job.workspaceId,
    })
  } catch (err) {
    // The lease runs out later and the sweeper
    // claims the job again, which polls (the task id is stored) or submits
    // (none is: nothing was created).
    logger.warn(
      { err: normalizeError(err), jobId: job.id },
      "Could not queue the next step of an AI video",
    )
  }
  return null
}

/** The wait before the next ask: short at first, longer once the render has taken a while. */
const pollDelayMs = (elapsedMs: number): number =>
  elapsedMs >= AI_VIDEO_SLOW_POLL_AFTER_MS
    ? AI_VIDEO_SLOW_POLL_INTERVAL_MS
    : AI_VIDEO_POLL_INTERVAL_MS

/**
 * One step of an AI video, for the claim `claimed.attempt`. The first step of
 * a claim submits (only when no `providerTaskId` is stored: a rerun never
 * submits twice) and stores the task id with the time BEFORE the first poll;
 * every step then asks the provider once. Still waiting: the next step is
 * queued with a delay (10 s, then 60 s after 10 minutes), the lease is pushed
 * out past that delay, and `null` leaves the
 * row running, so no worker is held while the provider renders. Done: the
 * video is saved (a temporary failure is tried again for
 * `AI_VIDEO_DOWNLOAD_RETRY_MS`) and the job is its result. After
 * `AI_VIDEO_TIMEOUT_MS` from the submit the task is asked to stop (best effort)
 * and the job fails (`videoTimeout`); a provider that rejects the key for
 * `AI_VIDEO_UNAUTHORIZED_MAX_MS` in a row ends it as `integrationUnavailable`.
 * It is never submitted again.
 */
async function advanceAiVideo(
  claimed: ClaimedAiMediaJob,
  step: number,
): Promise<string[] | null> {
  const { attempt, fail, job, signal } = claimed
  const input = aiVideoJobInput.parse(job.input)
  const provider = await resolveVideoProvider(job.workspaceId, input.model)
  let taskId = job.providerTaskId
  // Every write below sends the whole progress, so each builds on the last one.
  let { progress } = job
  if (!taskId) {
    if (!provider) {
      await fail("integrationUnavailable")
      return []
    }
    if (!isSeedanceModel(input.model)) {
      // Never substitute another model: the seller confirmed this one's cost.
      await fail("videoOptionUnsupported")
      return []
    }
    const start = await prepareStartImage(
      job.workspaceId,
      input.startMediaFileId,
    )
    if (!start.ok) {
      await fail(start.errorCode)
      return []
    }
    const references = await prepareReferenceImages(
      job.workspaceId,
      input.referenceMediaFileIds,
    )
    if (!references.ok) {
      await fail(references.errorCode)
      return []
    }
    try {
      taskId = (
        await provider.submit({
          aspect: input.aspect,
          audio: input.audio,
          imageUrl: start.imageUrl,
          prompt: input.prompt,
          referenceImageUrls: references.imageUrls,
          resolution: input.resolution,
          seconds: input.seconds,
          signal,
          watermark: input.watermark,
        })
      ).taskId
    } catch (err) {
      if (!(err instanceof VideoProviderError)) {
        throw err
      }
      // Busy: no task was created, so the same claim submits again a little
      // later (every step before a stored task id is such a wait), a few times.
      if (err.code === PROVIDER_RATE_LIMITED && step < RATE_LIMIT_MAX_WAITS) {
        return await queueNextStep(claimed, step, RATE_LIMIT_WAIT_MS)
      }
      await fail(err.code, err.detail)
      return []
    }
    progress = { ...progress, videoSubmittedAt: new Date().toISOString() }
    try {
      const stored = await aiMediaJobService.setProgress({
        workspaceId: job.workspaceId,
        attempt,
        id: job.id,
        progress,
        providerTaskId: taskId,
      })
      if (!stored) {
        // Canceled or taken over meanwhile: nobody follows this task, so the
        // provider is asked to drop it (best effort; the claim's signal may be
        // aborted already).
        await stopProviderTask({
          jobId: job.id,
          provider,
          signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
          taskId,
        })
        return []
      }
    } catch (err) {
      // Accepted by the provider but not written down: it may be charged and
      // nobody can follow it.
      logger.error(
        { err: normalizeError(err), jobId: job.id },
        "Could not store the id of a submitted AI video",
      )
      await fail(AI_MEDIA_JOB_RESULT_UNKNOWN)
      return []
    }
  }
  // A disconnected account mid-job reads like a rejected key: keep waiting, the render may still bill.
  const result = provider
    ? await provider.poll({ signal, taskId })
    : ({ status: "pending", unauthorized: true } as const)
  if (result.status === "failed") {
    logger.warn(
      { jobId: job.id, reason: result.reason },
      "The video provider failed an AI video",
    )
    await fail(result.errorCode ?? "videoFailed", result.detail)
    return []
  }
  const startedAt = Date.parse(
    progress.videoSubmittedAt ?? job.queuedAt.toISOString(),
  )
  const elapsedMs = Date.now() - startedAt
  if (result.status === "done") {
    const saved = await saveFinishedVideo(
      claimed,
      result.videoUrl,
      input.prompt,
    )
    if (saved.ok) {
      return [saved.fileId]
    }
    const readyAt = progress.videoReadyAt ?? new Date().toISOString()
    if (
      !saved.retryable ||
      Date.now() - Date.parse(readyAt) >= AI_VIDEO_DOWNLOAD_RETRY_MS
    ) {
      await fail("videoDownloadFailed")
      return []
    }
    const stored = await aiMediaJobService.setProgress({
      workspaceId: job.workspaceId,
      attempt,
      id: job.id,
      progress: { ...progress, videoReadyAt: readyAt },
    })
    if (!stored) {
      return []
    }
  } else {
    const now = new Date()
    // How long the provider has rejected the key in a row (a disconnected account counts too).
    const rejectedSince = result.unauthorized
      ? (progress.videoUnauthorizedSince ?? now.toISOString())
      : undefined
    if (
      rejectedSince &&
      now.getTime() - Date.parse(rejectedSince) >= AI_VIDEO_UNAUTHORIZED_MAX_MS
    ) {
      await fail("integrationUnavailable")
      return []
    }
    if (elapsedMs >= AI_VIDEO_TIMEOUT_MS) {
      if (provider) {
        await stopProviderTask({ jobId: job.id, provider, signal, taskId })
      }
      await fail("videoTimeout")
      return []
    }
    if (rejectedSince !== progress.videoUnauthorizedSince) {
      const { videoUnauthorizedSince: _previous, ...rest } = progress
      const stored = await aiMediaJobService.setProgress({
        workspaceId: job.workspaceId,
        attempt,
        id: job.id,
        progress: rejectedSince
          ? { ...rest, videoUnauthorizedSince: rejectedSince }
          : rest,
      })
      if (!stored) {
        return []
      }
    }
  }
  return await queueNextStep(claimed, step, pollDelayMs(elapsedMs))
}

export const generateAiVideoHandler: PostStudioHandler = (data) =>
  runClaimedAiMediaJob(data, (claimed) => advanceAiVideo(claimed, 0))

export const pollAiVideoHandler: PostStudioHandler = async (data) => {
  if (!data.poll) {
    logger.warn({ jobId: data.jobId }, "A poll job without its claim")
    return
  }
  const row = { id: data.jobId, workspaceId: data.workspaceId }
  // The seller canceled: no next poll is queued, so this is the one time to
  // ask the provider to drop the task (it only works while it still waits).
  const canceledTaskId = await aiMediaJobService.canceledProviderTaskId(row)
  if (canceledTaskId) {
    const provider = await resolveVideoProvider(data.workspaceId)
    if (provider) {
      await stopProviderTask({
        jobId: data.jobId,
        provider,
        signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
        taskId: canceledTaskId,
      })
    }
    return
  }
  const { step } = data.poll
  await runClaimedAiMediaJob(
    { jobId: data.jobId, resume: data.poll, workspaceId: data.workspaceId },
    (claimed) => advanceAiVideo(claimed, step),
  )
}
