import { platformCredentialService } from "@chatbotx.io/business"
import {
  availableInstagramLoginTypes,
  type InstagramLoginType,
} from "@chatbotx.io/integration-instagram/apis/login-type"
import { getIdFromParams } from "@chatbotx.io/utils"
import { notFound } from "next/navigation"
import { InstagramLoginTypesProvider } from "@/features/integration-instagram/components/instagram-login-types"
import { ConnectView } from "@/features/social-accounts/components/connect-view"
import { creatableInboxNetworks } from "@/features/social-accounts/lib/creatable-networks"
import { connectableSocialProviders } from "@/features/social-accounts/lib/social-account-operations"
import { resolvePostsPageContext } from "@/features/social-posts/lib/posts-page-context"
import { hasWorkspacePermission } from "@/lib/auth/permission-routes"
import { resolveChannelPolicy } from "@/lib/workspace/resolve-visible-channels"

/** The Instagram logins the credential this workspace connects with offers. */
const instagramLoginTypesFor = async (
  workspaceId: string,
): Promise<InstagramLoginType[]> => {
  const policy = await resolveChannelPolicy(workspaceId)
  if (!policy) {
    return []
  }
  const credential = await platformCredentialService.resolveForOwner({
    ownerId: policy.ownerId,
    type: "instagram",
  })
  return credential ? availableInstagramLoginTypes(credential.config) : []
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
    <InstagramLoginTypesProvider
      loginTypes={await instagramLoginTypesFor(workspaceId)}
    >
      <ConnectView
        canManage={hasWorkspacePermission(permissions, "superAdmin")}
        connectableProviders={await connectableSocialProviders(workspaceId)}
        creatableProviders={await creatableInboxNetworks(workspaceId)}
        readOnly={readOnly}
        workspaceId={workspaceId}
      />
    </InstagramLoginTypesProvider>
  )
}
