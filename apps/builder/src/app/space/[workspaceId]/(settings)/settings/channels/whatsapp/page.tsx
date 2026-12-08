import { platformCredentialService } from "@chatbotx.io/business"
import { getIdFromParams } from "@chatbotx.io/utils"
import { notFound } from "next/navigation"
import { loadWhatsappSessionResult } from "@/features/integration-whatsapp/libs/session-result"
import { listIntegrationWhatsapps } from "@/features/integration-whatsapp/queries"
import { whatsappReconnectResultSchema } from "@/features/integration-whatsapp/schema"
import { WhatsappManage } from "@/features/integration-whatsapp/whatsapp-manage"
import { requireVisibleChannel } from "@/lib/workspace/require-visible-channel"
import { resolveChannelCreatable } from "@/lib/workspace/resolve-channel-creatable"

export default async function SettingChannelWhatsappPage(props: {
  params: Promise<{ workspaceId: string }>
  searchParams: Promise<{ connectSession?: string; connectError?: string }>
}) {
  const workspaceId = getIdFromParams(await props.params, "workspaceId")
  if (!workspaceId) {
    return notFound()
  }

  const searchParams = await props.searchParams
  const initialReconnectResult = await loadWhatsappSessionResult({
    sessionId: searchParams.connectSession,
    startError: searchParams.connectError,
    workspaceId,
    purpose: "whatsapp_reconnect",
    schema: whatsappReconnectResultSchema,
  })
  const policy = await requireVisibleChannel(workspaceId, "whatsapp")
  const credential = await platformCredentialService.resolveForOwner({
    ownerId: policy.ownerId,
    type: "whatsapp",
  })

  const hasWhatsappSettings = Boolean(credential?.publicConfig.clientId)

  const promises = Promise.all([
    listIntegrationWhatsapps({
      workspaceId,
    }),
  ])
  const canCreate = await resolveChannelCreatable(workspaceId, "whatsapp")

  return (
    <WhatsappManage
      canCreate={canCreate}
      initialReconnectResult={initialReconnectResult}
      isEnabled={hasWhatsappSettings}
      promises={promises}
      settings={credential?.publicConfig ?? null}
      workspaceId={workspaceId}
    />
  )
}
