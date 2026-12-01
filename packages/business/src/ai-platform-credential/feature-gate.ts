import { ChatbotXException } from "../errors"
import { isPlatformAiProvidersEnabled } from "./gate"
import type { AiPlatformUnavailableReason } from "./types"

export { isPlatformAiProvidersEnabled } from "./gate"

export const aiPlatformUnavailableException = (
  reason: AiPlatformUnavailableReason,
): ChatbotXException => {
  const error = new ChatbotXException(
    "The platform AI key for this provider is unavailable",
    "aiPlatformUnavailable",
    409,
  )
  error.data = { reason }
  return error
}

/** Central guard for every platform write/opt-in while the gate is off. */
export const assertPlatformAiProvidersEnabled = (): void => {
  if (!isPlatformAiProvidersEnabled()) {
    throw aiPlatformUnavailableException("notConfigured")
  }
}
