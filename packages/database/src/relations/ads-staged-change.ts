import { defineRelationsPart } from "drizzle-orm"
// biome-ignore lint/performance/noNamespaceImport: drizzle schema
import * as schema from "../schema"

export const adsStagedChangeRelations = defineRelationsPart(schema, (r) => ({
  adsStagedChangeModel: {
    workspace: r.one.workspaceModel({
      from: r.adsStagedChangeModel.workspaceId,
      to: r.workspaceModel.id,
      optional: false,
    }),
  },
}))
