import {
  type OptOutSmsStepSchema,
  optOutSmsStepDefaultFn,
  optOutSmsStepSchema,
} from "@chatbotx.io/flow-config"
import type { StepDefinition } from "../definition"
import OptOutSmsStepEditor from "./editor"
import OptOutSmsStepViewer from "./viewer"

export const optOutSmsStep: StepDefinition<OptOutSmsStepSchema> = {
  editor: OptOutSmsStepEditor,
  viewer: OptOutSmsStepViewer,
  validator: optOutSmsStepSchema,
  defaultFn: optOutSmsStepDefaultFn,
}
