import {
  ChannelPostEnrichOutcome,
  runChannelPostRefresh,
} from "@chatbotx.io/channel-registry/channel-post-refresh"
import { channelPostRefreshPurposes } from "@chatbotx.io/utils/channel-post"
import type { LowJobRefreshChannelPost } from "@chatbotx.io/worker-config"
import { UnrecoverableError } from "bullmq"

/**
 * Re-reads one post from its channel in the background (after a publish, a
 * live re-read, or a post a comment created). The steps are shared with the
 * refresh button: see `runChannelPostRefresh`. The plain refresh never throws.
 *
 * `purpose: "enrich"` fills the description of a post a comment created: it
 * throws while the channel cannot answer yet, so BullMQ retries with backoff.
 * A permanent refusal throws `UnrecoverableError` (no retries): the job lands
 * in `failed`, where the queue keeps its id for the retry window, so a later
 * comment cannot queue the same doomed fill again. Completing it would free
 * the id.
 */
export async function refreshChannelPost(
  data: LowJobRefreshChannelPost["data"],
): Promise<void> {
  if (data.purpose !== channelPostRefreshPurposes.enum.enrich) {
    await runChannelPostRefresh(data)
    return
  }
  const outcome = await runChannelPostRefresh({
    ...data,
    purpose: channelPostRefreshPurposes.enum.enrich,
  })
  if (outcome === ChannelPostEnrichOutcome.permanent) {
    throw new UnrecoverableError(
      `Channel post ${data.channelPostId} cannot be described by its channel`,
    )
  }
  if (outcome === ChannelPostEnrichOutcome.retry) {
    throw new Error(
      `Channel post ${data.channelPostId} is not describable yet; retrying`,
    )
  }
}
