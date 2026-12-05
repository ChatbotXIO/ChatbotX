import { sendFlowStep, sendMessage } from "./deliver"
import { receiveMessage } from "./receive"

export const messageHandlers = {
  receiveMessage,
  sendMessage,
  sendFlowStep,
}
