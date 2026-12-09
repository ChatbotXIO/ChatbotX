import { getIdFromParams } from "@chatbotx.io/utils"
import { notFound } from "next/navigation"
import { DestinationsView } from "@/features/conversions/components/destinations-view"
import { getWhatsappConnectData } from "@/features/conversions/queries/whatsapp-connect-data"
import { loadWhatsappSessionResult } from "@/features/integration-whatsapp/libs/session-result"
import { whatsappCapiResultSchema } from "@/features/integration-whatsapp/schema"
import { requireConversionsReadAccess } from "@/lib/auth/require-workspace-permission"

export default async function ConversionsDestinationsPage(props: {
  params: Promise<{ workspaceId: string }>
  searchParams: Promise<{ connectSession?: string; connectError?: string }>
}) {
  const workspaceId = getIdFromParams(await props.params, "workspaceId")
  if (!workspaceId) {
    notFound()
  }
  // A soft navigation renders only this segment, so the layout's check is not enough.
  await requireConversionsReadAccess(workspaceId)

  const searchParams = await props.searchParams
  const whatsappCapiResult = await loadWhatsappSessionResult({
    sessionId: searchParams.connectSession,
    startError: searchParams.connectError,
    workspaceId,
    purpose: "capi",
    schema: whatsappCapiResultSchema,
  })
  return (
    <DestinationsView
      whatsapp={await getWhatsappConnectData(workspaceId)}
      whatsappCapiResult={whatsappCapiResult}
    />
  )
}
