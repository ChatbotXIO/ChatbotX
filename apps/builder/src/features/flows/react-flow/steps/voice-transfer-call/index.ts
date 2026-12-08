import {
  type VoiceTransferCallStepSchema,
  voiceTransferCallStepDefaultFn,
  voiceTransferCallStepSchema,
} from "@chatbotx.io/flow-config"
import type { StepDefinition } from "../definition"
import VoiceTransferCallStepEditor from "./editor"
import VoiceTransferCallStepViewer from "./viewer"

export const voiceTransferCallStep: StepDefinition<VoiceTransferCallStepSchema> =
  {
    editor: VoiceTransferCallStepEditor,
    viewer: VoiceTransferCallStepViewer,
    validator: voiceTransferCallStepSchema,
    defaultFn: voiceTransferCallStepDefaultFn,
  }
