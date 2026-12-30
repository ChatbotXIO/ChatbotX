import {
  type LeadConnectorStepSchema,
  leadConnectorStepDefaultFn,
  leadConnectorStepSchema,
} from "@chatbotx.io/flow-config"
import type { StepDefinition } from "../definition"
import LeadConnectorStepEditor from "./editor"
import LeadConnectorStepViewer from "./viewer"

export const leadConnectorStep: StepDefinition<LeadConnectorStepSchema> = {
  editor: LeadConnectorStepEditor,
  viewer: LeadConnectorStepViewer,
  validator: leadConnectorStepSchema,
  defaultFn: leadConnectorStepDefaultFn,
}
