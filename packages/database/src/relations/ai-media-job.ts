import { defineRelationsPart } from "drizzle-orm"
// biome-ignore lint/performance/noNamespaceImport: drizzle schema
import * as schema from "../schema"

export const aiMediaJobRelations = defineRelationsPart(schema, (r) => ({
  aiMediaJobModel: {
    workspace: r.one.workspaceModel({
      from: r.aiMediaJobModel.workspaceId,
      to: r.workspaceModel.id,
      optional: false,
    }),
    creator: r.one.userModel({
      from: r.aiMediaJobModel.createdBy,
      to: r.userModel.id,
    }),
  },
}))
