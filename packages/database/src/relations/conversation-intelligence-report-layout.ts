import { defineRelationsPart } from "drizzle-orm"
// biome-ignore lint/performance/noNamespaceImport: drizzle schema
import * as schema from "../schema"

export const conversationIntelligenceReportLayoutRelations =
  defineRelationsPart(schema, (r) => ({
    conversationIntelligenceReportLayoutModel: {
      workspace: r.one.workspaceModel({
        from: r.conversationIntelligenceReportLayoutModel.workspaceId,
        to: r.workspaceModel.id,
      }),
      updatedBy: r.one.userModel({
        from: r.conversationIntelligenceReportLayoutModel.updatedById,
        to: r.userModel.id,
      }),
    },
  }))
