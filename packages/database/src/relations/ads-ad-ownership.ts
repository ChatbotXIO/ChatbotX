import { defineRelationsPart } from "drizzle-orm"
// biome-ignore lint/performance/noNamespaceImport: drizzle schema
import * as schema from "../schema"

export const adsAdOwnershipRelations = defineRelationsPart(schema, (r) => ({
  adsAdOwnershipModel: {
    workspace: r.one.workspaceModel({
      from: r.adsAdOwnershipModel.workspaceId,
      to: r.workspaceModel.id,
      optional: false,
    }),
  },
}))
