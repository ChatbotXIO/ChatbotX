import { createReadStream, createWriteStream } from "node:fs"
import { mkdtemp, rm, stat } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pipeline } from "node:stream/promises"
import {
  mediaLibraryFileService,
  mediaLibraryService,
  withBlockedOwnerGuard,
} from "@chatbotx.io/business"
import type { MediaLibraryFileModel } from "@chatbotx.io/database/types"
import { uploader } from "@chatbotx.io/filesystem"
import { createId } from "@chatbotx.io/utils"
import {
  MediaNormalizeJobAction,
  type MediaNormalizeJobData,
} from "@chatbotx.io/worker-config"
import { UnrecoverableError } from "bullmq"
import { normalizeError } from "universal-error-normalizer"
import { env } from "../env"
import { logger } from "../lib/logger"
import {
  assertStoredObjectSize,
  capBytes,
  ObjectTooLargeError,
  readCappedObject,
} from "../shared/capped-object"
import { normalizeImageBytes } from "./normalize-image"
import {
  ffmpegHasZscale,
  NormalizeTimeoutError,
  normalizeTimeoutMs,
  normalizeVideoFile,
} from "./normalize-video"
import { UnreadableMediaError } from "./probe"
import {
  displayedSize,
  MAX_SOURCE_BYTES,
  type NormalizeFailureReason,
} from "./rules"

/** An image is decoded in memory: far below the 1 GiB a video may be. */
const MAX_IMAGE_SOURCE_BYTES = 200 * 1024 * 1024

type SettleResult = Parameters<
  typeof mediaLibraryService.settleNormalization
>[0]["result"]

/** How long the one-time `ffmpeg -filters` check may take. */
const TONE_MAP_CHECK_TIMEOUT_MS = 30_000

/**
 * The build's answer is kept for the life of the process; a check that failed
 * (ffmpeg missing for a moment, a timeout) is not, so the next job asks again
 * and this job fails as a temporary error (retried), never `hdrUnsupported`.
 */
let canToneMap: Promise<boolean> | null = null
const toneMapSupported = (): Promise<boolean> => {
  canToneMap ??= ffmpegHasZscale(
    env.FFMPEG_PATH,
    AbortSignal.timeout(TONE_MAP_CHECK_TIMEOUT_MS),
  ).catch((err: unknown) => {
    canToneMap = null
    throw err
  })
  return canToneMap
}

/** Ends the job for a reason a retry cannot fix: the file is marked `failed` and BullMQ is told not to try again. */
class PermanentFailure extends UnrecoverableError {
  readonly reason: NormalizeFailureReason
  constructor(reason: NormalizeFailureReason) {
    super(`media normalization failed: ${reason}`)
    this.reason = reason
  }
}

const newObjectPath = (workspaceId: string): string =>
  `public/space/${workspaceId}/media-library/${createId()}`

/**
 * Saves the result. One conditional update decides: when the file was deleted,
 * retried or settled by another worker meanwhile it matches nothing, and the
 * object uploaded for it is removed again.
 */
async function settle(
  file: Pick<MediaLibraryFileModel, "id" | "workspaceId">,
  result: SettleResult,
  uploadedPath: string | null,
): Promise<void> {
  const settled = await mediaLibraryService.settleNormalization({
    fileId: file.id,
    result,
    workspaceId: file.workspaceId,
  })
  if (!settled && uploadedPath) {
    await uploader.deleteObject(uploadedPath).catch((err: unknown) => {
      logger.warn(
        { err: normalizeError(err), path: uploadedPath },
        "media-normalize: could not remove an object nothing uses",
      )
    })
  }
}

async function normalizeImage(file: MediaLibraryFileModel): Promise<void> {
  const bytes = await readCappedObject(file.path, MAX_IMAGE_SOURCE_BYTES)
  const result = await normalizeImageBytes({
    bytes,
    mimeType: file.mimeType,
  })
  if (result.action === "refuse") {
    throw new PermanentFailure("unreadable")
  }
  if (result.action === "keep") {
    await settle(
      file,
      {
        durationMs: null,
        height: result.height,
        kind: "ready",
        width: result.width,
      },
      null,
    )
    return
  }
  const path = newObjectPath(file.workspaceId)
  await uploader.putObject(path, result.bytes, { ContentType: result.mimeType })
  await settle(
    file,
    {
      durationMs: null,
      height: result.height,
      kind: "ready",
      replacement: {
        mimeType: result.mimeType,
        originalPath: file.path,
        path,
        size: result.bytes.length,
      },
      width: result.width,
    },
    path,
  )
}

