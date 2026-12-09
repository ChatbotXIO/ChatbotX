import { ChatbotXException } from "@chatbotx.io/business/errors"
import { FlowAuthoringException } from "@chatbotx.io/flow-config"
import { SdkException } from "@chatbotx.io/sdk"
import { DEFAULT_SERVER_ERROR_MESSAGE } from "next-safe-action"

/** An expected, client-facing failure whose own message the user may read. */
export function isClientFacingError(
  error: unknown,
): error is ChatbotXException | FlowAuthoringException | SdkException {
  return (
    error instanceof ChatbotXException ||
    error instanceof FlowAuthoringException ||
    error instanceof SdkException
  )
}

/** The message a failed action shows the user: its own for a client-facing error, otherwise the generic one. */
export function clientErrorMessage(error: unknown): string {
  return isClientFacingError(error)
    ? error.message
    : DEFAULT_SERVER_ERROR_MESSAGE
}
