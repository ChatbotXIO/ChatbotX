import { buttonTypes } from "../../steps/button"
import { stepTypes } from "../../steps/step-action"
import { defineChannelFlowPolicy } from "./define"
// Zalo OA text payloads are capped at 2,000 characters.

export const zaloFlowPolicy = defineChannelFlowPolicy({
  limits: {
    buttonCount: 3,
    cardButtonCount: 3,
    buttonLabel: 20,
    text: 2000,
  },
  textFormatting: null,
  // The builder does not offer node quick replies on this channel.
  quickReplies: false,
  nativeButtonTypes: [buttonTypes.enum.callPhoneNumber],
  supported: [
    stepTypes.enum.sendText,
    stepTypes.enum.sendImage,
    stepTypes.enum.sendMultipleImages,
    stepTypes.enum.sendGif,
    stepTypes.enum.sendFile,
  ],
  noButtons: [stepTypes.enum.sendFile],
})
