import { channelPostContentTypes } from "@chatbotx.io/utils/channel-post"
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
  // The OA's articles go out as their title and link in a text message.
  channelPostShare: {
    mode: "textLink",
    contentTypes: [channelPostContentTypes.enum.link],
  },
  supported: [
    stepTypes.enum.sendText,
    stepTypes.enum.sendImage,
    stepTypes.enum.sendMultipleImages,
    stepTypes.enum.sendGif,
    stepTypes.enum.sendFile,
    stepTypes.enum.sendChannelPost,
  ],
  noButtons: [stepTypes.enum.sendFile],
})
