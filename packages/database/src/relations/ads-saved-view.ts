import { defineRelationsPart } from "drizzle-orm"
// biome-ignore lint/performance/noNamespaceImport: drizzle schema
import * as schema from "../schema"

export const adsSavedViewRelations = defineRelationsPart(schema, (r) => ({
  adsSavedViewModel: {
    workspace: r.one.workspaceModel({
      from: r.adsSavedViewModel.workspaceId,
      to: r.workspaceModel.id,
      optional: false,
    }),
    owner: r.one.userModel({
      from: r.adsSavedViewModel.ownerUserId,
      to: r.userModel.id,
      optional: true,
    }),
  },
}))
