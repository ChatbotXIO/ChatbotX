import "server-only"

import {
  type AiPlatformErrorReason,
  isAiPlatformError,
} from "@chatbotx.io/business/ai-platform"
import { ChatbotXException } from "@chatbotx.io/business/errors"
import { getTranslations } from "next-intl/server"

const messageKeyByReason = {
  notConfigured: "aiPlatform.errors.notConfigured",
  disabled: "aiPlatform.errors.notConfigured",
  workspaceDisabled: "aiPlatform.errors.notConfigured",
  credentialUnreadable: "aiPlatform.errors.credentialUnreadable",
  creditsExhausted: "aiPlatform.errors.creditsExhausted",
  callReplayed: "aiPlatform.errors.callReplayed",
  platformBusy: "aiPlatform.errors.platformBusy",
  requestTooLarge: "aiPlatform.errors.requestTooLarge",
  capabilityUnavailable: "aiPlatform.errors.capabilityUnavailable",
  modelNotInCatalog: "aiPlatform.errors.modelNotInCatalog",
  modelInUse: "aiPlatform.errors.modelInUse",
  noChatModel: "aiPlatform.errors.noChatModel",
  configurationChanged: "aiPlatform.errors.configurationChanged",
  keyNotFound: "aiPlatform.errors.keyNotFound",
  tenantNotFound: "aiPlatform.errors.tenantNotFound",
} as const satisfies Record<AiPlatformErrorReason, string>

/**
 * Runs an AI Platform admin operation; a refusal of the service
 * (`AiPlatformError`) reaches the screen as a translated 400 message.
 */
export const runAiPlatformAction = async <T>(
  operation: () => Promise<T>,
): Promise<T> => {
  try {
    return await operation()
  } catch (error) {
    if (isAiPlatformError(error)) {
      const t = await getTranslations()
      throw new ChatbotXException(
        t(messageKeyByReason[error.reason]),
        error.reason,
        400,
      )
    }
    throw error
  }
}
