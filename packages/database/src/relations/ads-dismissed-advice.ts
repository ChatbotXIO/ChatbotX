import { defineRelationsPart } from "drizzle-orm"
// biome-ignore lint/performance/noNamespaceImport: drizzle schema
import * as schema from "../schema"

export const adsDismissedAdviceRelations = defineRelationsPart(schema, (r) => ({
  adsDismissedAdviceModel: {
    workspace: r.one.workspaceModel({
      from: r.adsDismissedAdviceModel.workspaceId,
      to: r.workspaceModel.id,
      optional: false,
    }),
    dismissedBy: r.one.userModel({
      from: r.adsDismissedAdviceModel.dismissedByUserId,
      to: r.userModel.id,
      optional: true,
    }),
  },
}))
