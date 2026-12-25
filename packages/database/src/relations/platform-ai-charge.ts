import { defineRelationsPart } from "drizzle-orm"
// biome-ignore lint/performance/noNamespaceImport: drizzle schema
import * as schema from "../schema"

// Keep billing IDs even after the referenced account or workspace is removed.
export const platformAiChargeRelations = defineRelationsPart(schema, (r) => ({
  platformAiChargeModel: {
    workspace: r.one.workspaceModel({
      from: r.platformAiChargeModel.workspaceId,
      to: r.workspaceModel.id,
    }),
  },
}))
