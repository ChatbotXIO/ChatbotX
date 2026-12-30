import {
  LEAD_CONNECTOR_ACTION_SPECS,
  type LeadConnectorErrorDetails,
  type LeadConnectorRequest,
} from "@chatbotx.io/flow-config"
import { runCrmCall } from "@chatbotx.io/integration-leadconnector"
import { isActiveConnectionStatus } from "../connection/state"
import { ChatbotXException } from "../errors"
import { logger } from "../logger"
import {
  isNothingFound,
  removeResponseKeys,
  saveLeadConnectorMapping,
} from "./map-response"
import { prepareLeadConnectorCall, type ResolveText } from "./prepare-call"
import { integrationLeadConnectorService } from "./service"

export type LeadConnectorRunResult = {
  status: "success" | "nothingFound" | "failed"
  /** Null when nothing was called or the CRM could not be reached. */
  statusCode: number | null
  durationMs: number
  /** `keysToRemove` already applied. */
  body: unknown
  errorMessage?: string
  /** Set when `errorMessage` is our own text or adds ours to the CRM's. */
  errorDetails?: LeadConnectorErrorDetails
  partial?: "tagsNotAdded"
}

export type RunLeadConnectorActionInput = {
  workspaceId: string
  request: LeadConnectorRequest
  /** Comma-separated; applies to search and get actions only. */
  keysToRemove?: string
  resolveText: ResolveText
}

type FixedMessage = Required<
  Pick<LeadConnectorRunResult, "errorMessage" | "errorDetails">
>

const NOT_CONNECTED: FixedMessage = {
  errorMessage: "The CRM is not connected",
  errorDetails: { code: "notConnected" },
}
const NEEDS_RECONNECT: FixedMessage = {
  errorMessage: "The CRM connection needs reconnecting",
  errorDetails: { code: "needsReconnect" },
}
const UNEXPECTED: FixedMessage = {
  errorMessage: "The CRM action could not be completed",
  errorDetails: { code: "unexpected" },
}

const notCalled = (
  status: "nothingFound" | "failed",
  message?: FixedMessage,
): LeadConnectorRunResult => ({
  status,
  statusCode: null,
  durationMs: 0,
  body: undefined,
  ...message,
})

const knownTokenErrorMessage = (error: unknown): FixedMessage | undefined => {
  if (!(error instanceof ChatbotXException)) {
    return
  }
  if (error.code === "notFound") {
    return NOT_CONNECTED
  }
  if (error.code === "connectionInactive") {
    return NEEDS_RECONNECT
  }
}

/**
 * For any other token error: a dead refresh token marks the connection while
 * throwing the provider's own error, so the status tells.
 */
const inactiveConnectionMessage = async (
  workspaceId: string,
): Promise<FixedMessage | undefined> => {
  try {
    const connection = await integrationLeadConnectorService.findByWorkspace({
      workspaceId,
    })
    if (!connection) {
      return NOT_CONNECTED
    }
    const { connectionStatus } = connection
    if (!(connectionStatus && isActiveConnectionStatus(connectionStatus))) {
      return NEEDS_RECONNECT
    }
  } catch {
    // The token error is the one to report.
  }
}

/** The workspace's token, or why its connection cannot be used. */
const getAccess = async (workspaceId: string) => {
  try {
    const auth = await integrationLeadConnectorService.getFreshAuth({
      workspaceId,
    })
    return { accessToken: auth.tokens.accessToken }
  } catch (error) {
    const problem =
      knownTokenErrorMessage(error) ??
      (await inactiveConnectionMessage(workspaceId))
    if (problem) {
      return { problem }
    }
    throw error
  }
}

const perform = async ({
  workspaceId,
  request,
  keysToRemove,
  resolveText,
}: RunLeadConnectorActionInput): Promise<LeadConnectorRunResult> => {
  const prepared = await prepareLeadConnectorCall(request, resolveText)
  if (prepared.kind === "invalid") {
    const { errorMessage, errorDetails } = prepared
    return notCalled("failed", { errorMessage, errorDetails })
  }
  // Checked for "nothing found" too: a step without a connection fails.
  const access = await getAccess(workspaceId)
  if (access.accessToken === undefined) {
    return notCalled("failed", access.problem)
  }
  if (prepared.kind === "nothingFound") {
    return notCalled("nothingFound")
  }

  const { ok, body, ...result } = await runCrmCall(
    access.accessToken,
    prepared.call,
  )
  const { action } = request
  let status: LeadConnectorRunResult["status"] = "failed"
  if (ok) {
    status = isNothingFound(action, body) ? "nothingFound" : "success"
  }
  return {
    ...result,
    status,
    body:
      LEAD_CONNECTOR_ACTION_SPECS[action].effect === "read"
        ? removeResponseKeys(body, keysToRemove)
        : body,
  }
}

class LeadConnectorActionService {
  /**
   * Runs one CRM action. Never throws, and writes neither custom fields nor
   * Error Logs: the caller decides what to do with the result.
   */
  async run(
    input: RunLeadConnectorActionInput,
  ): Promise<LeadConnectorRunResult> {
    try {
      return await perform(input)
    } catch (error) {
      // Only the name: the message can repeat resolved values.
      logger.error(
        {
          workspaceId: input.workspaceId,
          action: input.request.action,
          errorName: error instanceof Error ? error.name : typeof error,
        },
        "LeadConnector action failed unexpectedly",
      )
      return notCalled("failed", UNEXPECTED)
    }
  }

  saveMapping = saveLeadConnectorMapping
}

export const leadConnectorActionService = new LeadConnectorActionService()
