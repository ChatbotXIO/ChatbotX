import { leadConnectorActionService } from "@chatbotx.io/business"
import {
  type LeadConnectorStepSchema,
  postCommentRefFromMetadata,
} from "@chatbotx.io/flow-config"
import { createBlankSafeResolver } from "@chatbotx.io/variables"
import { logger } from "../../lib/logger"
import { type ExecuteStepProps, logStepProviderError } from "./flow-utils"
import { startLeadConnectorHealthCheck } from "./lead-connector-health"
import type { ExecuteStepResult } from "./step"

const UNEXPECTED_MESSAGE = "The CRM action could not be completed"
const TAGS_NOT_ADDED_PREFIX = "The contact was saved, but tags were not added: "

const errorName = (error: unknown): string =>
  error instanceof Error ? error.name : typeof error

/**
 * Runs one CRM action for the contact. A failure is written to Error Logs and
 * returned as `error`, so the flow takes its Error output or carries on.
 *
 * The returned result carries no `errorMessage`: the flow logs step results,
 * and the CRM's text can repeat a value. Error Logs holds it instead.
 */
export async function runLeadConnectorStep(
  props: ExecuteStepProps<LeadConnectorStepSchema>,
): Promise<ExecuteStepResult> {
  const {
    conversation,
    contactInbox,
    step,
    appointmentId,
    sentByUserId,
    metadata,
  } = props
  const { workspaceId, contactId } = conversation
  const { action } = step.request

  const fail = async (
    errorMessage: string,
    statusCode: number | null,
  ): Promise<ExecuteStepResult> => {
    try {
      await logStepProviderError(
        "leadconnector",
        props,
        errorMessage,
        statusCode === null ? null : String(statusCode),
      )
    } catch (error) {
      logger.error(
        { workspaceId, contactId, action, errorName: errorName(error) },
        "Failed to write the LeadConnector failure to Error Logs",
      )
    }
    return { status: "error", result: null }
  }

  try {
    const postComment = postCommentRefFromMetadata(metadata)
    const resolveText = createBlankSafeResolver({
      contactId,
      contactInbox,
      conversation,
      sentByUserId,
      ...(appointmentId ? { appointmentId } : {}),
      ...(postComment ? { postComment } : {}),
    })

    const result = await leadConnectorActionService.run({
      workspaceId,
      request: step.request,
      keysToRemove: step.keysToRemove,
      resolveText,
    })

    if (result.statusCode === 401) {
      startLeadConnectorHealthCheck(workspaceId)
    }

    const failed = result.status === "failed"
    const tagsNotAdded = result.partial === "tagsNotAdded"

    // A saved contact's id must not be lost when only its tags failed.
    if (!failed || tagsNotAdded) {
      try {
        await leadConnectorActionService.saveMapping({
          workspaceId,
          contactId,
          body: result.body,
          mapping: step.mapping,
          resolveText,
        })
      } catch (error) {
        // The CRM result still decides the state. Only the name: the error can
        // repeat the value being saved.
        logger.error(
          { workspaceId, contactId, action, errorName: errorName(error) },
          "Failed to save the LeadConnector response",
        )
      }
    }

    if (!failed) {
      return { status: "success", result: null }
    }

    const reason = result.errorMessage ?? UNEXPECTED_MESSAGE
    return await fail(
      tagsNotAdded ? `${TAGS_NOT_ADDED_PREFIX}${reason}` : reason,
      result.statusCode,
    )
  } catch (error) {
    logger.error(
      { workspaceId, contactId, action, errorName: errorName(error) },
      "LeadConnector step failed unexpectedly",
    )
    return await fail(UNEXPECTED_MESSAGE, null)
  }
}
