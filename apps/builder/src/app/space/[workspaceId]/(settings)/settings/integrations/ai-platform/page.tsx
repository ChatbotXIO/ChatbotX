import { aiPlatformWorkspaceService } from "@chatbotx.io/business/ai-platform"
import { getIdFromParams } from "@chatbotx.io/utils"
import { notFound } from "next/navigation"
import { AiPlatformIntegrationCard } from "@/features/ai-platform/components/ai-platform-integration-card"

export default async function SettingIntegrationAiPlatformPage(props: {
  params: Promise<{ workspaceId: string }>
}) {
  const workspaceId = getIdFromParams(await props.params, "workspaceId")
  if (!workspaceId) {
    return notFound()
  }
  const status = await aiPlatformWorkspaceService.getStatus({ workspaceId })
  if (!(status.available || status.enabled)) {
    return notFound()
  }
  return (
    <AiPlatformIntegrationCard
      autoReply={status.autoReply}
      available={status.available}
      enabled={status.enabled}
      fallback={status.fallback}
      workspaceId={workspaceId}
    />
  )
}
