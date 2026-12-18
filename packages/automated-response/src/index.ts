import { enqueueFlowAction } from "./enqueue-flow-action"
import { enqueueHandoffReentry } from "./enqueue-handoff-reentry"
import { enqueueMessage } from "./enqueue-message"
import {
  claimQueuedMessagesForReply,
  processPendingMessages,
} from "./process-messages"
import { automatedResponseService as utils } from "./utils"

export const automatedResponseService = {
  ...utils,
  enqueue: enqueueMessage,
  enqueueFlowAction,
  enqueueHandoffReentry,
  claimQueuedMessagesForReply,
  process: processPendingMessages,
}

export { isKeywordMediaFileType } from "./keyword-match"
export type { AutomatedResponseProcessResult } from "./process-messages"
export { replyByOutboundAutomatedResponse } from "./process-outbound-message"
