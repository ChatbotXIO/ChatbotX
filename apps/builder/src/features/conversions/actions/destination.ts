"use server"

import { capiDatasetIdSchema } from "@chatbotx.io/business/meta-conversions/dataset-id"
import { metaCapiEventChannelSchema } from "@chatbotx.io/database/schema"
import { zodBigintAsString } from "@chatbotx.io/utils"
import { z } from "zod"
import { saveCapiDataset } from "@/features/meta-conversions/lib/capi-operations"
import { startBulkMetaCapiOAuth } from "@/features/meta-conversions/lib/start-bulk-capi-oauth"
import { assertWorkspaceSuperAdmin } from "@/lib/auth/assert-workspace-super-admin"
import { workspaceActionClient } from "@/lib/safe-action"
import { bulkCapiConnectRequest } from "../schema/destination"

/**
 * "Use a different dataset ID" in a destination's technical details: the browser
 * twin of `{channel}Channels.setCapiDataset` with a `datasetId`. The dataset is
 * validated with Meta using the destination's token before it is stored.
 * Super admin only, like every change of where events are delivered.
 */
export const setConversionDestinationDatasetAction = workspaceActionClient
  .bindArgsSchemas([zodBigintAsString(), zodBigintAsString()])
  .inputSchema(
    z.object({
      channel: metaCapiEventChannelSchema,
      datasetId: capiDatasetIdSchema,
    }),
  )
  .action(
    async ({
      bindArgsParsedInputs: [workspaceId, integrationId],
      parsedInput,
    }) => {
      await assertWorkspaceSuperAdmin(workspaceId)
      await saveCapiDataset({
        channel: parsedInput.channel,
        workspaceId,
        integrationId,
        datasetId: parsedInput.datasetId,
      })
      return { success: true as const }
    },
  )

/**
 * "Connect N Messenger Pages" / "Connect N Instagram accounts": one Facebook
 * confirmation for several destinations of one channel. The browser step of the
 * OAuth flow (its callback is exempt from the public API): it stores the chosen
 * ids server-side and redirects; the ids never travel in a URL. Super admin only.
 */
export const startBulkCapiConnectAction = workspaceActionClient
  .bindArgsSchemas([zodBigintAsString()])
  .inputSchema(bulkCapiConnectRequest)
  .action(({ parsedInput, ctx }) =>
    startBulkMetaCapiOAuth({
      workspace: ctx.workspace,
      userId: ctx.user.id,
      selections: parsedInput.selections,
    }),
  )
