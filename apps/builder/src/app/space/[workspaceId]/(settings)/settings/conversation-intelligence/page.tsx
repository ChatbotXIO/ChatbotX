import { IntelligenceSettingsPage } from "@/features/conversation-intelligence/components/settings-form"

export default async function ConversationIntelligencePage({
  params,
}: {
  params: Promise<{ workspaceId: string }>
}) {
  const { workspaceId } = await params
  return <IntelligenceSettingsPage workspaceId={workspaceId} />
}
