"use client"

import type { PlatformAiCapability } from "@chatbotx.io/business/ai-platform/client"
import { useMemo } from "react"
import { useAiPlatformStatus } from "@/features/ai-platform/hooks/use-ai-platform-status"
import type { MenuAiPlatform } from "../nodes/types"

/**
 * The AI Platform as the step menus need it, or `null` when the workspace has
 * not turned it on or its tenant does not offer it. `capabilities` = what the
 * active provider can do with an enabled model (a step needing anything else
 * is left out of the menu).
 */
export const useMenuAiPlatform = (): MenuAiPlatform => {
  const { data: status } = useAiPlatformStatus()
  return useMemo(() => {
    if (!(status?.enabled && status.available && status.provider)) {
      return null
    }
    return {
      provider: status.provider,
      capabilities: Object.keys(status.defaultModels) as PlatformAiCapability[],
    }
  }, [status])
}
