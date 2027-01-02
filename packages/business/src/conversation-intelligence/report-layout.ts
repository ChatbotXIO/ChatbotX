import {
  emptyReportLayoutColors,
  type ReportLayoutColors,
} from "@chatbotx.io/database/partials"
import { intelligenceReportLayoutRepository as repository } from "@chatbotx.io/database/repositories"
import type { ConversationIntelligenceReportLayoutModel } from "@chatbotx.io/database/types"
import {
  defaultHiddenReports,
  type IntelligenceReportId,
  intelligenceReportIds,
} from "./report-catalog"

export type IntelligenceReportLayout = {
  order: IntelligenceReportId[]
  hidden: IntelligenceReportId[]
  colors: ReportLayoutColors
  /** 0 until the first save; pass it back as expectedVersion. */
  version: number
  updatedById: string | null
  updatedAt: Date | null
}

const known = new Set<string>(intelligenceReportIds)
const isReportId = (id: string): id is IntelligenceReportId => known.has(id)

/** Stored ids in their saved order, then cards added since, in catalog order. */
function completeOrder(order: readonly string[]) {
  const saved = order.filter(isReportId)
  return [...new Set([...saved, ...intelligenceReportIds])]
}

function present(
  row: ConversationIntelligenceReportLayoutModel | undefined,
): IntelligenceReportLayout {
  if (!row) {
    return {
      order: [...intelligenceReportIds],
      hidden: [...defaultHiddenReports],
      colors: emptyReportLayoutColors,
      version: 0,
      updatedById: null,
      updatedAt: null,
    }
  }
  return {
    order: completeOrder(row.order),
    hidden: row.hidden.filter(isReportId),
    colors: row.colors,
    version: row.version,
    updatedById: row.updatedById,
    updatedAt: row.updatedAt,
  }
}

/**
 * The workspace's shared report layout ("Saved changes affect everyone in the
 * account"). A save names the version it started from; when someone saved in
 * between, nothing is saved and the result carries the current layout, so the
 * caller re-applies its change on top of it.
 */
export const intelligenceReportLayouts = {
  async get(workspaceId: string) {
    return present(await repository.get(workspaceId))
  },
  async update(input: {
    workspaceId: string
    actorUserId: string | null
    expectedVersion: number
    order: IntelligenceReportId[]
    hidden: IntelligenceReportId[]
    colors: ReportLayoutColors
  }) {
    const saved = await repository.save(
      input.workspaceId,
      input.expectedVersion,
      {
        order: completeOrder(input.order),
        hidden: [...new Set(input.hidden)],
        colors: input.colors,
        updatedById: input.actorUserId,
      },
    )
    if (!saved) {
      return {
        conflict: true as const,
        layout: await this.get(input.workspaceId),
      }
    }
    return { conflict: false as const, layout: present(saved) }
  },
  /** Restore default layout (order and hidden cards) or default colours. */
  async reset(input: {
    workspaceId: string
    actorUserId: string | null
    expectedVersion: number
    scope: "layout" | "colors"
  }) {
    const current = await this.get(input.workspaceId)
    return this.update({
      ...input,
      order:
        input.scope === "layout" ? [...intelligenceReportIds] : current.order,
      hidden:
        input.scope === "layout" ? [...defaultHiddenReports] : current.hidden,
      colors:
        input.scope === "colors" ? emptyReportLayoutColors : current.colors,
    })
  },
}
