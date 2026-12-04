import { buttonTypes } from "../../steps/button"
import { stepTypes } from "../../steps/step-action"
import { defineChannelFlowPolicy } from "./define"
// Telegram Bot API messages are capped at 4,096 characters and media captions
// at 1,024. An inline keyboard takes up to 100 buttons; 10 keeps a message
// usable on a phone. Audio can go out as a voice message (`sendVoice`) and
// video as a round video message (`sendVideoNote`). A button label may be 64
// characters, against 20 on Meta channels; the label is never put in
// `callback_data` (64 bytes), which carries only the button id.

export const telegramFlowPolicy = defineChannelFlowPolicy({
  limits: {
    buttonCount: 10,
    cardButtonCount: 3,
    buttonLabel: 64,
    text: 4096,
    caption: 1024,
  },
  textFormatting: {
    delivery: "converted",
    styles: [
      "bold",
      "italic",
      "strikethrough",
      "inlineCode",
      "monospace",
      "quote",
    ],
    nestsStyles: true,
    removedStyles: [],
  },
  mediaNotes: [stepTypes.enum.sendAudio, stepTypes.enum.sendVideo],
  nativeButtonTypes: [buttonTypes.enum.copyText],
  supported: [
    stepTypes.enum.sendText,
    stepTypes.enum.sendImage,
    stepTypes.enum.sendVideo,
    stepTypes.enum.sendMultipleImages,
    stepTypes.enum.sendAudio,
    stepTypes.enum.sendFile,
    stepTypes.enum.sendGif,
    stepTypes.enum.sendQuickReply,
    stepTypes.enum.sendCarousel,
  ],
})
