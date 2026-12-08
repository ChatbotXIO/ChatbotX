import type { ConnectorLogs as MetaConnectorLogs } from "@chatbotx.io/integration-meta-business-agent"
import { validationException } from "../errors"
import {
  callMeta,
  type MetaBusinessAgentRequest,
  requireTarget,
} from "./runtime"
import { SECONDS_TO_MS, truncateDiagnostic } from "./schema"

// ---------------------------------------------------------------------- Logs

/** Meta keeps connector logs for a week. */
const LOGS_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000
const LOGS_MAX_LIMIT = 1000
const LOGS_MAX_TOP_N = 50
export type ConnectorLogsInput = {
  since?: Date
  until?: Date
  toolId?: string
  limit?: number
  view: "events" | "summary"
  topN?: number
  includeStats?: boolean
}

export type ConnectorLogEntry = {
  eventTime: string | null
  failureCode: string | null
  toolName: string | null
  occurrences: number | null
  lastSeen: string | null
  errorMessage: string | null
  truncated: boolean
}

export type ConnectorLogs = {
  entries: ConnectorLogEntry[]
  stats: {
    startCount: number
    successCount: number
    exceptionCount: number
    successRate: number
    averageLatencySeconds: number
    p95LatencySeconds: number
    p99LatencySeconds: number
    windowSeconds: number
  } | null
}

const toLogs = (meta: MetaConnectorLogs): ConnectorLogs => ({
  entries: meta.data.map((entry) => {
    const message = truncateDiagnostic(entry.error_message)
    return {
      eventTime: entry.event_time ?? null,
      failureCode: entry.failure_code_name ?? null,
      toolName: entry.tool_name ?? null,
      occurrences: entry.occurrences ?? null,
      lastSeen: entry.last_seen ?? null,
      errorMessage: message.text,
      truncated: message.truncated,
    }
  }),
  stats: meta.stats
    ? {
        startCount: meta.stats.start_count,
        successCount: meta.stats.success_count,
        exceptionCount: meta.stats.exception_count,
        successRate: meta.stats.success_rate,
        averageLatencySeconds: meta.stats.avg_latency_s,
        p95LatencySeconds: meta.stats.p95_latency_s,
        p99LatencySeconds: meta.stats.p99_latency_s,
        windowSeconds: meta.stats.time_window_seconds,
      }
    : null,
})

const assertLogsInput = (input: ConnectorLogsInput, now: number): void => {
  const since = input.since?.getTime()
  const until = input.until?.getTime() ?? now
  if (since !== undefined && since < now - LOGS_MAX_AGE_MS) {
    throw validationException("since", "Logs go back at most 7 days")
  }
  if (since !== undefined && since > now) {
    throw validationException("since", "The start can't be in the future")
  }
  if (since !== undefined && until - since > LOGS_MAX_AGE_MS) {
    throw validationException("until", "The range is at most 7 days")
  }
  if (since !== undefined && until < since) {
    throw validationException("until", "The end is before the start")
  }
  if (
    input.limit !== undefined &&
    !(
      Number.isInteger(input.limit) &&
      input.limit >= 1 &&
      input.limit <= LOGS_MAX_LIMIT
    )
  ) {
    throw validationException(
      "limit",
      `Use a number from 1 to ${LOGS_MAX_LIMIT}`,
    )
  }
  if (
    input.topN !== undefined &&
    !(
      Number.isInteger(input.topN) &&
      input.topN >= 1 &&
      input.topN <= LOGS_MAX_TOP_N
    )
  ) {
    throw validationException(
      "topN",
      `Use a number from 1 to ${LOGS_MAX_TOP_N}`,
    )
  }
}

/** Never cached: logs can hold customer data. */
const getConnectorLogs = async (
  request: MetaBusinessAgentRequest,
  connectorId: string,
  input: ConnectorLogsInput,
): Promise<ConnectorLogs> => {
  assertLogsInput(input, Date.now())
  const target = await requireTarget(request)
  return await callMeta("read", async () =>
    toLogs(
      await request.gateway.getConnectorLogs(target, connectorId, {
        ...(input.since
          ? { start_time: Math.floor(input.since.getTime() / SECONDS_TO_MS) }
          : {}),
        ...(input.until
          ? { end_time: Math.floor(input.until.getTime() / SECONDS_TO_MS) }
          : {}),
        ...(input.toolId ? { tool_id: input.toolId } : {}),
        ...(input.limit ? { limit: input.limit } : {}),
        ...(input.view === "summary" ? { summary_only: true } : {}),
        ...(input.topN ? { top_n: input.topN } : {}),
        ...(input.includeStats ? { include_stats: true } : {}),
      }),
    ),
  )
}

/** Connector logs: events and a summary, never cached. */
export const metaBusinessAgentConnectorLogOperations = { getConnectorLogs }
