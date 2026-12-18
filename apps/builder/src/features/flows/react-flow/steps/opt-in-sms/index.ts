import {
  type OptInSmsStepSchema,
  optInSmsStepDefaultFn,
  optInSmsStepSchema,
} from "@chatbotx.io/flow-config"
import type { StepDefinition } from "../definition"
import OptInSmsStepEditor from "./editor"
import OptInSmsStepViewer from "./viewer"

export const optInSmsStep: StepDefinition<OptInSmsStepSchema> = {
  editor: OptInSmsStepEditor,
  viewer: OptInSmsStepViewer,
  validator: optInSmsStepSchema,
  defaultFn: optInSmsStepDefaultFn,
}
