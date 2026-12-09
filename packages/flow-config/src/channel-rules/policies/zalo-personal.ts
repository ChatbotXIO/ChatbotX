import { stepTypes } from "../../steps/step-action"
import { defineChannelFlowPolicy } from "./define"
// A personal Zalo account sends what a person can send: text, photos and
// files. There are no buttons or quick replies, so every step that could carry
// them is `noButtons` (publish rejects a button instead of dropping it
// silently). A flow text is capped at 640 characters, the product's limit for
// the Zalo personal message card. Video and audio go out as files (Zalo Web's
// video message needs a thumbnail, its voice message a Zalo-hosted file).

export const zaloPersonalFlowPolicy = defineChannelFlowPolicy({
  limits: {
    buttonCount: 0,
    cardButtonCount: 0,
    buttonLabel: 20,
    text: 640,
  },
  textFormatting: null,
  // The builder does not offer node quick replies on this channel.
  quickReplies: false,
  // The Inbox booking link goes out in the text, as there is no URL button.
  linkButtonsInText: true,
  supported: [stepTypes.enum.sendMultipleImages, stepTypes.enum.sendGif],
  noButtons: [
    stepTypes.enum.sendText,
    stepTypes.enum.sendImage,
    stepTypes.enum.sendFile,
    stepTypes.enum.sendVideo,
    stepTypes.enum.sendAudio,
  ],
})
