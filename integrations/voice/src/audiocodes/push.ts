import {
  type VoiceQueueItem,
  voiceAudioCodesLink,
  voiceCallSessionStore,
} from "@chatbotx.io/redis"
import { logger } from "../lib/logger"
import { speakActivities } from "./frames"

/**
 * Pushes a batch the store already marked as playing to the call's outbox.
 * If the push fails the batch goes back to the front of the queue for the
 * next `playFinished` / `noUserInput` resume to send (a requeued hangup
 * clears `hangingUp`, so a goodbye + hang up batch is spoken, not dropped).
 * Once requeued the batch is safe, so the push error is logged, not thrown:
 * a send job that failed here would be retried and queue the same text a
 * second time. Only when the requeue also fails (the batch is lost) is the
 * push error rethrown.
 */
export async function pushPlayed(
  callId: string,
  played: VoiceQueueItem[],
  playbackId: string,
): Promise<void> {
  try {
    await voiceAudioCodesLink.push(callId, speakActivities(played, playbackId))
  } catch (err) {
    try {
      await voiceCallSessionStore.requeueFront(callId, played)
    } catch (requeueErr) {
      logger.warn(
        { err: requeueErr, callId },
        "voice: audiocodes requeue after a failed push failed",
      )
      throw err
    }
    logger.warn(
      { err, callId },
      "voice: audiocodes push failed; batch requeued for the next resume",
    )
  }
}
