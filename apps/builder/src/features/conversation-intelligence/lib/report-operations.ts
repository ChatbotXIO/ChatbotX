import {
  type IntelligenceFindingsInput,
  type IntelligenceReportId,
  intelligenceException,
  intelligenceReportLayouts,
  intelligenceReports,
} from "@chatbotx.io/business"
import type { ReportLayoutColors } from "@chatbotx.io/database/partials"
import { conversationScopeForCaller } from "@/lib/public-api/member-scope"
import {
  canManageIntelligence,
  type IntelligenceCaller,
  intelligenceCapabilities,
} from "./operations"

async function reportScope(caller: IntelligenceCaller) {
  if (
    caller.member &&
    !(canManageIntelligence(caller) || caller.member.permissions.analytics)
  ) {
    throw intelligenceException("forbidden", 403)
  }
  return {
    workspaceId: caller.workspace.id,
    scope: await conversationScopeForCaller(caller),
  }
}
type Input = { from: Date; to: Date; inboxIds?: string[]; channels?: string[] }
export async function getIntelligenceReports(
  caller: IntelligenceCaller,
  input: Input & { summaryOnly?: boolean },
) {
  return intelligenceReports.get({ ...input, ...(await reportScope(caller)) })
}
export async function listIntelligenceFindings(
  caller: IntelligenceCaller,
  input: Omit<IntelligenceFindingsInput, "workspaceId" | "scope">,
) {
  return intelligenceReports.findings({
    ...input,
    ...(await reportScope(caller)),
  })
}
export async function exportIntelligenceReports(
  caller: IntelligenceCaller,
  input: Input & { cardIds?: IntelligenceReportId[] },
) {
  const scope = await reportScope(caller)
  if (!intelligenceCapabilities(caller).canExportReports) {
    throw intelligenceException("forbidden", 403)
  }
  return intelligenceReports.export({ ...input, ...scope })
}

export async function getReportLayout(caller: IntelligenceCaller) {
  const { workspaceId } = await reportScope(caller)
  return intelligenceReportLayouts.get(workspaceId)
}

/** Layout writes need the separate customize permission. */
async function customizeScope(caller: IntelligenceCaller) {
  const { workspaceId } = await reportScope(caller)
  if (!intelligenceCapabilities(caller).canCustomizeReports) {
    throw intelligenceException("forbidden", 403)
  }
  return {
    workspaceId,
    actorUserId: caller.member?.userId ?? caller.user?.id ?? null,
  }
}
type LayoutConflict = (data: {
  data: { reason: string; layout: Awaited<ReturnType<typeof getReportLayout>> }
}) => Error
export async function updateReportLayout(
  caller: IntelligenceCaller,
  input: {
    expectedVersion: number
    order: IntelligenceReportId[]
    hidden: IntelligenceReportId[]
    colors: ReportLayoutColors
  },
  conflict: LayoutConflict,
) {
  const result = await intelligenceReportLayouts.update({
    ...input,
    ...(await customizeScope(caller)),
  })
  if (result.conflict) {
    throw conflict({
      data: { reason: "layoutConflict", layout: result.layout },
    })
  }
  return result.layout
}
export async function resetReportLayout(
  caller: IntelligenceCaller,
  input: { expectedVersion: number; scope: "layout" | "colors" },
  conflict: LayoutConflict,
) {
  const result = await intelligenceReportLayouts.reset({
    ...input,
    ...(await customizeScope(caller)),
  })
  if (result.conflict) {
    throw conflict({
      data: { reason: "layoutConflict", layout: result.layout },
    })
  }
  return result.layout
}
