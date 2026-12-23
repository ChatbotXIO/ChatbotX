import { stepTypes } from "../../steps/step-action"
import { defineChannelFlowPolicy } from "./define"
// A personal TikTok account sends what a person can send in TikTok Web DMs:
// text and photos. There are no buttons or quick replies, so the steps that
// could carry them are `noButtons` (publish rejects a button instead of
// dropping it silently); every other content step is unsupported. A flow text
// is capped at 640 characters, like Zalo personal's message card.

export const tiktokPersonalFlowPolicy = defineChannelFlowPolicy({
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
  supported: [stepTypes.enum.sendMultipleImages],
  noButtons: [stepTypes.enum.sendText, stepTypes.enum.sendImage],
})
