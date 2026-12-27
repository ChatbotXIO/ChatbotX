import {
  type CustomerAiUsageRow,
  type CustomerAiUsageScope,
  customerAiUsageRepository,
  tenantRepository,
  userQuotaRepository,
  userRepository,
} from "@chatbotx.io/database/repositories"
import { z } from "zod"
import { ChatbotXException } from "../errors"
import {
  AI_CREDIT_EXPORT_MAX_DAYS,
  AI_CREDIT_EXPORT_MAX_ROWS,
  AI_CREDIT_RETENTION_DAYS,
  type AiCreditUsageQuery,
  type AiCreditWorkspaceQuery,
  aiCreditUsageQuery,
  aiCreditWorkspaceQuery,
} from "./customer-usage-contract"

export type AiCreditUsageScope = {
  kind: "personal"
  userId: string
  tenantId: string
}

const DAY = 86_400_000
const invalid = (message: string) =>
  new ChatbotXException(message, "invalidRequestData", 422)
const denied = () =>
  new ChatbotXException("AI credit report is not accessible", "FORBIDDEN", 403)

export function aiCreditUsageWindow(now = new Date()) {
  const today = now.toISOString().slice(0, 10)
  return {
    today,
    earliestDate: new Date(
      Date.parse(today) - (AI_CREDIT_RETENTION_DAYS - 1) * DAY,
    )
      .toISOString()
      .slice(0, 10),
  }
}

function filters(scope: CustomerAiUsageScope, input: AiCreditUsageQuery) {
  const parsed = aiCreditUsageQuery.parse(input)
  const { today, earliestDate } = aiCreditUsageWindow()
  if (
    parsed.from > parsed.to ||
    parsed.from < earliestDate ||
    parsed.to > today
  ) {
    throw invalid(
      "Use UTC dates within the last 400 calendar days, including today",
    )
  }
  return { ...parsed, ...scope }
}

const cursorSchema = z.object({
  createdAt: z.iso.datetime(),
  callId: z.string().min(1).max(256),
})
function decodeCursor(value?: string) {
  if (value === undefined) {
    return
  }
  try {
    if (value.length > 1024) {
      throw invalid("Invalid cursor")
    }
    return cursorSchema.parse(JSON.parse(decodeURIComponent(value)))
  } catch {
    throw invalid("Invalid cursor")
  }
}

const rowDto = (row: CustomerAiUsageRow) => ({
  callId: row.callId,
  workspaceId: row.workspaceId,
  workspaceName: row.workspaceName,
  feature: row.feature,
  status: row.status,
  free: row.free,
  creditsCharged: row.status === "pending" ? null : row.creditsCharged,
  createdAt: row.createdAt.toISOString(),
  completedAt: row.completedAt?.toISOString() ?? null,
})

// Quote every cell and neutralize formula prefixes, including leading whitespace.
const formulaPrefix = /^[\s\uFEFF]*[=+@-]/
const controlPrefix = /^[\t\r\n]/
export const aiCreditCsvCell = (value: string | null) => {
  const text = value ?? ""
  const safe =
    formulaPrefix.test(text) || controlPrefix.test(text) ? `'${text}` : text
  return `"${safe.replaceAll('"', '""')}"`
}

class AiCreditUsageService {
  /** Identity + host tenant validation is independent of any workspace role. */
  async resolvePersonalScope(
    userId: string,
    tenantId: string,
  ): Promise<AiCreditUsageScope & { kind: "personal" }> {
    const user = await userRepository.findById(userId)
    if (!user || user.deletionRequestedAt) {
      throw denied()
    }
    if (user.tenantId !== tenantId) {
      const owned = await tenantRepository.findByOwner(userId)
      if (owned?.id !== tenantId) {
        throw denied()
      }
    }
    return { kind: "personal", userId, tenantId }
  }

  private async scopeFilter(
    scope: AiCreditUsageScope,
  ): Promise<CustomerAiUsageScope> {
    if (scope.kind !== "personal") {
      throw denied()
    }
    await this.resolvePersonalScope(scope.userId, scope.tenantId)
    return { tenantId: scope.tenantId, ownerId: scope.userId }
  }

