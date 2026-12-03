/** The queue job a completed upload starts; the worker wires the queue (this package never imports it). */
type TemporaryFileJob = {
  jobId: string
  workspaceId: string
  /** Null for a workspace-scoped purpose. */
  inboxId: string | null
  uploadId: string
}
export type EnqueueTemporaryFile = (job: TemporaryFileJob) => Promise<void>

/** One job id per enqueue generation: a retry keeps the job, a recovery re-enqueue bumps the generation. */
export const temporaryFileJobId = (
  uploadId: string,
  enqueueGeneration: number,
): string => `temporary-file-${uploadId}-${enqueueGeneration}`
