import {
  CHANNEL_POST_EXPORT_MAX_DURATION_MS,
  CHANNEL_POST_EXPORT_MAX_PAGES_PER_POST,
  CHANNEL_POST_EXPORT_PROGRESS_INTERVAL_MS,
  type ChannelPostExportTarget,
  channelPostCommentExportService,
  createChannelRowBuilder,
  type ExportRow,
  resolveChannelExportJobPlan,
} from "@chatbotx.io/business"
import { createUpload } from "@chatbotx.io/filesystem/node-upload"
import {
  toUploadWriter,
  type UploadWriter,
} from "@chatbotx.io/filesystem/upload-writer"
import {
  isPostManagementChannel,
  type PostManagementChannel,
} from "@chatbotx.io/utils/channel"
import { toCsvRow, UTF8_BOM } from "@chatbotx.io/utils/csv"
import type {
  JobExportChannelPostComments,
  JobExportChannelPostCommentsWithOptions,
} from "@chatbotx.io/worker-config"
import { resolvePostIntegration } from "../../channel-post-sync/resolve-post-integration"
import { isBlockedWorkspace } from "../../lib/is-blocked-workspace"
import { logger } from "../../lib/logger"
import {
  ChannelPostExportFailure,
  classifyExportFailure,
  readWithRateLimitRetry,
} from "./channel-post-export-errors"
import { createRowSink, type RowSink } from "./channel-post-export-sink"

/** The job's data: the options and header row are present only on the with-options action. */
type ExportData = JobExportChannelPostComments["data"] &
  Partial<
    Pick<
      JobExportChannelPostCommentsWithOptions["data"],
      "headerRow" | "options"
    >
  >

/** What the read of all posts shares: the clock, the sink and the progress saved so far. */
type ReadRun = {
  /** Builds the row of a read comment (the kind's comments, the columns in order, the dedupe key). */
  buildRow: ReturnType<typeof createChannelRowBuilder>
  data: ExportData
  /** Epoch ms of the export's wall-time ceiling. */
  deadlineAt: number
  isOverTime: () => boolean
  /** Wall time left before the export's ceiling. */
  remainingMs: () => number
  /** The channel's usage hint carried to the next read, across posts. */
  pacing: { pauseMs: number | null }
  saveProgress: () => Promise<void>
  sink: RowSink
}

/**
 * Waits out the pause the channel's usage headers asked for before the next
 * read. `false` when the pause would outlast the export's wall-time ceiling:
 * the export ends there as truncated instead of waiting past its deadline.
 */
const waitForPacing = async (run: ReadRun): Promise<boolean> => {
  const { pauseMs } = run.pacing
  run.pacing.pauseMs = null
  if (!pauseMs || pauseMs <= 0) {
    return true
  }
  if (pauseMs >= run.remainingMs()) {
    return false
  }
  logger.warn(
    { fileId: run.data.fileId, pauseMs },
    "channelPostExport: the channel's usage budget is spent, pausing before the next read",
  )
  await new Promise<void>((resolve) => setTimeout(resolve, pauseMs))
  return true
}

/**
 * Reads the pages of one post into the sink. Returns `false` when the whole
 * export must stop (a ceiling was hit); the per-post page ceiling only ends
 * this post and flags the file `truncated` through the returned flag.
 */