async function downloadTo(
  path: string,
  target: string,
  max: number,
): Promise<void> {
  await assertStoredObjectSize(path, max)
  const { stream } = await uploader.getObjectStream(path)
  await pipeline(stream, capBytes(max), createWriteStream(target))
}

async function normalizeVideo(file: MediaLibraryFileModel): Promise<void> {
  const workDir = await mkdtemp(join(tmpdir(), "media-normalize-"))
  try {
    const input = join(workDir, "source")
    await downloadTo(file.path, input, MAX_SOURCE_BYTES)
    const result = await normalizeVideoFile({
      canToneMap: await toneMapSupported(),
      ffmpegPath: env.FFMPEG_PATH,
      ffprobePath: env.FFPROBE_PATH,
      input,
      timeoutMs: normalizeTimeoutMs,
      workDir,
    })
    if (result.action === "refuse") {
      throw new PermanentFailure(result.reason)
    }
    const { probe } = result
    // The picture as a viewer sees it (a turned phone video is taller than wide).
    const dimensions = displayedSize(
      probe.video ?? { height: 0, rotation: 0, width: 0 },
    )
    if (result.action === "skip") {
      await settle(
        file,
        {
          durationMs: probe.durationMs,
          height: dimensions.height,
          kind: "ready",
          width: dimensions.width,
        },
        null,
      )
      return
    }
    const path = newObjectPath(file.workspaceId)
    const { size } = await stat(result.output)
    await uploader.putObject(path, createReadStream(result.output), {
      ContentLength: size,
      ContentType: "video/mp4",
    })
    await settle(
      file,
      {
        durationMs: probe.durationMs,
        height: dimensions.height,
        kind: "ready",
        replacement: {
          mimeType: "video/mp4",
          originalPath: file.path,
          path,
          size,
        },
        width: dimensions.width,
      },
      path,
    )
  } finally {
    await rm(workDir, { force: true, recursive: true })
  }
}

/**
 * One job of the `mediaNormalize` queue. A file that is no longer `processing`
 * (deleted, retried, finished) is a no-op. A file nobody can use ends `failed`
 * with a reason and the job is unrecoverable; a temporary error is retried
 * once (BullMQ) and ends `failed: processingFailed` when the retry fails too.
 */
export async function processMediaNormalizeJob(
  job: MediaNormalizeJobData,
  attempt: { attemptsMade: number; maxAttempts: number },
): Promise<void> {
  const { fileId, workspaceId } = job.data
  await withBlockedOwnerGuard(workspaceId, async () => {
    const file = await mediaLibraryFileService.findById({
      id: fileId,
      workspaceId,
    })
    if (file?.status !== "processing") {
      return
    }
    try {
      if (job.type === MediaNormalizeJobAction.normalizeVideo) {
        await normalizeVideo(file)
      } else {
        await normalizeImage(file)
      }
    } catch (err) {
      await failFile(file, err, attempt)
    }
  })
}

async function failFile(
  file: MediaLibraryFileModel,
  cause: unknown,
  attempt: { attemptsMade: number; maxAttempts: number },
): Promise<never> {
  const err =
    cause instanceof ObjectTooLargeError
      ? new PermanentFailure("tooLarge")
      : cause
  if (err instanceof PermanentFailure) {
    await settle(file, { kind: "failed", reason: err.reason }, null)
    throw err
  }
  if (err instanceof NormalizeTimeoutError) {
    await settle(file, { kind: "failed", reason: "timeout" }, null)
    throw new UnrecoverableError("media normalization timed out")
  }
  if (err instanceof UnreadableMediaError) {
    await settle(file, { kind: "failed", reason: "unreadable" }, null)
    throw new UnrecoverableError("media normalization: unreadable file")
  }
  const isLastAttempt = attempt.attemptsMade + 1 >= attempt.maxAttempts
  if (isLastAttempt) {
    logger.error(
      { err: normalizeError(err), fileId: file.id },
      "media-normalize: giving up",
    )
    await settle(file, { kind: "failed", reason: "processingFailed" }, null)
    throw new UnrecoverableError("media normalization failed")
  }
  throw err
}
