import { receiveMessage } from "./receive"
import { sendFlowStep, sendMessage } from "./send"
import { handleMessageStatus } from "./status"

export const messageHandlers = {
  receiveMessage,
  sendMessage,
  sendFlowStep,
  handleMessageStatus,
}
