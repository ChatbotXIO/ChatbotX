import { ORPCError } from "@orpc/client"
import { useTranslations } from "next-intl"
import type { z } from "zod"
import type { generatePostTextFields } from "@/features/social-posts-ai/schema"

export type AiTone = NonNullable<z.infer<typeof generatePostTextFields>["tone"]>

export const AI_TONES: readonly AiTone[] = [
  "friendly",
  "professional",
  "casual",
  "playful",
  "formal",
  "persuasive",
  "inspiring",
]

/** Static keys, so the i18n guard checks each one exists in every locale source. */
export const useAiToneLabels = (): Record<AiTone, string> => {
  const t = useTranslations()
  return {
    casual: t("composer.aiTones.casual"),
    formal: t("composer.aiTones.formal"),
    friendly: t("composer.aiTones.friendly"),
    inspiring: t("composer.aiTones.inspiring"),
    persuasive: t("composer.aiTones.persuasive"),
    playful: t("composer.aiTones.playful"),
    professional: t("composer.aiTones.professional"),
  }
}

/** The oRPC error code of a failed call, or "" for any other error. */
export const errorCodeOf = (error: unknown): string =>
  error instanceof ORPCError ? error.code : ""

/** The message for an error code the AI call answers with; any other code reads as a generic failure. */
export const useAiErrorMessage = (): ((code: string) => string) => {
  const t = useTranslations()
  const messages: Record<string, string> = {
    aiEmptyOutput: t("composer.aiErrors.provider"),
    aiNeedsReconfiguration: t("composer.aiErrors.needsReconfiguration"),
    aiNotConnected: t("composer.aiErrors.notConnected"),
    aiProviderError: t("composer.aiErrors.provider"),
    aiDailyLimitReached: t("composer.aiErrors.dailyLimit"),
    aiRateLimited: t("composer.aiErrors.rateLimited"),
    aiRequestInProgress: t("composer.aiErrors.inProgress"),
    aiTimeout: t("composer.aiErrors.timeout"),
    workspaceBlocked: t("composer.aiErrors.blocked"),
    trialExpired: t("composer.aiErrors.blocked"),
  }
  const generic = t("composer.aiErrors.generic")
  return (code) => messages[code] ?? generic
}
