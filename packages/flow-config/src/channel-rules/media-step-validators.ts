import { type ChannelType, channelTypes } from "@chatbotx.io/utils/channel"
import type { ZodTypeAny, z } from "zod"
import type { ButtonStepProps } from "../steps/button"
import { sendAudioStepSchema } from "../steps/send-audio"
import { sendFileStepSchema } from "../steps/send-file"
import { sendGifStepSchema } from "../steps/send-gif"
import { sendImageStepSchema } from "../steps/send-image"
import { sendVideoStepSchema } from "../steps/send-video"
import { stepTypes } from "../steps/step-action"
import { flowValidationCodes } from "../validation-codes"
import type { ChannelValidatorMap } from "./channel-validator"
import { refineMediaStepForChannel } from "./media-caption-rules"
import {
  channelsWithMediaStepLimits,
  isMediaButtonsDropped,
  type MediaStepType,
} from "./media-step-rules"

const readButtons = (step: unknown): ButtonStepProps[] => {
  if (typeof step !== "object" || step === null || !("buttons" in step)) {
    return []
  }

  const { buttons } = step as { buttons?: unknown }
  return Array.isArray(buttons) ? (buttons as ButtonStepProps[]) : []
}

const addMediaButtonsIssue =
  (channel: ChannelType, stepType: MediaStepType) =>
  (step: unknown, ctx: z.RefinementCtx): void => {
    if (
      !isMediaButtonsDropped({
        channel,
        stepType,
        buttons: readButtons(step),
      })
    ) {
      return
    }

    ctx.addIssue({
      code: "custom",
      message: flowValidationCodes.mediaButtonsUnsupported,
      path: ["buttons"],
    })
  }

const buildMediaStepValidator = (
  schema: ZodTypeAny,
  stepType: MediaStepType,
): ChannelValidatorMap =>
  Object.assign(
    { [channelTypes.enum.omnichannel]: schema },
    ...channelsWithMediaStepLimits(stepType).map((channel) => ({
      [channel]: schema.superRefine(addMediaButtonsIssue(channel, stepType)),
    })),
  )

/**
 * Image, video and audio steps carry the optional `caption` / `asNote` fields,
 * which every channel (omnichannel included) checks against its own policy, so
 * these get a validator per channel rather than only where buttons drop.
 */
const buildCaptionedMediaStepValidator = (
  schema: ZodTypeAny,
  stepType: MediaStepType,
): ChannelValidatorMap => {
  const limited = new Set(channelsWithMediaStepLimits(stepType))
  return Object.fromEntries(
    channelTypes.options.map((channel) => [
      channel,
      schema.superRefine((step, ctx) => {
        if (limited.has(channel)) {
          addMediaButtonsIssue(channel, stepType)(step, ctx)
        }
        refineMediaStepForChannel(channel)(step, ctx)
      }),
    ]),
  ) as ChannelValidatorMap
}

export const sendImageValidator = buildCaptionedMediaStepValidator(
  sendImageStepSchema,
  stepTypes.enum.sendImage,
)

export const sendVideoValidator = buildCaptionedMediaStepValidator(
  sendVideoStepSchema,
  stepTypes.enum.sendVideo,
)

export const sendAudioValidator = buildCaptionedMediaStepValidator(
  sendAudioStepSchema,
  stepTypes.enum.sendAudio,
)

export const sendFileValidator = buildMediaStepValidator(
  sendFileStepSchema,
  stepTypes.enum.sendFile,
)

export const sendGifValidator = buildMediaStepValidator(
  sendGifStepSchema,
  stepTypes.enum.sendGif,
)
