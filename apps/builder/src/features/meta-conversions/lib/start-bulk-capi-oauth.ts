import { ChatbotXException } from "@chatbotx.io/business/errors"
import type { WorkspaceModel } from "@chatbotx.io/database/types"
import { mapWithConcurrency } from "@chatbotx.io/utils"
import { redirect } from "next/navigation"
import { getTranslations } from "next-intl/server"
import { conversionsDestinationPath } from "@/features/conversions/lib/destination-path"
import { assertWorkspaceSuperAdmin } from "@/lib/auth/assert-workspace-super-admin"
import { getOriginUrlFromHeader } from "@/lib/domain"
import { bulkConnectIntentStore } from "./bulk-connect-intent"
import {
  BULK_CONNECT_CONCURRENCY,
  BULK_CONNECT_MAX_INTEGRATIONS,
  type CapiOAuthChannel,
} from "./capi-connect-result"
import {
  findCapiCapableIntegration,
  integrationNotFoundErrorKey,
} from "./find-capi-integration"
import { buildCapiAuthorizeUrl } from "./start-meta-capi-oauth"

export type BulkCapiSelection = {
  channel: CapiOAuthChannel
  integrationId: string
}

/**
 * Sends a workspace admin to ONE Facebook dialog that connects several
 * integrations of one channel (Messenger Pages, or Facebook-login Instagram
 * accounts). The chosen ids are kept in a server-side intent bound to the
 * nonce cookie (`bulkConnectIntentStore`); the OAuth state names none of them
 * and no id ever appears in a URL. This is the browser step of the flow, not a
 * product operation: the OAuth redirect is exempt from the public API.
 *
 * Everything is checked up front: a mixed selection is refused (each channel
 * needs its own confirmation), duplicates collapse, and an id that is not an
 * eligible integration of this workspace refuses the whole batch.
 */
export async function startBulkMetaCapiOAuth(input: {
  workspace: WorkspaceModel
  userId: string
  selections: BulkCapiSelection[]
}): Promise<never> {
  const { workspace, userId, selections } = input
  const t = await getTranslations("metaConversions.errors")

  await assertWorkspaceSuperAdmin(workspace.id)

  const channels = new Set(selections.map(({ channel }) => channel))
  const [channel] = channels
  if (!channel || channels.size !== 1) {
    throw new ChatbotXException(t("bulkMixedChannels"))
  }
  const integrationIds = [
    ...new Set(selections.map(({ integrationId }) => integrationId)),
  ]
  if (integrationIds.length > BULK_CONNECT_MAX_INTEGRATIONS) {
    throw new ChatbotXException(
      t("bulkTooMany", { max: BULK_CONNECT_MAX_INTEGRATIONS }),
    )
  }

  const lookups = await mapWithConcurrency(
    integrationIds,
    BULK_CONNECT_CONCURRENCY,
    (id) =>
      findCapiCapableIntegration(channel, { id, workspaceId: workspace.id }),
  )
  const isEveryEligible = lookups.every(
    (lookup) => lookup.status === "fulfilled" && lookup.value,
  )
  if (!isEveryEligible) {
    throw new ChatbotXException(t(integrationNotFoundErrorKey[channel]))
  }

  const authorizeUrl = await buildCapiAuthorizeUrl({
    channel,
    workspace,
    referer: new URL(
      conversionsDestinationPath(workspace.id),
      await getOriginUrlFromHeader(),
    ).toString(),
    onNonce: (nonce) =>
      bulkConnectIntentStore.put(nonce, {
        workspaceId: workspace.id,
        userId,
        channel,
        integrationIds,
      }),
  })
  return redirect(authorizeUrl)
}
