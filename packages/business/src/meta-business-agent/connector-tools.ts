import { loadMutableConnector, withConnectorsLock } from "./connectors"
import type { TOOL_TEST_OUTCOMES } from "./constants"
import {
  isMetaBusinessAgentFailure,
  isMetaBusinessAgentFailureCode,
  metaBusinessAgentConnectorManagedException,
  metaBusinessAgentNameTakenException,
} from "./errors"
import {
  deleteIfPresent,
  findExistingCreate,
  writeOnce,
} from "./knowledge-write"
import {
  callMeta,
  callMetaRedacted,
  type MetaBusinessAgentRequest,
  requireTarget,
} from "./runtime"
import { type DiagnosticText, truncateDiagnostic } from "./schema"
import type { MetaBusinessAgentTarget } from "./target"
import {
  decodeTool,
  encodeToolInput,
  fillToolTestInput,
  isSameToolDefinition,
  type Tool,
  type ToolInput,
  type ToolPatch,
  type ToolTestInput,
  validateToolInput,
} from "./tool-codec"

// --------------------------------------------------------------------- Tools

const listTools = async (
  request: MetaBusinessAgentRequest,
  connectorId: string,
): Promise<Tool[]> => {
  const target = await requireTarget(request)
  return await callMeta("read", async () =>
    (await request.gateway.listConnectorTools(target, connectorId)).map(
      decodeTool,
    ),
  )
}

const getTool = async (
  request: MetaBusinessAgentRequest,
  connectorId: string,
  toolId: string,
): Promise<Tool> => {
  const target = await requireTarget(request)
  return await callMeta("read", async () =>
    decodeTool(
      await request.gateway.getConnectorTool(target, connectorId, toolId),
    ),
  )
}

/**
 * The connection a tool change is for. Besides the store's own connection, an
 * MCP connection's tools are Meta's discovery results: ChatbotX policy keeps them
 * read-only.
 */
const loadEditableToolConnector = async (
  request: MetaBusinessAgentRequest,
  target: MetaBusinessAgentTarget,
  connectorId: string,
): Promise<void> => {
  const connector = await loadMutableConnector(request, target, connectorId)
  if (connector.connector_protocol === "MCP") {
    throw metaBusinessAgentConnectorManagedException()
  }
}

/** Retry-safe: a tool with the same name and definition is the result; the same name with another one is `nameTaken`. */
const createTool = async (
  request: MetaBusinessAgentRequest,
  connectorId: string,
  input: ToolInput,
): Promise<Tool> => {
  validateToolInput(input)
  return await withConnectorsLock(request, async (target) => {
    await loadEditableToolConnector(request, target, connectorId)
    const list = async () =>
      (await request.gateway.listConnectorTools(target, connectorId)).map(
        decodeTool,
      )
    return await callMetaRedacted("write", async () => {
      const sameName = (await list()).filter((tool) => tool.name === input.name)
      if (sameName.length > 0) {
        const existing = findExistingCreate(sameName, (tool) =>
          isSameToolDefinition(tool, input),
        )
        if (!existing) {
          throw metaBusinessAgentNameTakenException()
        }
        return existing
      }
      try {
        return await writeOnce(
          async () =>
            decodeTool(
              await request.gateway.createConnectorTool(
                target,
                connectorId,
                encodeToolInput(input),
              ),
            ),
          list,
          (tool) => isSameToolDefinition(tool, input),
        )
      } catch (error) {
        if (isMetaBusinessAgentFailureCode(error, "alreadyExists")) {
          throw metaBusinessAgentNameTakenException()
        }
        throw error
      }
    })
  })
}

/**
 * Read, merge, PUT. The required fields (`user_auth_required` included) are
 * always sent; the advanced fields are sent again as stored unless the patch carries a new value.
 */
const updateTool = async (
  request: MetaBusinessAgentRequest,
  connectorId: string,
  toolId: string,
  patch: ToolPatch,
): Promise<Tool> =>
  withConnectorsLock(request, async (target) => {
    await loadEditableToolConnector(request, target, connectorId)
    const current = decodeTool(
      await callMeta("read", () =>
        request.gateway.getConnectorTool(target, connectorId, toolId),
      ),
    )
    const merged: ToolInput = {
      name: patch.name ?? current.name,
      description: patch.description ?? current.description,
      request: patch.request ?? current.request,
      requiresUserAuth: patch.requiresUserAuth ?? current.requiresUserAuth,
      // Meta's PUT is not known to keep an omitted field, so the stored values are sent again.
      transformationSpec:
        patch.transformationSpec ?? current.transformationSpec ?? undefined,
      userAuthAction:
        patch.userAuthAction ?? current.userAuthAction ?? undefined,
    }
    validateToolInput(merged)
    return await callMetaRedacted("write", () =>
      writeOnce(
        async () =>
          decodeTool(
            await request.gateway.updateConnectorTool(
              target,
              connectorId,
              toolId,
              encodeToolInput(merged),
            ),
          ),
        async () =>
          (await request.gateway.listConnectorTools(target, connectorId))
            .map(decodeTool)
            .filter((tool) => tool.id === toolId),
        (tool) => isSameToolDefinition(tool, merged),
      ),
    )
  })

