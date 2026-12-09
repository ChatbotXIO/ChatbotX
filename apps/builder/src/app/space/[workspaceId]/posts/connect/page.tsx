import { platformCredentialService } from "@chatbotx.io/business"
import { getIdFromParams } from "@chatbotx.io/utils"
import { notFound } from "next/navigation"
import { InstagramUnifiedLoginProvider } from "@/features/integration-instagram/components/instagram-login-mode"
import { ConnectView } from "@/features/social-accounts/components/connect-view"
import { creatableInboxNetworks } from "@/features/social-accounts/lib/creatable-networks"
import { connectableSocialProviders } from "@/features/social-accounts/lib/social-account-operations"
import { resolvePostsPageContext } from "@/features/social-posts/lib/posts-page-context"
import { hasWorkspacePermission } from "@/lib/auth/permission-routes"
import { resolveChannelPolicy } from "@/lib/workspace/resolve-visible-channels"

/** Whether the Instagram credential this workspace connects with uses Meta Unified Login. */
const usesInstagramUnifiedLogin = async (
  workspaceId: string,
): Promise<boolean> => {
  const policy = await resolveChannelPolicy(workspaceId)
  if (!policy) {
    return false
  }
  const credential = await platformCredentialService.resolveForOwner({
    ownerId: policy.ownerId,
    type: "instagram",
  })
  return Boolean(credential?.publicConfig?.unifiedLoginConfigId)
}

export default async function ConnectPage(props: {
  params: Promise<{ workspaceId: string }>
}) {
  const workspaceId = getIdFromParams(await props.params, "workspaceId")
  if (!workspaceId) {
    return notFound()
  }

  const { permissions, readOnly } = await resolvePostsPageContext(workspaceId)

  return (
    <InstagramUnifiedLoginProvider
      unifiedLogin={await usesInstagramUnifiedLogin(workspaceId)}
    >
      <ConnectView
        canManage={hasWorkspacePermission(permissions, "superAdmin")}
        connectableProviders={await connectableSocialProviders(workspaceId)}
        creatableProviders={await creatableInboxNetworks(workspaceId)}
        readOnly={readOnly}
        workspaceId={workspaceId}
      />
    </InstagramUnifiedLoginProvider>
  )
}
