"use client"

import {
  hasMediaCaption,
  resolveMediaCaptionLimit,
  stepTypes,
  supportsMediaNote,
} from "@chatbotx.io/flow-config"
import { SwitchField } from "@chatbotx.io/ui/components/form/switch-field"
import { useTranslations } from "next-intl"
import { useFormContext, useWatch } from "react-hook-form"
import { ChannelFormattedText } from "@/components/channel-formatted-text"
import { TiptapEditorField } from "@/components/tiptap/tiptap-editor-field"
import { resolveFlowValidationCodeKey } from "../../flow-validation-message"

type MediaStepOptionProps = {
  parentName: string
}

/**
 * The caption field would print a validation code raw, since the rule's code
 * is its message; a code is shown as its translated text.
 */
const MediaFieldError = ({ name }: { name: string }) => {
  const t = useTranslations()
  const { formState, getFieldState } = useFormContext()
  const message = getFieldState(name, formState).error?.message
  if (!message) {
    return null
  }
  const key = resolveFlowValidationCodeKey(message)
  return (
    <p className="text-destructive text-sm" role="alert">
      {key ? t(key) : message}
    </p>
  )
}

/**
 * Optional caption on an image or video step, shown for a channel that sends
 * captions (its policy declares `limits.caption`). A caption already set is
 * still shown on another channel, so the author can see and remove what
 * blocks publishing.
 */
export const MediaCaptionField = ({ parentName }: MediaStepOptionProps) => {
  const t = useTranslations()
  const channel = useWatch({ name: "beforeStep.channel" })
  const caption = useWatch({ name: `${parentName}.caption` })
  const stepType = useWatch({ name: `${parentName}.stepType` })
  const asNote = useWatch({ name: `${parentName}.asNote` })
  const limit = resolveMediaCaptionLimit(channel)

  if (limit === undefined && !hasMediaCaption(caption)) {
    return null
  }

  const isVideoNote = stepType === stepTypes.enum.sendVideo && asNote === true

  return (
    <div className="flex flex-col gap-1 pt-2 focus-within:pb-8">
      <TiptapEditorField
        channel={channel}
        hideMessage
        includeBotFieldVariables
        includeCouponVariables
        includePipelineVariables
        includePostCommentVariables
        label={t("flows.media.captionLabel")}
        maxLength={limit}
        name={`${parentName}.caption`}
        required={false}
        textFormatting
      />
      {isVideoNote && (
        <p className="text-muted-foreground text-xs">
          {t("flows.media.videoNoteCaptionHint")}
        </p>
      )}
      <MediaFieldError name={`${parentName}.caption`} />
    </div>
  )
}

/**
 * "Send as voice message" on an audio step, "Send as round video message" on
 * a video step, shown for a channel that lists the step in `mediaNotes`. A
 * switch already on is still shown elsewhere so it can be turned off.
 */
export const MediaNoteSwitch = ({ parentName }: MediaStepOptionProps) => {
  const t = useTranslations()
  const channel = useWatch({ name: "beforeStep.channel" })
  const stepType = useWatch({ name: `${parentName}.stepType` })
  const asNote = useWatch({ name: `${parentName}.asNote` })

  if (!(supportsMediaNote(channel, stepType) || asNote === true)) {
    return null
  }

  const isVideo = stepType === stepTypes.enum.sendVideo

  return (
    <div className="flex flex-col gap-1 pt-2">
      <SwitchField
        description={t(
          isVideo ? "flows.media.videoNoteHint" : "flows.media.voiceNoteHint",
        )}
        label={t(
          isVideo
            ? "flows.media.sendAsVideoNote"
            : "flows.media.sendAsVoiceNote",
        )}
        name={`${parentName}.asNote`}
      />
    </div>
  )
}

/** The caption and note marker on a media step's canvas card. */
export const MediaStepOptionsPreview = (props: {
  caption?: string
  asNote?: boolean
  stepType: string
  /** The node's channel; decides which formatting the caption preview shows. */
  channel?: string
}) => {
  const t = useTranslations()
  const { caption, asNote, stepType, channel } = props
  return (
    <>
      {asNote && (
        <p className="px-4 pb-2 text-muted-foreground text-xs">
          {t(
            stepType === stepTypes.enum.sendVideo
              ? "flows.media.videoNote"
              : "flows.media.voiceNote",
          )}
        </p>
      )}
      {hasMediaCaption(caption) && (
        <p className="wrap-anywhere whitespace-pre-line bg-gray-200 px-4 py-2 dark:bg-neutral-600">
          <ChannelFormattedText channel={channel} text={caption ?? ""} />
        </p>
      )}
    </>
  )
}