const removeTool = (
  request: MetaBusinessAgentRequest,
  connectorId: string,
  toolId: string,
): Promise<void> =>
  withConnectorsLock(request, async (target) => {
    await loadEditableToolConnector(request, target, connectorId)
    await callMetaRedacted("write", () =>
      deleteIfPresent(() =>
        request.gateway.deleteConnectorTool(target, connectorId, toolId),
      ),
    )
  })

// ------------------------------------------------------------- Tool test run

export type ToolTestOutcome = (typeof TOOL_TEST_OUTCOMES)[number]

export type ToolTestResult = {
  outcome: ToolTestOutcome
  upstreamHttpStatus: number | null
  failureMessage: string | null
  failureCode: number | null
  /** The upstream answer as text, cut at 64 KB. Never cached or persisted. */
  body: string | null
  truncated: boolean
}

/** Meta's inner run status: 1 means the tool ran (see the upstream status), 2 an external service error. */
const RUN_CODE_RAN = 1
const RUN_CODE_EXTERNAL_ERROR = 2
const HTTP_SUCCESS_MIN = 200
const HTTP_SUCCESS_MAX = 299
const FAILURE_MESSAGE_MAX_LENGTH = 300

type ToolRun = Awaited<
  ReturnType<MetaBusinessAgentRequest["gateway"]["runConnectorTool"]>
>
/** A run whose answer never arrived (timeout, 5xx) may have run the tool: it is reported, not retried. */
type RanAttempt = { kind: "answered"; run: ToolRun }
type UnknownAttempt = { kind: "unknown" }
type RunAttempt = RanAttempt | UnknownAttempt

const UNKNOWN_TEST_RESULT: ToolTestResult = {
  outcome: "unknown",
  upstreamHttpStatus: null,
  failureMessage: null,
  failureCode: null,
  body: null,
  truncated: false,
}

const stringifyBody = (data: unknown): DiagnosticText => {
  if (data === undefined) {
    return truncateDiagnostic(null)
  }
  return truncateDiagnostic(
    typeof data === "string" ? data : JSON.stringify(data),
  )
}

/**
 * Runs one tool once and reads the real result from the inner envelope (the
 * outer status is "success" even when the upstream API failed). Never retried: a
 * timeout or an unreadable answer is `unknown`, returned as a result so the UI
 * can say "not retried". The input is validated first because Meta does not.
 */
const runToolTest = async (
  request: MetaBusinessAgentRequest,
  connectorId: string,
  toolId: string,
  input: ToolTestInput,
  spendBudget: () => Promise<void>,
): Promise<ToolTestResult> => {
  const target = await requireTarget(request)
  // Refused before a run is paid for: the store's own connection is ChatbotX's,
  // and an MCP tool's input is unknown (Meta returns no parameters for it), so
  // a test could only send an empty input.
  await loadEditableToolConnector(request, target, connectorId)
  await spendBudget()
  const tool = decodeTool(
    await callMeta("read", () =>
      request.gateway.getConnectorTool(target, connectorId, toolId),
    ),
  )
  const filled = fillToolTestInput(tool.request, input)
  const attempt = await callMetaRedacted(
    "write",
    async (): Promise<RunAttempt> => {
      try {
        return {
          kind: "answered",
          run: await request.gateway.runConnectorTool(
            target,
            connectorId,
            toolId,
            filled,
          ),
        }
      } catch (error) {
        if (isMetaBusinessAgentFailure(error) && error.outcomeUnknown) {
          return { kind: "unknown" }
        }
        throw error
      }
    },
  )
  if (attempt.kind === "unknown") {
    return UNKNOWN_TEST_RESULT
  }
  const { run } = attempt
  const outcome = request.gateway.parseToolRunOutput(run)
  if (!outcome) {
    return UNKNOWN_TEST_RESULT
  }
  if (outcome.code === RUN_CODE_EXTERNAL_ERROR) {
    return {
      ...UNKNOWN_TEST_RESULT,
      outcome: "failed",
      failureMessage: outcome.message
        ? outcome.message.slice(0, FAILURE_MESSAGE_MAX_LENGTH)
        : null,
      failureCode: outcome.failureCode,
    }
  }
  if (outcome.code !== RUN_CODE_RAN || outcome.upstreamHttpStatus === null) {
    return UNKNOWN_TEST_RESULT
  }
  const body = stringifyBody(outcome.upstreamData)
  const succeeded =
    outcome.upstreamHttpStatus >= HTTP_SUCCESS_MIN &&
    outcome.upstreamHttpStatus <= HTTP_SUCCESS_MAX
  return {
    outcome: succeeded ? "succeeded" : "failed",
    upstreamHttpStatus: outcome.upstreamHttpStatus,
    failureMessage: null,
    failureCode: null,
    body: body.text,
    truncated: body.truncated,
  }
}

/** The tools of a connection, and the test run of one tool. */
export const metaBusinessAgentConnectorToolOperations = {
  listTools,
  getTool,
  createTool,
  updateTool,
  removeTool,
  runToolTest,
}
