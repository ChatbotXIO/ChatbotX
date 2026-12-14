import {
  type SendTiktokEventSchema,
  sendTiktokEventDefaultFn,
  sendTiktokEventSchema,
} from "@chatbotx.io/flow-config"
import type { StepDefinition } from "../definition"
import { SendTiktokEventEditor } from "./editor"
import SendTiktokEventViewer from "./viewer"

export const sendTiktokEventStep: StepDefinition<SendTiktokEventSchema> = {
  editor: SendTiktokEventEditor,
  viewer: SendTiktokEventViewer,
  validator: sendTiktokEventSchema,
  defaultFn: sendTiktokEventDefaultFn,
}
