import "server-only"
import { connectLinkService } from "@chatbotx.io/business/connect-link"
import type { IntegrationType } from "@chatbotx.io/database/partials"
import type { WorkspaceModel } from "@chatbotx.io/database/types"
import { resolveOwnerForWorkspace } from "@/lib/platform-credential-owner"
import { assertConnectLinkProvider } from "./assert-link-provider"
import { buildConnectLinkUrl } from "./connect-link-url"
import { toConnectLinkResource } from "./to-resource"

type Issuer = {
  issuerUserId: string | null
  issuerTokenId: string | null
  issuerCredentialId: string | null
}

/**
 * The one place a connect link is issued, so the public API and Settings →
 * Channels can never disagree on validation (AGENTS.md invariant 23). Callers
 * authorize the actor and pass their attribution; the URL and callback secret
 * come back once.
 */
export const issueConnectLink = async (input: {
  workspace: Pick<WorkspaceModel, "id" | "ownerId" | "tenantId">
  provider: IntegrationType
  reconnectConnectionId?: string
  expiresInDays?: number
  callbackUrl?: string
  issuer: Issuer
}) => {
  const ownerId = await resolveOwnerForWorkspace(
    input.workspace as WorkspaceModel,
  )
  await assertConnectLinkProvider({
    workspaceId: input.workspace.id,
    provider: input.provider,
    ownerId,
    reconnectConnectionId: input.reconnectConnectionId,
  })
  const { link, token, callbackSecret } = await connectLinkService.create({
    workspaceId: input.workspace.id,
    provider: input.provider,
    reconnectConnectionId: input.reconnectConnectionId,
    expiresInDays: input.expiresInDays,
    callbackUrl: input.callbackUrl,
    ...input.issuer,
  })
  return {
    ...toConnectLinkResource(link),
    url: await buildConnectLinkUrl({ token, ownerId }),
    callbackSecret,
  }
}
