import { integrationWhatsappService } from "@chatbotx.io/business"
import { resolveIntegrationCapiConnection } from "@chatbotx.io/business/meta-conversions/connection-state"
import { notFound } from "next/navigation"
import { CapiSettingsSummary } from "@/features/meta-conversions/components/capi-settings-summary"
import { withWorkspaceIdAndIdSchema } from "@/features/workspaces/schema/resource"

export default async function WhatsappAdsPage(props: {
  params: Promise<{ workspaceId: string; id: string }>
}) {
  const { data } = withWorkspaceIdAndIdSchema.safeParse(await props.params)
  if (!data) {
    return notFound()
  }

  const { workspaceId, id } = data
  const integrationWhatsapp =
    await integrationWhatsappService.findByIdForWorkspace({ id, workspaceId })
  if (!integrationWhatsapp) {
    return notFound()
  }

  // The connection comes from what the integration stores — never from asking
  // Meta — and only plain fields reach the client: the encrypted token stays here.
  return (
    <CapiSettingsSummary
      channel="whatsapp"
      connection={resolveIntegrationCapiConnection(
        "whatsapp",
        integrationWhatsapp,
      )}
      integration={{
        id: integrationWhatsapp.id,
        inboxId: integrationWhatsapp.inboxId,
      }}
      workspaceId={workspaceId}
    />
  )
}
