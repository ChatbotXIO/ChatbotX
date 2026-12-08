import {
  type AudioCodesActivity,
  audiocodesEndCall,
  audiocodesMessage,
  type VoiceQueueItem,
} from "@chatbotx.io/redis"

type SayItem = Extract<VoiceQueueItem, { kind: "say" }>

const isSay = (item: VoiceQueueItem): item is SayItem => item.kind === "say"

/**
 * The LiveHub activities for one batch the store says to play: the says as
 * one message (its id is the batch's `playbackId`, which LiveHub echoes on
 * `playFinished`), barge-in allowed when the batch ends in a question, then a
 * hangup (or a transfer) when the batch ends the call.
 */
export function speakActivities(
  items: VoiceQueueItem[],
  playbackId: string,
): AudioCodesActivity[] {
  const says = items.filter(isSay)
  const activities: AudioCodesActivity[] = []
  if (says.length > 0) {
    const last = says.at(-1)
    activities.push(
      audiocodesMessage(
        playbackId,
        says.map((item) => item.text).join(" "),
        last?.pendingAnswer === true || last?.keypadAnswer === true,
      ),
    )
  }
  const last = items.at(-1)
  if (last?.kind === "hangup") {
    activities.push(audiocodesEndCall(last.transferTo))
  }
  return activities
}
