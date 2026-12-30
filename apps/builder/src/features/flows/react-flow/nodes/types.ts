import type { ListInboxesResponse } from "@chatbotx.io/business"
import type { PlatformAiCapability } from "@chatbotx.io/business/ai-platform/client"
import type {
  ChooseChannelStepSchema,
  StepType,
} from "@chatbotx.io/flow-config"
import type { QueryStatus } from "@tanstack/react-query"
import type { LucideIcon } from "lucide-react"
import type { useTranslations } from "next-intl"
import type { LeadConnectorStatus } from "@/features/integration-lead-connector/schema"
import type { FlowMessengerTemplateResource } from "@/features/integration-messenger/message-templates/schema/resource"
import type { WhatsappFlowResource } from "@/features/integration-whatsapp/flows/schema/resource"
import type { FlowTemplateResource } from "@/features/integration-whatsapp/message-templates/schema/resource"

export type MenuItem = {
  label: string
  icon: LucideIcon | React.FC<{ className?: string; fill?: string }>
  stepType: StepType | null
  children?: MenuItem[]
  // biome-ignore lint/suspicious/noExplicitAny: save additional props for onAdd
  props?: Record<string, any>
}

export type TranslationFn = ReturnType<typeof useTranslations>

export type FlowTemplateMenuData = {
  waTemplates?: FlowTemplateResource[]
  messengerTemplates?: FlowMessengerTemplateResource[]
}

export type FlowMenuData = {
  waFlows?: WhatsappFlowResource[]
}

/**
 * The AI Platform as the step menu needs it: set only when the workspace has
 * turned it on and its tenant offers it (`provider` = the active provider,
 * `capabilities` = what it can do with an enabled model).
 */
export type MenuAiPlatform = {
  provider: string
  capabilities: readonly PlatformAiCapability[]
} | null

export type MenuData = {
  inboxes: ListInboxesResponse["data"]
  inboxesStatus: QueryStatus
  templates: FlowTemplateMenuData
  flows: FlowMenuData
  beforeStep: ChooseChannelStepSchema
  aiPlatform?: MenuAiPlatform
  leadConnector?: LeadConnectorStatus
}
