import type { DatabaseClient } from "@chatbotx.io/database/client"
import {
  AI_MEDIA_JOB_MAX_ACTIVE,
  aiMediaJobStatusesWithUsableResult,
} from "@chatbotx.io/database/partials"
import {
  aiMediaJobRepository,
  type StaleAiMediaJob,
} from "@chatbotx.io/database/repositories"
import type { AiMediaJobModel } from "@chatbotx.io/database/types"
import { postStudioActionByMediaKind } from "@chatbotx.io/worker-config"
import { notFoundException } from "../errors"
import { logger } from "../logger"
import { callKey, requestHash } from "../social-post/hash"
import { MediaImportSession } from "../social-post/media"
import {
  givePostAiDailySlotsBack,
  takePostAiDailySlots,
} from "../social-post-ai/service"
import { deleteAiMediaJobFiles, filesMadeByAiMediaJob } from "./files"
import { withFix } from "./fix-error"
import { emitAiMediaJobChanged } from "./notify"
import { queueCreatedJob } from "./queue"
import {
  idOfRefusedOrReplayed,
  preflightCreate,
  speechOf,
  storedRequestOf,
} from "./request"
import { aiPicturesOf, describeJob, requestOf, totalOf } from "./resource"
import type { AiMediaJobResource, CreateMediaJobProps } from "./types"

const POSTS_ORIGIN = "posts"

/** A worker's claim on a job: it may write only while `attempt` is the stored claim number. */
type MediaJobFence = { id: string; workspaceId: string; attempt: number }

/** The write a sweeper makes on an overdue row: it lands only while the row is still that overdue. */
const staleFenceOf = (job: StaleAiMediaJob, now: Date) => ({
  attempt: job.attempt,
  id: job.id,
  now,
  status: job.status === "queued" ? ("queued" as const) : ("running" as const),
})

