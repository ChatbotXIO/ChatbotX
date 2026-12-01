import {
  hasMediaCaption,
  resolveMediaCaptionLimit,
  stepTypes,
  supportsMediaNote,
} from "@chatbotx.io/flow-config"
import type { SendFlowStepData } from "@chatbotx.io/sdk"

/**
 * Drops `caption` and `asNote` from a media step the RESOLVED channel cannot
 * carry them on. Publish refuses both on a channel without them, but a node
 * can still reach a contact on another channel at runtime (a
 * `startAnotherNode` jump, a broadcast), and the stored Message row should
 * record only what was actually sent. Any other step is returned unchanged.
 */
export const stripUnsupportedMediaFields = (
  step: SendFlowStepData,
  channel: string,
): SendFlowStepData => {
  if (
    step.stepType !== stepTypes.enum.sendImage &&
    step.stepType !== stepTypes.enum.sendVideo &&
    step.stepType !== stepTypes.enum.sendAudio
  ) {
    return step
  }

  const fields = step as { caption?: string; asNote?: boolean }
  const dropCaption =
    fields.caption !== undefined &&
    !(
      hasMediaCaption(fields.caption) &&
      resolveMediaCaptionLimit(channel) !== undefined
    )
  const dropNote =
    fields.asNote !== undefined &&
    !(fields.asNote && supportsMediaNote(channel, step.stepType))

  if (!(dropCaption || dropNote)) {
    return step
  }

  const dropped = new Set([
    ...(dropCaption ? ["caption"] : []),
    ...(dropNote ? ["asNote"] : []),
  ])
  return Object.fromEntries(
    Object.entries(step).filter(([key]) => !dropped.has(key)),
  ) as SendFlowStepData
}
