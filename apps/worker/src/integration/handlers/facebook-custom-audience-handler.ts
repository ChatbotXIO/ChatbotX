import {
  buildFacebookAdsContext,
  contactService,
  messengerIntegrationService,
  withTokenInvalidation,
  workspaceService,
} from "@chatbotx.io/business"
import type { FacebookCustomAudienceSchema } from "@chatbotx.io/flow-config"
import { integration as integrationFacebookAds } from "@chatbotx.io/integration-facebook-ads"
import { normalizeError } from "universal-error-normalizer"
import { logger } from "../../lib/logger"
import type { ExecuteStepProps } from "./flow"
import { logStepProviderError } from "./flow-utils"

// Fire-and-forget: the step never branches, so a failure is logged and the flow
// continues to the next step (implicit success). See the "log and continue"
// decision for the Facebook Custom Audience action.
export const handleFacebookCustomAudience = async (
  props: ExecuteStepProps<FacebookCustomAudienceSchema>,
): Promise<void> => {
  const { conversation, contactInbox, step } = props
  const workspaceId = conversation.workspaceId
  const logContext = {
    workspaceId,
    conversationId: conversation.id,
    stepId: step.id,
    customAudienceId: step.customAudienceId,
    operation: step.operation,
  }

  try {
    const [ctx, contact, workspace] = await Promise.all([
      buildFacebookAdsContext(workspaceId),
      contactService.findByIdOrFail({
        workspaceId,
        id: conversation.contactId,
      }),
      workspaceService.findById({ id: workspaceId }),
    ])

    // Messenger identity is only available (and only needed) for normal
    // custom audiences; marketing-message audiences match on hashed PII.
    let psid: string | null = null
    let pageId: string | null = null
    if (contactInbox.channel === "messenger") {
      psid = contactInbox.sourceId
      const messengerIntegration = await messengerIntegrationService
        .findByInboxId(contactInbox.inboxId)
        .catch(() => null)
      pageId = messengerIntegration?.pageId ?? null
    }

    await withTokenInvalidation(ctx, () =>
      integrationFacebookAds.runAction("syncAudienceUser", {
        ctx,
        props: {
          customAudienceId: step.customAudienceId,
          operation: step.operation,
          psid,
          pageId,
          fallbackCountry: workspace.targetCountry,
          contact: {
            email: contact.email,
            phoneNumber: contact.phoneNumber,
            firstName: contact.firstName,
            lastName: contact.lastName,
            country: contact.country,
          },
        },
      }),
    )
  } catch (error) {
    logger.error(
      { ...logContext, err: normalizeError(error) },
      "Facebook custom audience step failed",
    )
    await logStepProviderError("facebook-ads", props, error)
  }
}
