import {
  type VoiceHangUpStepSchema,
  voiceHangUpStepDefaultFn,
  voiceHangUpStepSchema,
} from "@chatbotx.io/flow-config"
import type { StepDefinition } from "../definition"
import VoiceHangUpStepEditor from "./editor"
import VoiceHangUpStepViewer from "./viewer"

export const voiceHangUpStep: StepDefinition<VoiceHangUpStepSchema> = {
  editor: VoiceHangUpStepEditor,
  viewer: VoiceHangUpStepViewer,
  validator: voiceHangUpStepSchema,
  defaultFn: voiceHangUpStepDefaultFn,
}
