import { getIdFromParams } from "@chatbotx.io/utils"
import { notFound } from "next/navigation"
import { DestinationsView } from "@/features/conversions/components/destinations-view"
import { getWhatsappConnectData } from "@/features/conversions/queries/whatsapp-connect-data"
import { requireConversionsReadAccess } from "@/lib/auth/require-workspace-permission"

export default async function ConversionsDestinationsPage(props: {
  params: Promise<{ workspaceId: string }>
}) {
  const workspaceId = getIdFromParams(await props.params, "workspaceId")
  if (!workspaceId) {
    notFound()
  }
  // A soft navigation renders only this segment, so the layout's check is not enough.
  await requireConversionsReadAccess(workspaceId)

  return (
    <DestinationsView whatsapp={await getWhatsappConnectData(workspaceId)} />
  )
}