export const aiMediaJobService = {
  /**
   * Queues a media job. Order: the kind must have a handler in this build
   * (checked before anything is written), then the scene files, then ONE
   * locked transaction counts the workspace's active jobs and inserts the
   * `queued` row, then the job is enqueued (attempt 0). A lost enqueue leaves
   * a `queued` row that the sweeper enqueues again.
   * Repeats: the same call returns the job already made: with the caller's
   * own `idempotencyKey` always (whatever the job's age or status), without
   * one within `AI_MEDIA_JOB_REPLAY_WINDOW_MS`. A call is the same when
   * `caller` (who: a token or a member, so it tells two callers of one
   * workspace apart) and either the optional `idempotencyKey` or, without one,
   * the request are the same. A key with a different request is 422
   * `idempotencyKeyReused`.
   */
  async create(
    input: CreateMediaJobProps & { caller: string; idempotencyKey?: string },
  ): Promise<{ id: string }> {
    const action = postStudioActionByMediaKind[input.kind]
    if (!action) {
      throw withFix(
        "This kind of media cannot be created on this server yet.",
        "mediaKindUnavailable",
        501,
        "Upload the file yourself, or try again after the server is updated.",
      )
    }
    const preflight = await preflightCreate(input)
    // The request's resolution and watermark, else the saved defaults (checked in the preflight); stored with the job, so a rerun never films with different ones.
    const props =
      input.kind === "aiVideo" && preflight
        ? {
            ...input,
            model: preflight.model,
            resolution: preflight.resolution,
            watermark: preflight.watermark,
          }
        : input
    const dailyLimit = preflight && {
      max: preflight.max,
      since: preflight.since,
    }
    const session = new MediaImportSession(props.workspaceId)
    const pictures = aiPicturesOf(props)
    let reservedPictures = 0
    let result: Exclude<
      Awaited<ReturnType<typeof aiMediaJobRepository.createWithinLimit>>,
      { outcome: "notReplayed" }
    >
    try {
      const asked = requestOf(props)
      const idempotencyKey = await callKey({
        caller: props.caller,
        idempotencyKey: props.idempotencyKey,
        procedure: "createMedia",
        request: asked,
      })
      const prepared = await storedRequestOf({
        asked,
        // What the caller sent, before the saved defaults were added.
        askedHash: await requestHash(requestOf(input)),
        idempotencyKey,
        props,
        session,
      })
      if ("replayId" in prepared) {
        return { id: prepared.replayId }
      }
      const { stored } = prepared
      // The day's AI calls for the pictures are taken before the job exists,
      // and given back when no job is made. A call whose key already names a
      // job takes none: the repository answers it with that job (or 422), so
      // a retry after the day's last call still gets its job, not a 429. That
      // answer is replay-only: if the job stopped being replayable meanwhile,
      // the slots are taken and the job is created as for a new call.
      const repeatsJob =
        pictures > 0 &&
        Boolean(
          await aiMediaJobRepository.findReplayable({
            idempotencyKey,
            replayAnyStatus: Boolean(props.idempotencyKey),
            workspaceId: props.workspaceId,
          }),
        )
      const createJob = async (replayOnly: boolean) =>
        await aiMediaJobRepository.createWithinLimit({
          createdBy: props.actorId,
          dailyLimit,
          idempotencyKey,
          input:
            props.kind === "video" && props.voice
              ? { ...stored, speech: await speechOf(props) }
              : stored,
          kind: props.kind,
          maxActive: AI_MEDIA_JOB_MAX_ACTIVE[props.kind],
          origin: POSTS_ORIGIN,
          // A key the caller chose names its job whatever happened to it, so a
          // repeated send (a screen that opened again) never starts a second paid job.
          replayAnyStatus: Boolean(props.idempotencyKey),
          replayOnly,
          total: totalOf(props),
          workspaceId: props.workspaceId,
        })
      const replayed = repeatsJob ? await createJob(true) : null
      if (replayed && replayed.outcome !== "notReplayed") {
        result = replayed
      } else {
        await takePostAiDailySlots(props.workspaceId, pictures)
        reservedPictures = pictures
        const created = await createJob(false)
        if (created.outcome === "notReplayed") {
          // Only a replay-only call answers this.
          throw new Error("createWithinLimit answered notReplayed to a create")
        }
        result = created
      }
    } catch (error) {
      await givePostAiDailySlotsBack(props.workspaceId, reservedPictures)
      await session.cleanup()
      throw error
    }
    if (result.outcome !== "created") {
      // No new job: what this call imported is not used, nor the slots it took.
      await givePostAiDailySlotsBack(props.workspaceId, reservedPictures)
      await session.cleanup()
    }
    if (result.outcome !== "created") {
      return { id: idOfRefusedOrReplayed(result) }
    }
    await queueCreatedJob({
      action,
      jobId: result.job.id,
      workspaceId: props.workspaceId,
    })
    return { id: result.job.id }
  },

  /**
   * Stores an image job for a draft in the CALLER'S transaction, so the job row
   * exists exactly when the post does (a crash after the commit leaves a
   * `queued` row the sweeper puts on the queue, never a post whose picture is
   * forgotten). Nothing is announced or enqueued here: call
   * {@link aiMediaJobService.queueStored} after the commit. The draft is not
   * checked (it is being written in `tx`). `null` when the workspace's limit of
   * image jobs is reached or the key was used with another request: the post
   * then has no picture on its way.
   */
  async createImageInTx(
    tx: DatabaseClient,
    props: Extract<CreateMediaJobProps, { kind: "image" }> & {
      caller: string
      idempotencyKey: string
    },
  ): Promise<{ created: boolean; id: string } | null> {
    if (!postStudioActionByMediaKind.image) {
      return null
    }
    const asked = requestOf(props)
    const result = await aiMediaJobRepository.createWithinLimit(
      {
        createdBy: props.actorId,
        idempotencyKey: await callKey({
          caller: props.caller,
          idempotencyKey: props.idempotencyKey,
          procedure: "createMedia",
          request: asked,
        }),
        input: asked,
        kind: props.kind,
        maxActive: AI_MEDIA_JOB_MAX_ACTIVE[props.kind],
        origin: POSTS_ORIGIN,
        replayAnyStatus: true,
        total: totalOf(props),
        workspaceId: props.workspaceId,
      },
      tx,
    )
    switch (result.outcome) {
      case "created":
        return { created: true, id: result.job.id }
      case "replayed":
        return { created: false, id: result.job.id }
      default:
        return null
    }
  },

  /** The half of `create` that follows the commit of {@link aiMediaJobService.createImageInTx}: announces the stored job and enqueues it. */
  async queueStored(props: { id: string; workspaceId: string }): Promise<void> {
    const action = postStudioActionByMediaKind.image
    if (action) {
      await queueCreatedJob({
        action,
        jobId: props.id,
        workspaceId: props.workspaceId,
      })
    }
  },

  async get(props: {
    id: string
    workspaceId: string
  }): Promise<AiMediaJobResource> {
    const job = await aiMediaJobRepository.findById(props)
    if (!job) {
      throw notFoundException(`AiMediaJob ${props.id} not found`)
    }
    return await describeJob(job)
  },

  /**
   * Cancels a queued or running job; a job that already finished is returned
   * unchanged. A worker that is mid-run sees the status change on its next
   * write and deletes what it made.
   */
  async cancel(props: {
    id: string
    workspaceId: string
  }): Promise<AiMediaJobResource> {
    const result = await aiMediaJobRepository.cancel(props)
    if (!result) {
      throw notFoundException(`AiMediaJob ${props.id} not found`)
    }
    if (result.canceled) {
      await emitAiMediaJobChanged({
        jobId: props.id,
        status: "canceled",
        workspaceId: props.workspaceId,
      })
      // What a run (or an earlier claim) made is garbage now; a worker that is
      // mid-run deletes its own too, and a second delete finds nothing.
      await deleteAiMediaJobFiles({
        fileIds: filesMadeByAiMediaJob(result.job),
        workspaceId: props.workspaceId,
      })
    }
    return await describeJob(result.job)
  },

  /**
   * The worker's start: takes the `queued` row (once; `null` for a duplicate,
   * canceled or finished job), reads it, and announces `running`.
   */
  async claim(props: {
    id: string
    workspaceId: string
  }): Promise<{ attempt: number; job: AiMediaJobModel } | null> {
    const claim = await aiMediaJobRepository.claim(props)
    if (!claim) {
      return null
    }
    const job = await aiMediaJobRepository.findById(props)
    if (!job) {
      return null
    }
    await emitAiMediaJobChanged({
      jobId: props.id,
      status: "running",
      workspaceId: props.workspaceId,
    })
    return { attempt: claim.attempt, job }
  },

  /**
   * The start of a later step of a claim (an AI video's poll): renews the
   * lease of claim `attempt` and reads the row. `null` when that claim is gone
   * (canceled, finished, or claimed again), so a poll left over from an older
   * claim does nothing.
   */
  async resume(props: {
    attempt: number
    id: string
    workspaceId: string
  }): Promise<{ attempt: number; job: AiMediaJobModel } | null> {
    if (
      !(await aiMediaJobRepository.renewLease({
        attempt: props.attempt,
        id: props.id,
      }))
    ) {
      return null
    }
    const job = await aiMediaJobRepository.findById(props)
    return job ? { attempt: props.attempt, job } : null
  },

  /**
   * The provider's task id of a job the seller canceled, or `null` (not
   * canceled, or nothing was submitted). A poll of a canceled job uses it to
   * ask the provider to stop (best effort), once, because no next poll is queued.
   */
  async canceledProviderTaskId(props: {
    id: string
    workspaceId: string
  }): Promise<string | null> {
    const job = await aiMediaJobRepository.findById(props)
    return job?.status === "canceled" ? job.providerTaskId : null
  },

  /**
   * `false`: the claim is gone (canceled, or claimed again). `until` sets the
   * lease further out than one lease from now (never shorter than it is): for
   * work that waits between two steps, so the wait is not mistaken for a dead worker.
   */
  async renewLease(props: {
    attempt: number
    id: string
    until?: Date
  }): Promise<boolean> {
    return await aiMediaJobRepository.renewLease(props)
  },

  /** Reports progress and renews the lease; `false` when the claim is gone. Not announced (per step). */
  async setProgress(
    props: Parameters<typeof aiMediaJobRepository.setProgress>[0],
  ): Promise<boolean> {
    return await aiMediaJobRepository.setProgress(props)
  },

  /** Ends the job `ready`; announces it only when this write landed (`false`: canceled or claimed again meanwhile). */
  async finish(
    props: MediaJobFence & { resultFileIds: string[] },
  ): Promise<boolean> {
    const accepted = await aiMediaJobRepository.finish({
      attempt: props.attempt,
      id: props.id,
      resultFileIds: props.resultFileIds,
    })
    if (accepted) {
      await emitAiMediaJobChanged({
        jobId: props.id,
        status: "ready",
        workspaceId: props.workspaceId,
      })
    }
    return accepted
  },

  /** Ends the job `failed` for an expected reason; announces it only when this write landed. */
  async fail(
    props: MediaJobFence & { errorCode: string; errorDetail?: string },
  ): Promise<boolean> {
    const failed = await aiMediaJobRepository.fail({
      attempt: props.attempt,
      errorCode: props.errorCode,
      errorDetail: props.errorDetail,
      id: props.id,
    })
    if (failed) {
      await emitAiMediaJobChanged({
        jobId: props.id,
        status: "failed",
        workspaceId: props.workspaceId,
      })
    }
    return failed
  },

  /**
   * Deletes the files a run created (`trackedFileIds`) that the row does not
   * use now. The row is read again: a `ready` row uses its result; a `queued`
   * or `running` one (a newer claim owns it) uses every file the job made,
   * scene pictures included, which that claim reuses; a `failed` or `canceled`
   * row uses none. A file a post picked meanwhile is kept by
   * `deleteAiMediaJobFiles`. When the row cannot be read nothing is known to be
   * in use: every file is kept.
   */
  async deleteUnusedFiles(props: {
    id: string
    workspaceId: string
    trackedFileIds: ReadonlySet<string>
  }): Promise<void> {
    if (props.trackedFileIds.size === 0) {
      return
    }
    const row = { id: props.id, workspaceId: props.workspaceId }
    let kept = new Set<string>()
    try {
      const current = await aiMediaJobRepository.findById(row)
      if (
        current &&
        aiMediaJobStatusesWithUsableResult.includes(current.status)
      ) {
        kept = new Set(
          current.status === "ready"
            ? current.resultFileIds
            : filesMadeByAiMediaJob(current),
        )
      }
    } catch (err) {
      logger.warn(
        { err, ...row },
        "Could not read an AI media job to clean up its files",
      )
      return
    }
    await deleteAiMediaJobFiles({
      fileIds: [...props.trackedFileIds].filter((fileId) => !kept.has(fileId)),
      workspaceId: props.workspaceId,
    })
  },

  /** Rows whose lease or queue grace ran out, for the sweeper. */
  async findStale(props: {
    limit: number
    now: Date
  }): Promise<StaleAiMediaJob[]> {
    return await aiMediaJobRepository.findStale(props)
  },

  /**
   * The sweeper ends an overdue row as `failed`. `true` for the one sweeper
   * whose write landed: it announces `failed` and deletes what the lost runs
   * made (no worker is left to). `false`: the row moved on.
   */
  async failStale(props: {
    job: StaleAiMediaJob
    now: Date
    errorCode: string
  }): Promise<boolean> {
    const { job } = props
    const failed = await aiMediaJobRepository.failStale({
      ...staleFenceOf(job, props.now),
      errorCode: props.errorCode,
    })
    if (!failed) {
      return false
    }
    await emitAiMediaJobChanged({
      jobId: job.id,
      status: "failed",
      workspaceId: job.workspaceId,
    })
    await deleteAiMediaJobFiles({
      fileIds: filesMadeByAiMediaJob(job),
      workspaceId: job.workspaceId,
    })
    return true
  },

  /**
   * The sweeper gives an overdue row back to the queue (`queued` again, fresh
   * grace period). `true` for the one sweeper whose write landed: it enqueues
   * the job. `running` to `queued` is a status change and is announced;
   * `queued` to `queued` is not.
   */
  async requeueStale(props: {
    job: StaleAiMediaJob
    now: Date
  }): Promise<boolean> {
    const { job } = props
    const requeued = await aiMediaJobRepository.requeueStale(
      staleFenceOf(job, props.now),
    )
    if (requeued && job.status === "running") {
      await emitAiMediaJobChanged({
        jobId: job.id,
        status: "queued",
        workspaceId: job.workspaceId,
      })
    }
    return requeued
  },
}
