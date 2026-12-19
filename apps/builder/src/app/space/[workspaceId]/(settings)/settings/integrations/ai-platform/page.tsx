import { getIdFromParams } from "@chatbotx.io/utils"
import { notFound } from "next/navigation"
import { AiPlatformIntegrationCard } from "@/features/ai-platform/components/ai-platform-integration-card"
import { getAiPlatformStatusFor } from "@/features/ai-platform/lib/workspace-status"

export default async function SettingIntegrationAiPlatformPage(props: {
  params: Promise<{ workspaceId: string }>
}) {
  const workspaceId = getIdFromParams(await props.params, "workspaceId")
  if (!workspaceId) {
    return notFound()
  }
  const status = await getAiPlatformStatusFor(workspaceId)
  // Hidden entirely until the workspace's platform sets it up.
  if (!status.available) {
    return notFound()
  }
  return <AiPlatformIntegrationCard status={status} workspaceId={workspaceId} />
}
