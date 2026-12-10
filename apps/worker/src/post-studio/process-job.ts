import { withBlockedOwnerGuard } from "@chatbotx.io/business"
import type {
  PostStudioJobAction,
  PostStudioJobData,
} from "@chatbotx.io/worker-config"
import { UnrecoverableError } from "bullmq"
import { runJobWithAuditContext } from "../lib/run-job-with-audit-context"
import type { PostStudioHandler } from "./handlers"

/**
 * One job of the `postStudio` queue: runs the handler of its action. A blocked
 * workspace is a bare return (no retry, no failure), the same as every
 * workspace-scoped worker. A queued job whose action this build no longer has
 * fails for good.
 */
export async function processPostStudioJob(
  job: PostStudioJobData,
  handlers: Readonly<Partial<Record<PostStudioJobAction, PostStudioHandler>>>,
  attemptsMade: number,
): Promise<void> {
  const handler = handlers[job.type]
  if (!handler) {
    // BullMQ never retries (one attempt), so this fails the job and logs it.
    throw new UnrecoverableError(`Unknown post studio action: ${job.type}`)
  }
  const { workspaceId } = job.data
  await withBlockedOwnerGuard(workspaceId, async () => {
    await runJobWithAuditContext(
      { source: `post-studio:${job.type}`, workspaceId },
      async () => {
        await handler(job.data, attemptsMade)
      },
    )
  })
}
