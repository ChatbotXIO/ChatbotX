import { stepTypes } from "../../steps/step-action"
import { defineChannelFlowPolicy } from "./define"

// Voice is spoken, so there are no buttons and no media. `sendText` is read
// aloud (`noButtons`), and quick replies are the only interactive control: they
// become a keypad menu the caller answers with DTMF 1-9 only (speech never
// selects one, and the digits are not read out), which caps them at nine.
// Every other channel-delivered step stays unsupported.
export const voiceFlowPolicy = defineChannelFlowPolicy({
  limits: {
    buttonCount: 0,
    cardButtonCount: 0,
    buttonLabel: 20,
    text: 1000,
    quickReplyCount: 9,
  },
  // Spoken aloud, so text is sent as typed.
  textFormatting: null,
  supported: [stepTypes.enum.sendQuickReply],
  noButtons: [stepTypes.enum.sendText],
})
