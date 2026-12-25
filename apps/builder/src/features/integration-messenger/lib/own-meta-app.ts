import "server-only"

import {
  platformCredentialService,
  resolveCredentialOwnerIdForWorkspace,
} from "@chatbotx.io/business"
import type { WorkspaceModel } from "@chatbotx.io/database/types"
import { DEFAULT_API_VERSION } from "@chatbotx.io/integration-messenger"
import { isCloud } from "@/env"
import {
  buildCredentialWebhookUrl,
  resolveTenantProviderOrigin,
} from "@/lib/provider-origin"
import type { OwnMetaAppResource } from "../schema/system-user"

/**
 * The account owner's own Meta app, for Pages connected with a System User
 * token whose token was issued to that app instead of the ChatbotX one. It is
 * the owner's credential, not the workspace's: only the workspace owner (never
 * another member, nor a support session) may read or change it, and only on the
 * cloud edition (self-hosted installs configure their Meta app in the platform
 * credentials). It has no App Secret (see `saveOwnMetaApp`).
 *
 * Deliberately not gated behind `canUseOwnCredentials`: bringing your own Meta
 * app for System User tokens is open to every cloud workspace owner, unlike a
 * reseller's own Login credentials.
 */
type OwnMetaAppWorkspace = Pick<WorkspaceModel, "id" | "ownerId" | "tenantId">

/** Whether this person may add an own Meta app: the workspace owner, on the cloud edition. */
export const canManageOwnMetaApp = (input: {
  workspace: OwnMetaAppWorkspace
  userId: string
}): boolean => isCloud() && input.workspace.ownerId === input.userId

/**
 * The saved app with the two values the owner types into Meta's Webhooks
 * settings. The webhook is credential-scoped (`/c/<credentialId>`) on the
 * owner's own origin. The app has no secret, so the route accepts unsigned
 * POSTs and only delivers to the owner's Pages of this app.
 */
const toOwnMetaAppResource = async (
  workspace: OwnMetaAppWorkspace,
): Promise<OwnMetaAppResource | null> => {
  const ownerId = workspace.ownerId
  const app = await platformCredentialService.findOwnerAppSummary({ ownerId })
  if (!app) {
    return null
  }
  return {
    appId: app.appId,
    verifyToken: app.verifyToken,
    webhookUrl: buildCredentialWebhookUrl({
      credentialId: app.credentialId,
      // The route is credential-scoped even for a reseller: this app is never
      // the tenant's own Messenger credential.
      hasActiveTenant: false,
      // The origin of the workspace's tenant (a white-label customer sees their
      // reseller's domain), the same owner OAuth connects use.
      origin: await resolveTenantProviderOrigin(
        await resolveCredentialOwnerIdForWorkspace(workspace.id, workspace),
      ),
      // The webhook route is the Messenger one; the credential type is
      // resolved from the credential id in the path.
      type: "messenger",
    }),
  }
}

/**
 * What the builder shows of the own Meta app: the saved app, or `null` for a
 * self-hosted install or a member who is not the owner (an ordinary answer, so
 * the UI can hide the choice; the token check only adds an app for the owner).
 */
export const getOwnMetaApp = async (input: {
  workspace: OwnMetaAppWorkspace
  userId: string
}): Promise<{ app: OwnMetaAppResource | null }> => ({
  app: canManageOwnMetaApp(input)
    ? await toOwnMetaAppResource(input.workspace)
    : null,
})

/**
 * Adds the token's Meta app as the owner's own, by its id alone (like WhatsApp's
 * manual connect: no App Secret, so its webhook signatures are not verified).
 * Refused with `metaOwnAppInUse` when another app is held by Pages. `false`
 * when ChatbotX already holds that app as the workspace's Messenger app:
 * nothing is saved and the Page keeps binding to that credential.
 */
export const saveOwnMetaApp = async (input: {
  workspace: OwnMetaAppWorkspace
  appId: string
}): Promise<boolean> =>
  // Callers check `canManageOwnMetaApp` first.
  (await platformCredentialService.saveOwnerApp({
    ownerId: input.workspace.ownerId,
    credentialOwnerId: await resolveCredentialOwnerIdForWorkspace(
      input.workspace.id,
      input.workspace,
    ),
    credentialType: "messenger",
    appId: input.appId,
    defaultVersion: DEFAULT_API_VERSION,
  })) !== null