const readPost = async (
  target: ChannelPostExportTarget,
  run: ReadRun,
  markTruncated: () => void,
  hasMoreTargets: boolean,
): Promise<boolean> => {
  const { channel, ctx, integration } = await resolvePostIntegration({
    channel: target.channel,
    inboxId: target.inboxId,
    workspaceId: run.data.workspaceId,
  })
  // A post-sync-only channel (Zalo OA) has no comments to export.
  if (
    !(
      isPostManagementChannel(channel) &&
      integration.hasChannelHandler("post", "listComments")
    )
  ) {
    throw new ChannelPostExportFailure("notSupported")
  }
  const { buildRow } = run
  const rowContext = {
    canViewEmailAndPhone: run.data.canViewEmailAndPhone,
    postLabel: target.label,
  }

  let cursor: string | undefined
  let pages = 0
  do {
    if (!(await waitForPacing(run)) || run.isOverTime()) {
      markTruncated()
      return false
    }
    if (pages >= CHANNEL_POST_EXPORT_MAX_PAGES_PER_POST) {
      markTruncated()
      return true
    }
    const read = await readWithRateLimitRetry(
      channel,
      () =>
        integration.runChannelHandler("post", "listComments", {
          ctx,
          data: { cursor, postId: target.externalPostId },
        }),
      run.deadlineAt,
    )
    if (read.status === "deadline") {
      // The ceiling came while waiting out a limit: finish with the rows read.
      markTruncated()
      return false
    }
    const page = read.value
    pages += 1
    run.pacing.pauseMs = page.pauseMs ?? null
    const entries = page.items.flatMap((comment): ExportRow[] => {
      const entry = buildRow(comment, rowContext)
      return entry ? [entry] : []
    })
    const wantsMore = await run.sink.accept(
      entries,
      page.nextCursor !== null || hasMoreTargets,
    )
    await run.saveProgress()
    if (!wantsMore) {
      return false
    }
    cursor = page.nextCursor ?? undefined
  } while (cursor)
  return true
}

type NotWanted = "blockedOwner" | "notPending"

/** Why a finished read must not be uploaded; `null` when the file is still wanted. */
const whyNotWanted = async (ids: {
  fileId: string
  workspaceId: string
}): Promise<NotWanted | null> => {
  if (!(await channelPostCommentExportService.isPending(ids))) {
    return "notPending"
  }
  return (await isBlockedWorkspace(ids.workspaceId)) ? "blockedOwner" : null
}

/**
 * A blocked owner never reads the channel: the file is settled as failed so
 * the user sees it and the start lock is freed.
 */
export const failBlockedChannelPostExport = (data: ExportData): Promise<void> =>
  channelPostCommentExportService.fail({
    fileId: data.fileId,
    reason: "failed",
    workspaceId: data.workspaceId,
  })

/** The posts' channels, to classify an error that carries no channel of its own. */
const channelOf = (
  targets: ChannelPostExportTarget[],
  failedAt: number,
): PostManagementChannel | null => {
  const channel = targets[failedAt]?.channel
  return isPostManagementChannel(channel) ? channel : null
}

/**
 * Aborts the partly written object. An abort that fails is logged and goes no
 * further: the file must still be settled and its lock released after it.
 */
const abortQuietly = async (
  upload: { abort: () => Promise<void> },
  fileId: string,
): Promise<void> => {
  try {
    await upload.abort()
  } catch (err) {
    logger.warn(
      { err, fileId },
      "channelPostExport: could not abort the upload",
    )
  }
}

/** Where an export was when it ended; logged with a failure. */
type ExportStage = "setup" | "resolveTargets" | "read" | "finish"

/** The shared state of the read: the clock, the sink and how progress is saved. */
const createReadRun = (input: {
  buildRow: ReadRun["buildRow"]
  data: ExportData
  deadlineAt: number
  sink: RowSink
  startedAt: number
}): ReadRun => {
  const { buildRow, data, deadlineAt, sink } = input
  const remainingMs = () => deadlineAt - Date.now()
  let progressSavedAt = input.startedAt
  return {
    buildRow,
    data,
    deadlineAt,
    isOverTime: () => remainingMs() <= 0,
    pacing: { pauseMs: null },
    remainingMs,
    saveProgress: async () => {
      if (
        Date.now() - progressSavedAt <
        CHANNEL_POST_EXPORT_PROGRESS_INTERVAL_MS
      ) {
        return
      }
      progressSavedAt = Date.now()
      const ownsLock = await channelPostCommentExportService.recordProgress({
        fileId: data.fileId,
        workspaceId: data.workspaceId,
        canViewEmailAndPhone: data.canViewEmailAndPhone,
        kind: data.kind,
        postIds: data.postIds,
        rowCount: sink.rowCount(),
      })
      if (!ownsLock) {
        // Another export of the same posts holds the lock now: stop, so the
        // file is failed and never uploaded or charged next to the other one.
        throw new ChannelPostExportFailure("failed")
      }
    },
    sink,
  }
}

/**
 * A finished read that must not be uploaded. A blocked owner's file is failed
 * (so the user sees it and the start lock is freed); one settled or purged
 * elsewhere only drops the upload. Both are logged with their stage.
 */
