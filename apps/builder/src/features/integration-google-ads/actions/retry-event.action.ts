"use server"

import { googleAdsConversionService } from "@chatbotx.io/business"
import { workspaceIdrequestParams } from "@/features/common/schema"
import { googleAdsActionClient } from "../lib/action-clients"
import { googleAdsException } from "../lib/google-ads-exception"
import { retryGoogleAdsEventRequest } from "../schema/actions"

export const retryGoogleAdsEventAction = googleAdsActionClient
  .bindArgsSchemas(workspaceIdrequestParams)
  .inputSchema(retryGoogleAdsEventRequest)
  .action(
    async ({
      bindArgsParsedInputs: [workspaceId],
      parsedInput: { eventId },
    }) => {
      const result = await googleAdsConversionService.retry({
        id: eventId,
        workspaceId,
      })
      if (result.status === "notRetryable") {
        throw await googleAdsException("notRetryable", 409)
      }
    },
  )
