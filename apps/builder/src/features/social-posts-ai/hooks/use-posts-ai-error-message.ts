import { useTranslations } from "next-intl"
import { useAiErrorMessage } from "@/features/social-posts/hooks/use-ai-assist-labels"

/** The AI connection itself is broken: trying again cannot help, it has to be reconnected. */
export const AI_RECONNECT_CODE = "aiNeedsReconfiguration"

/** Codes whose usual message names an integration, a model or a provider. */
const TECHNICAL_CODES = new Set([
  "aiEmptyOutput",
  "aiProviderError",
  "aiTimeout",
])

/**
 * What the seller reads when an AI call of the Posts page or composer fails:
 * the shared messages, with the technical ones said in plain words.
 */
export const usePostsAiErrorMessage = (): ((code: string) => string) => {
  const t = useTranslations()
  const base = useAiErrorMessage()
  const cannotWrite = t("socialPostsAi.errors.cannotWrite")
  const broken = t("socialPostsAi.errors.brokenAi")
  return (code) => {
    if (code === AI_RECONNECT_CODE) {
      return broken
    }
    return TECHNICAL_CODES.has(code) ? cannotWrite : base(code)
  }
}
