import { type ChannelType, channelTypes } from "@chatbotx.io/utils/channel"
import type { z } from "zod"
import { flowValidationCodes } from "../validation-codes"
import { countMessageCharacters } from "./characters"
import {
  CHANNEL_FLOW_POLICIES,
  type MediaNoteStepType,
  mediaNoteStepTypes,
} from "./policies"

const declaredCaptionLimits = Object.values(CHANNEL_FLOW_POLICIES).flatMap(
  (policy) =>
    policy.limits.caption === undefined ? [] : [policy.limits.caption],
)

/**
 * The widest caption any channel accepts. The step schema caps at it because
 * it has no channel to check; the channel's own limit is enforced at publish by
 * `refineMediaStepForChannel`.
 */
export const SEND_CAPTION_MAX = Math.max(0, ...declaredCaptionLimits)

const resolveChannelKey = (channel: string | null | undefined): ChannelType => {
  const parsed = channelTypes.safeParse(channel)
  return parsed.success ? parsed.data : channelTypes.enum.omnichannel
}

/**
 * The caption limit of a channel, or `undefined` when the channel cannot send
 * a caption on a media message (the builder then hides the field).
 */
export const resolveMediaCaptionLimit = (
  channel: string | null | undefined,
): number | undefined =>
  CHANNEL_FLOW_POLICIES[resolveChannelKey(channel)].limits.caption

export const isMediaNoteStepType = (
  stepType: string,
): stepType is MediaNoteStepType =>
  (mediaNoteStepTypes as readonly string[]).includes(stepType)

/** Whether the channel can send this media step as a voice or video note. */
export const supportsMediaNote = (
  channel: string | null | undefined,
  stepType: string,
): boolean =>
  isMediaNoteStepType(stepType) &&
  CHANNEL_FLOW_POLICIES[resolveChannelKey(channel)].mediaNotes.includes(
    stepType,
  )

/** A blank or whitespace-only caption is no caption. */
export const hasMediaCaption = (caption: string | null | undefined): boolean =>
  typeof caption === "string" && caption.trim().length > 0

type MediaStepFields = {
  stepType: string
  caption?: string | null
  asNote?: boolean | null
}

const readMediaStepFields = (step: unknown): MediaStepFields => {
  if (typeof step !== "object" || step === null) {
    return { stepType: "" }
  }
  const record = step as Record<string, unknown>
  return {
    stepType: typeof record.stepType === "string" ? record.stepType : "",
    caption: typeof record.caption === "string" ? record.caption : null,
    asNote: record.asNote === true,
  }
}

/**
 * Publish rule for the optional media fields: a caption needs a channel that
 * declares `limits.caption` and must fit it; `asNote` needs a channel that
 * lists the step in `mediaNotes`.
 */
export const refineMediaStepForChannel =
  (channel: ChannelType) =>
  (step: unknown, ctx: z.RefinementCtx): void => {
    const fields = readMediaStepFields(step)

    if (hasMediaCaption(fields.caption)) {
      const limit = resolveMediaCaptionLimit(channel)
      const length = countMessageCharacters(fields.caption ?? "")
      if (limit === undefined) {
        ctx.addIssue({
          code: "custom",
          message: flowValidationCodes.mediaCaptionUnsupported,
          path: ["caption"],
        })
      } else if (length > limit && length <= SEND_CAPTION_MAX) {
        // Longer than the widest limit is already reported by the step schema.
        ctx.addIssue({
          code: "custom",
          message: flowValidationCodes.mediaCaptionTooLongForChannel,
          path: ["caption"],
        })
      }
    }

    if (fields.asNote && !supportsMediaNote(channel, fields.stepType)) {
      ctx.addIssue({
        code: "custom",
        message: flowValidationCodes.mediaNoteUnsupported,
        path: ["asNote"],
      })
    }
  }
