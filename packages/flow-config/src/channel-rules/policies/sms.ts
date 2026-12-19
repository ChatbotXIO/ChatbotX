import { stepTypes } from "../../steps/step-action"
import { defineChannelFlowPolicy } from "./define"

// SMS is plain text only: a text carries no buttons or quick replies (a button
// would arrive as a dead end), and text goes out as typed. Media (MMS) stays
// unsupported until it is verified end to end. Twilio concatenates up to 1600
// characters into one message, which is the text limit.
export const smsFlowPolicy = defineChannelFlowPolicy({
  limits: {
    buttonCount: 0,
    cardButtonCount: 0,
    buttonLabel: 20,
    text: 1600,
    quickReplyCount: 0,
  },
  quickReplies: false,
  textFormatting: null,
  noButtons: [stepTypes.enum.sendText],
})
