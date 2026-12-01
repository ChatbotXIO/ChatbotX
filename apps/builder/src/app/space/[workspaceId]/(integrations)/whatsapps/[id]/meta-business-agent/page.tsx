import { notFound } from "next/navigation"
import { findIntegrationWhatsapp } from "@/features/integration-whatsapp/queries"
import { MetaBusinessAgentPanel } from "@/features/meta-business-agent/components/meta-business-agent-panel"
import { formatDisplayPhone } from "@/features/meta-business-agent/lib/format-display-phone"
import { buildMetaLinks } from "@/features/meta-business-agent/lib/meta-links"
import { withWorkspaceIdAndIdSchema } from "@/features/workspaces/schema/resource"
import { resolveMemberGuardedWorkspace } from "@/lib/auth/require-workspace-permission"

export default async function WhatsappMetaBusinessAgentPage(props: {
  params: Promise<{ workspaceId: string; id: string }>
}) {
  // The layout above already requires membership; the page needs `canManage`
  // to disable the controls for members (the API enforces it as well).
  const { canManage } = await resolveMemberGuardedWorkspace(props.params)
  const { data } = withWorkspaceIdAndIdSchema.safeParse(await props.params)
  if (!data) {
    return notFound()
  }

  // `[id]` is the IntegrationWhatsapp id; the agent API is addressed by inbox.
  // Only plain fields reach the client: the encrypted `auth` stays here.
  const integrationWhatsapp = await findIntegrationWhatsapp({
    workspaceId: data.workspaceId,
    id: data.id,
  })

  return (
    <MetaBusinessAgentPanel
      canManage={canManage}
      inboxId={integrationWhatsapp.inboxId}
      integrationWhatsappId={integrationWhatsapp.id}
      links={buildMetaLinks({
        businessId: integrationWhatsapp.businessId,
        wabaId: integrationWhatsapp.wabaId,
      })}
      phoneNumber={formatDisplayPhone(integrationWhatsapp.displayPhoneNumber)}
      workspaceId={data.workspaceId}
    />
  )
}
