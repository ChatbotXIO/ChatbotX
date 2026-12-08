import { TEXT_FORMATTING_DESCRIPTION } from "@chatbotx.io/utils/text-formatting"
import { z } from "zod"
import { countMessageCharacters } from "../channel-rules/characters"
import { SEND_CAPTION_MAX } from "../channel-rules/media-caption-rules"
import { flowValidationCodes } from "../validation-codes"

/**
 * Optional caption on a `sendImage` / `sendVideo` step. The schema caps at the
 * widest channel limit; the channel's own limit, and whether it can carry a
 * caption at all, are checked at publish (`refineMediaStepForChannel`).
 * Counted with `countMessageCharacters` for the same reason as `sendText`.
 */
export const mediaCaptionSchema = z
  .string()
  .refine(
    (value) => countMessageCharacters(value) <= SEND_CAPTION_MAX,
    flowValidationCodes.mediaCaptionTooLongForChannel,
  )
  .optional()
  .describe(
    `Optional caption sent on the media message itself. May include \`{{variable}}\` placeholders. Only channels whose capabilities declare \`limits.caption\` accept it (Telegram: 1024 characters). ${TEXT_FORMATTING_DESCRIPTION}`,
  )

/**
 * Send the audio as a voice message, or the video as a round video message.
 * Only channels that list the step in `mediaNotes` accept it (Telegram).
 */
export const mediaAsNoteSchema = z
  .boolean()
  .optional()
  .describe(
    "Send as a note: a voice message for sendAudio, a round video message for sendVideo. Only channels whose capabilities list the step in `mediaNotes` accept it (Telegram). A round video message carries no caption, so a caption is sent as a separate text message right after it.",
  )
