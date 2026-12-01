import { ChatbotXException } from "@chatbotx.io/business/errors"
import { getTranslations } from "next-intl/server"

const messageKeyByCode = {
  aiApiKeyInvalid: "errors.aiApiKeyInvalid",
  aiApiKeyRequired: "platformAiProviders.errors.apiKeyRequired",
  aiPlatformUnavailable: "platformAiProviders.errors.gateDisabled",
  aiPlatformPolicyInvalid: "platformAiProviders.modelPolicy.errors.invalid",
  aiPlatformRequiredModelMissing:
    "platformAiProviders.modelPolicy.errors.requiredModel",
} as const

type KnownCode = keyof typeof messageKeyByCode

const isKnownCode = (code: string): code is KnownCode =>
  code in messageKeyByCode

/** ICU values for a message: the error's `data`, when it is a plain object. */
const messageParams = (data: unknown): Record<string, string> =>
  data && typeof data === "object"
    ? Object.fromEntries(
        Object.entries(data).flatMap(([key, value]) =>
          typeof value === "string" ? [[key, value]] : [],
        ),
      )
    : {}

/** Re-throws a known service error with a localized message. */
export const rethrowLocalized = async (error: unknown): Promise<never> => {
  if (error instanceof ChatbotXException && isKnownCode(error.code)) {
    const t = await getTranslations()
    const localized = new ChatbotXException(
      t(messageKeyByCode[error.code], messageParams(error.data)),
      error.code,
      error.httpStatusCode,
    )
    localized.data = error.data
    throw localized
  }
  throw error
}
