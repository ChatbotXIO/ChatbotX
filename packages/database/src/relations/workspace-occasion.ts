import { defineRelationsPart } from "drizzle-orm"
// biome-ignore lint/performance/noNamespaceImport: drizzle schema
import * as schema from "../schema"

export const workspaceOccasionRelations = defineRelationsPart(schema, (r) => ({
  workspaceOccasionModel: {
    workspace: r.one.workspaceModel({
      from: r.workspaceOccasionModel.workspaceId,
      to: r.workspaceModel.id,
      optional: false,
    }),
  },
}))
