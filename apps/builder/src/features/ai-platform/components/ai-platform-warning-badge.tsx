"use client"

import type { PlatformAiCapability } from "@chatbotx.io/business/ai-platform/client"
import { Badge } from "@chatbotx.io/ui/components/ui/badge"
import { TriangleAlertIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useAiPlatformStatus } from "../hooks/use-ai-platform-status"

type Warning =
  | "workspaceDisabled"
  | "notAvailable"
  | "capabilityUnavailable"
  | "modelNotEnabled"

const warningKeys = {
  agent: {
    workspaceDisabled: "aiPlatform.agent.warnings.workspaceDisabled",
    notAvailable: "aiPlatform.agent.warnings.notAvailable",
    capabilityUnavailable: "aiPlatform.agent.warnings.capabilityUnavailable",
    modelNotEnabled: "aiPlatform.agent.warnings.modelNotEnabled",
  },
  flow: {
    workspaceDisabled: "aiPlatform.flow.warnings.workspaceDisabled",
    notAvailable: "aiPlatform.flow.warnings.notAvailable",
    capabilityUnavailable: "aiPlatform.flow.warnings.capabilityUnavailable",
    modelNotEnabled: "aiPlatform.flow.warnings.modelNotEnabled",
  },
} as const satisfies Record<"agent" | "flow", Record<Warning, string>>

/**
 * Why a saved AI Platform step will not run as set, or `null`:
 * - the workspace turned the AI Platform off / its platform no longer offers it;
 * - the active provider cannot do what the step needs (reading images with
 *   DeepSeek): the step fails without calling the provider or charging;
 * - the step's model is no longer enabled: the default model is used.
 */
type AiPlatformWarningProps = {
  status:
    | {
        enabled: boolean
        available: boolean
        defaultModels: Partial<Record<PlatformAiCapability, string>>
        models: { model: string; capabilities: PlatformAiCapability[] }[]
      }
    | undefined
  capability: PlatformAiCapability
  model: string | undefined
}

export const aiPlatformStepWarning = (
  props: AiPlatformWarningProps,
): Warning | null => {
  const { status, capability } = props
  if (!status) {
    return null
  }
  if (!status.available) {
    return "notAvailable"
  }
  if (!status.enabled) {
    return "workspaceDisabled"
  }
  if (!status.defaultModels[capability]) {
    return "capabilityUnavailable"
  }
  const model = props.model?.trim()
  if (
    model &&
    !status.models.some(
      (entry) =>
        entry.model === model && entry.capabilities.includes(capability),
    )
  ) {
    return "modelNotEnabled"
  }
  return null
}

/** Warning badge shown on an AI Platform step (viewer and editor). */
export function AiPlatformWarningBadge({
  capability,
  model,
}: {
  capability: PlatformAiCapability
  model?: string
}) {
  const { data: status } = useAiPlatformStatus()
  return (
    <AiPlatformWarning
      capability={capability}
      context="flow"
      model={model}
      status={status}
    />
  )
}

export function AiPlatformWarning({
  context,
  ...props
}: AiPlatformWarningProps & { context: "flow" | "agent" }) {
  const t = useTranslations()
  const warning = aiPlatformStepWarning(props)
  if (!warning) {
    return null
  }
  return (
    <Badge
      className="gap-1 whitespace-normal border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-200"
      variant="outline"
    >
      <TriangleAlertIcon className="size-3 shrink-0" />
      {t(warningKeys[context][warning])}
    </Badge>
  )
}
