import {
  type ZaloPersonalFriendRequestStepSchema,
  zaloPersonalFriendRequestStepDefaultFn,
  zaloPersonalFriendRequestStepSchema,
} from "@chatbotx.io/flow-config"
import type { StepDefinition } from "../definition"
import ZaloPersonalFriendRequestEditor from "./editor"
import ZaloPersonalFriendRequestViewer from "./viewer"

export const zaloPersonalFriendRequestStep: StepDefinition<ZaloPersonalFriendRequestStepSchema> =
  {
    editor: ZaloPersonalFriendRequestEditor,
    viewer: ZaloPersonalFriendRequestViewer,
    validator: zaloPersonalFriendRequestStepSchema,
    defaultFn: zaloPersonalFriendRequestStepDefaultFn,
  }
