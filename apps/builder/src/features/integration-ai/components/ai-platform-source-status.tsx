"use client"

import type { AiPlatformUnavailableReason } from "@chatbotx.io/business/ai-platform-credential"
import { Badge } from "@chatbotx.io/ui/components/ui/badge"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@chatbotx.io/ui/components/ui/tooltip"
import { useTranslations } from "next-intl"
import type { AiProviderPathParam } from "@/features/integrations/schema/ai-provider"
import { useAiPlatformProvider } from "./ai-credential-source-fields"

const reasonKeyByReason = {
  // A deleted key and a switched-off key read the same to a workspace.
  notConfigured: "integrations.platformSource.reason.disabled",
  disabled: "integrations.platformSource.reason.disabled",
  workspaceDeleting: "integrations.platformSource.reason.workspaceDeleting",
  credentialUnreadable:
    "integrations.platformSource.reason.credentialUnreadable",
} as const satisfies Record<AiPlatformUnavailableReason, string>

const isPlatformManaged = (auth: unknown): boolean =>
  typeof auth === "object" &&
  auth !== null &&
  (auth as { authType?: unknown }).authType === "platformManaged"

/**
 * "Platform key" badge for a connected AI provider that runs on the platform
 * key: soft green while the key can answer, soft red with the reason on hover when it
 * cannot. Renders nothing for an own key.
 */
export function AiPlatformSourceStatus({
  provider,
  auth,
}: {
  provider: AiProviderPathParam
  auth: unknown
}) {
  const t = useTranslations()
  const platform = useAiPlatformProvider(provider)
  if (!isPlatformManaged(auth)) {
    return null
  }
  const reason = platform && !platform.available ? platform.reason : undefined
  if (!reason) {
    return (
      <Badge className="border-transparent bg-green-500/15 text-green-700 dark:text-green-400">
        {t("integrations.platformSource.badge")}
      </Badge>
    )
  }
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Badge className="cursor-help border-transparent bg-destructive/10 text-destructive">
            {t("integrations.platformSource.badge")}
          </Badge>
        }
      />
      <TooltipContent className="max-w-xs">
        {t(reasonKeyByReason[reason])}
      </TooltipContent>
    </Tooltip>
  )
}
