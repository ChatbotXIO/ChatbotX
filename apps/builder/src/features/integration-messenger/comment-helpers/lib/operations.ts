import {
  facebookPageHelperAccountService,
  resolveTenantSettings,
} from "@chatbotx.io/business"
import type { FacebookPageHelperSettings } from "@chatbotx.io/database/repositories"
import { commentHelperConnectPath } from "./paths"

/**
 * The comment helper account operations, shared by the public API and the
 * Messenger channel tab so both behave the same.
 */
export const commentHelperOperations = {
  get: (input: { workspaceId: string; channelId: string }) =>
    facebookPageHelperAccountService.getOverview(input),

  /**
   * The link a workspace super admin opens to log a helper account in. The
   * host is the tenant's app URL, so a white-label workspace gets its own
   * domain. Refused up front when the page is already full (unless it is a
   * reconnect).
   */
  async getConnectLink(input: {
    workspaceId: string
    channelId: string
    reconnect: boolean
  }): Promise<{ url: string }> {
    await facebookPageHelperAccountService.assertCanStartConnect(input)
    const { appUrl } = await resolveTenantSettings({
      workspaceId: input.workspaceId,
    })
    const url = new URL(
      commentHelperConnectPath(input.workspaceId, input.channelId),
      appUrl,
    )
    if (input.reconnect) {
      url.searchParams.set("reconnect", "1")
    }
    return { url: url.toString() }
  },

  updateSettings: (input: {
    workspaceId: string
    channelId: string
    patch: Partial<FacebookPageHelperSettings>
  }) => facebookPageHelperAccountService.updateSettings(input),

  remove: (input: { workspaceId: string; channelId: string; id: string }) =>
    facebookPageHelperAccountService.remove(input),
}
