import {
  AI_PLATFORM_CREDITS_EXHAUSTED_CODE,
  type AIFileCreateErrorReason,
  AIFileCreateException,
} from "@chatbotx.io/business"
import { ChatbotXException } from "@chatbotx.io/business/errors"
import { AI_FILE_MAX_UPLOAD_BYTES } from "@chatbotx.io/sdk"
import { formatBytes } from "@chatbotx.io/ui/lib/number-format"
import { getTranslations } from "next-intl/server"

const createErrorKey = {
  invalidUrl: "aiFiles.create.errors.invalidUrl",
  urlNotAllowed: "aiFiles.create.errors.urlNotAllowed",
  googleFileNotPublic: "aiFiles.create.errors.googleFileNotPublic",
  googlePublishedNotSupported:
    "aiFiles.create.errors.googlePublishedNotSupported",
  unsupportedFileType: "aiFiles.create.errors.unsupportedFileType",
  fileTooLarge: "aiFiles.create.errors.fileTooLarge",
  downloadTimedOut: "aiFiles.create.errors.downloadTimedOut",
  downloadFailed: "aiFiles.create.errors.downloadFailed",
  tooManyRedirects: "aiFiles.create.errors.tooManyRedirects",
  invalidRedirect: "aiFiles.create.errors.invalidRedirect",
  uploadPathNotAllowed: "aiFiles.create.errors.uploadPathNotAllowed",
} as const satisfies Record<AIFileCreateErrorReason, string>

/**
 * A translated copy of the refusals every AI file call that embeds shares
 * (create, reindex, search): no embedding provider, or AI Platform out of
 * credits; same code and status. `undefined` for any other error. Server-only.
 */
export async function toAIFileEmbeddingActionError(
  error: unknown,
): Promise<ChatbotXException | undefined> {
  if (!(error instanceof ChatbotXException)) {
    return
  }
  if (error.code === "noEmbeddingProvider") {
    const t = await getTranslations()
    return new ChatbotXException(
      t("aiFiles.noEmbeddingProvider"),
      error.code,
      error.httpStatusCode,
    )
  }
  if (error.code === AI_PLATFORM_CREDITS_EXHAUSTED_CODE) {
    const t = await getTranslations()
    return new ChatbotXException(
      t("aiFiles.creditsExhausted"),
      error.code,
      error.httpStatusCode,
    )
  }
  return
}

/**
 * What a create server action throws for an `aiFileService.create` failure:
 * a translated copy of a missing embedding provider or a known create refusal
 * (same code and status), otherwise the error unchanged. Server-only.
 */
export async function toAIFileCreateActionError(
  error: unknown,
): Promise<unknown> {
  if (!(error instanceof ChatbotXException)) {
    return error
  }
  const embeddingError = await toAIFileEmbeddingActionError(error)
  if (embeddingError) {
    return embeddingError
  }
  if (!(error instanceof AIFileCreateException)) {
    return error
  }
  const t = await getTranslations()
  // Runtime guard: a reason this build has no key for keeps its English message.
  const key = createErrorKey[error.reason] as string | undefined
  if (!key) {
    return error
  }
  const message =
    error.reason === "fileTooLarge"
      ? t(key, {
          maxSize: formatBytes(error.maxBytes ?? AI_FILE_MAX_UPLOAD_BYTES, 0),
        })
      : t(key)
  return new ChatbotXException(message, error.code, error.httpStatusCode)
}
