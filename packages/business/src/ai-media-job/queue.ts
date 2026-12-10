import type { AiMediaJobKind } from "@chatbotx.io/database/partials"
import {
  enqueuePostStudioJob,
  type postStudioActionByMediaKind,
} from "@chatbotx.io/worker-config"
import { logger } from "../logger"
import { emitAiMediaJobChanged } from "./notify"

/** Announces a job that was just stored and puts it on the queue; a lost enqueue is the sweeper's to repair (the row is `queued`). */
export async function queueCreatedJob(props: {
  action: NonNullable<(typeof postStudioActionByMediaKind)[AiMediaJobKind]>
  jobId: string
  workspaceId: string
}): Promise<void> {
  await emitAiMediaJobChanged({
    jobId: props.jobId,
    status: "queued",
    workspaceId: props.workspaceId,
  })
  try {
    await enqueuePostStudioJob({
      action: props.action,
      attempt: 0,
      jobId: props.jobId,
      workspaceId: props.workspaceId,
    })
  } catch (err) {
    // The row is `queued` with a grace period: the sweeper enqueues it again.
    logger.warn(
      { err, jobId: props.jobId },
      "ai-media-job: enqueue failed, the sweeper will retry",
    )
  }
}
