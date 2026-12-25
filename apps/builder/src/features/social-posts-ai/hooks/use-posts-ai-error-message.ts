import { useTranslations } from "next-intl"
import { useAiErrorMessage } from "@/features/social-posts/hooks/use-ai-assist-labels"
import { aiSettingsPath, integrationsPath } from "../lib/integrations-path"

const AI_BROKEN_CODE = "aiNeedsReconfiguration"
/** The same refusal, as a background job reports it. */
const JOB_AI_BROKEN_CODE = "integrationUnavailable"
/** No AI is connected (any more). */
export const AI_NOT_CONNECTED_CODE = "aiNotConnected"

/**
 * Where a failure that trying again cannot help is fixed: no AI is connected
 * in the Posts AI settings, a refused key in Integrations. `null` for the others.
 */
export const useAiConnectLink = (
  workspaceId: string,
): ((code: string) => { href: string; label: string } | null) => {
  const t = useTranslations("socialPostsAi")
  return (code) => {
    if (code === AI_NOT_CONNECTED_CODE) {
      return {
        href: aiSettingsPath(workspaceId),
        label: t("prompt.connectAi"),
      }
    }
    if (code === AI_BROKEN_CODE || code === JOB_AI_BROKEN_CODE) {
      return {
        href: integrationsPath(workspaceId),
        label: t("errors.reconnectAi"),
      }
    }
    return null
  }
}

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
    if (code === "aiPlatformCreditsExhausted" || code === "creditsExhausted") {
      return t("aiPlatform.errors.creditsExhausted")
    }
    if (code === AI_BROKEN_CODE) {
      return broken
    }
    return TECHNICAL_CODES.has(code) ? cannotWrite : base(code)
  }
}