const settleUnwanted = async (
  data: ExportData,
  why: NotWanted,
): Promise<void> => {
  const { fileId, workspaceId } = data
  logger.warn(
    { fileId, reason: why, stage: "finish", workspaceId },
    why === "blockedOwner"
      ? "channelPostExport: the owner is blocked, failing the export"
      : "channelPostExport: the file was settled elsewhere, dropping the upload",
  )
  // A no-op when the row is gone or already settled; frees a blocked owner's file.
  await failBlockedChannelPostExport(data)
}

/**
 * Background export of the comments of posts, read from the channel itself
 * (the "Read from channel" download). The posts are read one after another,
 * page by page, so memory stays at one page (`comments`) or at the distinct
 * values kept (`phones`, `emails`). A ceiling ends the file as uploaded and
 * `truncated`; any error ends it as `failed` with a reason code, and the
 * partly written object is aborted so no part is left behind.
 */
export const exportChannelPostComments = async (
  data: ExportData,
): Promise<void> => {
  const { fileId, kind, workspaceId } = data
  const ids = { fileId, workspaceId }
  // Not pending any more (a job that runs again must not read everything
  // twice) or never picked up within the maximum queue wait (failed there):
  // nothing to read. The
  // wall-time ceiling counts from this pickup, not from the file's creation (the
  // job may have waited in the queue); the heartbeat tells a status reader the
  // job is alive.
  if (!(await channelPostCommentExportService.beginRun(ids))) {
    return
  }
  const startedAt = Date.now()
  const deadlineAt = startedAt + CHANNEL_POST_EXPORT_MAX_DURATION_MS
  // Everything that can throw runs inside the guarded block, setup included: a
  // throw there must settle the file as failed (and be logged), never leave it
  // pending for a status reader to project as failed 30 minutes later.
  let upload: UploadWriter | null = null
  let sink: RowSink | null = null
  let stage: ExportStage = "setup"
  let truncated = false
  let targets: ChannelPostExportTarget[] = []
  let failedAt = 0

  try {
    upload = toUploadWriter(
      createUpload(data.outputPath, { contentType: "text/csv; charset=utf-8" }),
    )
    // Old payloads carry no options: the kind's default columns and keys.
    const plan = resolveChannelExportJobPlan({
      headerRow: data.headerRow,
      kind,
      options: data.options,
    })
    const rowSink = createRowSink(kind, plan.dedupe, upload)
    sink = rowSink
    const run = createReadRun({
      buildRow: createChannelRowBuilder(kind, plan.columns, plan.dedupe),
      data,
      deadlineAt,
      sink: rowSink,
      startedAt,
    })
    stage = "resolveTargets"
    targets = await channelPostCommentExportService.resolveTargets({
      postIds: data.postIds,
      workspaceId,
    })
    if (targets.length !== data.postIds.length) {
      throw new ChannelPostExportFailure("postNotFound")
    }
    await upload.write(`${UTF8_BOM}${toCsvRow(plan.headerRow)}`)
    stage = "read"
    for (failedAt = 0; failedAt < targets.length; failedAt++) {
      const target = targets[failedAt]
      if (!target) {
        continue
      }
      const keepGoing = await readPost(
        target,
        run,
        () => {
          truncated = true
        },
        failedAt < targets.length - 1,
      )
      if (!keepGoing) {
        break
      }
    }
    stage = "finish"
    await rowSink.finish()
    const notWanted = await whyNotWanted(ids)
    if (notWanted) {
      // The file was purged, settled elsewhere or its owner blocked while this
      // ran: finishing would store an object nothing points at.
      await abortQuietly(upload, fileId)
      await settleUnwanted(data, notWanted)
      return
    }
    await upload.finish()
    await channelPostCommentExportService.complete({
      ...ids,
      bytes: upload.bytesWritten(),
      rowCount: rowSink.rowCount(),
      truncated: truncated || rowSink.truncated(),
    })
  } catch (error) {
    if (upload) {
      await abortQuietly(upload, fileId)
    }
    const reason = classifyExportFailure(channelOf(targets, failedAt), error)
    logger.warn(
      { err: error, fileId, reason, stage, workspaceId },
      "channelPostExport: the export failed",
    )
    await channelPostCommentExportService.fail({
      ...ids,
      reason,
      rowCount: sink?.rowCount() ?? 0,
    })
  }
}