  async listWorkspaces(
    scope: AiCreditUsageScope,
    input: AiCreditWorkspaceQuery,
  ) {
    const resolved = await this.scopeFilter(scope)
    const query = aiCreditWorkspaceQuery.parse(input)
    const { today, earliestDate } = aiCreditUsageWindow()
    const rows = await customerAiUsageRepository.listWorkspaces(
      { ...resolved, from: earliestDate, to: today },
      query,
      51,
    )
    const page = rows.slice(0, 50)
    return {
      rows: page.map(({ workspaceId, workspaceName }) => ({
        workspaceId,
        workspaceName,
      })),
      nextCursor: rows.length > 50 ? (page.at(-1)?.workspaceId ?? null) : null,
    }
  }

  async getBalance(scope: AiCreditUsageScope) {
    await this.scopeFilter(scope)
    return (await userQuotaRepository.getAiCredits(scope.userId)) ?? null
  }

  async getOverview(scope: AiCreditUsageScope, query: AiCreditUsageQuery) {
    const filter = filters(await this.scopeFilter(scope), query)
    const result = await customerAiUsageRepository.overview(filter)
    return {
      ...result,
      coverage: {
        retentionDays: 400 as const,
        earliestDate: aiCreditUsageWindow().earliestDate,
        completeSince: null,
        timezone: "UTC" as const,
      },
    }
  }

  async listTransactions(
    scope: AiCreditUsageScope,
    query: AiCreditUsageQuery & { cursor?: string },
  ) {
    const filter = filters(await this.scopeFilter(scope), query)
    const rows = await customerAiUsageRepository.list(
      filter,
      51,
      decodeCursor(query.cursor),
    )
    const page = rows.slice(0, 50)
    const last = page.at(-1)
    return {
      rows: page.map(rowDto),
      nextCursor:
        rows.length > 50 && last
          ? encodeURIComponent(
              JSON.stringify({
                createdAt: last.createdAt.toISOString(),
                callId: last.callId,
              }),
            )
          : null,
    }
  }

  async getTransaction(
    scope: AiCreditUsageScope,
    query: AiCreditUsageQuery & { callId: string },
  ) {
    const filter = filters(await this.scopeFilter(scope), query)
    const row = await customerAiUsageRepository.detail(
      filter,
      z.string().min(1).max(256).parse(query.callId),
    )
    return row ? rowDto(row) : null
  }

  async exportTransactions(
    scope: AiCreditUsageScope,
    query: AiCreditUsageQuery,
  ) {
    const filter = filters(await this.scopeFilter(scope), query)
    if (
      Date.parse(filter.to) - Date.parse(filter.from) >=
      AI_CREDIT_EXPORT_MAX_DAYS * DAY
    ) {
      throw invalid("CSV exports support at most 31 UTC calendar days")
    }
    const rows = await customerAiUsageRepository.list(
      filter,
      AI_CREDIT_EXPORT_MAX_ROWS + 1,
    )
    if (rows.length > AI_CREDIT_EXPORT_MAX_ROWS) {
      throw invalid("CSV exceeds 5000 rows; narrow the filters")
    }
    const header = [
      "call_id",
      "created_at_utc",
      "completed_at_utc",
      "workspace_id",
      "workspace_name",
      "feature",
      "status",
      "free",
      "credits_charged",
    ]
    const lines = rows
      .map(rowDto)
      .map((row) =>
        [
          row.callId,
          row.createdAt,
          row.completedAt,
          row.workspaceId,
          row.workspaceName,
          row.feature,
          row.status,
          String(row.free),
          row.creditsCharged,
        ]
          .map(aiCreditCsvCell)
          .join(","),
      )
    return {
      filename: `ai-credit-usage-${filter.from}-${filter.to}.csv`,
      rows: rows.length,
      csv: `\uFEFF${header.join(",")}\r\n${lines.join("\r\n")}\r\n`,
    }
  }
}
export const aiCreditUsageService = new AiCreditUsageService()
