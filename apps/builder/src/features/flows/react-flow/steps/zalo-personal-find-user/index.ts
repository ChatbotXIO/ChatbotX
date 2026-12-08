import {
  type ZaloPersonalFindUserStepSchema,
  zaloPersonalFindUserStepDefaultFn,
  zaloPersonalFindUserStepSchema,
} from "@chatbotx.io/flow-config"
import type { StepDefinition } from "../definition"
import ZaloPersonalFindUserEditor from "./editor"
import ZaloPersonalFindUserViewer from "./viewer"

export const zaloPersonalFindUserStep: StepDefinition<ZaloPersonalFindUserStepSchema> =
  {
    editor: ZaloPersonalFindUserEditor,
    viewer: ZaloPersonalFindUserViewer,
    validator: zaloPersonalFindUserStepSchema,
    defaultFn: zaloPersonalFindUserStepDefaultFn,
  }
