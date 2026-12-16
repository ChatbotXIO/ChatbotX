import { useTranslations } from "next-intl"
import { useAiErrorMessage } from "@/features/social-posts/hooks/use-ai-assist-labels"

const AI_BROKEN_CODE = "aiNeedsReconfiguration"
/** No AI is connected (any more). */
export const AI_NOT_CONNECTED_CODE = "aiNotConnected"

/** Trying again cannot help: the AI has to be connected, or connected again, first. */
export const needsAiConnection = (code: string): boolean =>
  code === AI_BROKEN_CODE || code === AI_NOT_CONNECTED_CODE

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
    if (code === AI_BROKEN_CODE) {
      return broken
    }
    return TECHNICAL_CODES.has(code) ? cannotWrite : base(code)
  }
}
