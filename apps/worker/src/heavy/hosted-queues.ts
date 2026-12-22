import { env } from "../env"
import { runWorker } from "../lib/shutdown"
import { startMediaNormalizeWorker } from "../media-normalize/start"
import { startPostStudioWorker } from "../post-studio/start"

/**
 * The queues the heavy worker also consumes, so a deployment with one service
 * per worker runs them too. Each is a separate queue with its own slots and
 * lock: a long re-encode or model call never holds a heavy step's slot.
 */
export function startHostedQueues(): void {
  if (env.MEDIA_NORMALIZE_IN_CORE) {
    runWorker("media-normalize", startMediaNormalizeWorker)
  }
  if (env.POST_STUDIO_IN_CORE) {
    runWorker("post-studio", startPostStudioWorker)
  }
}
