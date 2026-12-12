import { defineRelationsPart } from "drizzle-orm"
// biome-ignore lint/performance/noNamespaceImport: drizzle schema
import * as schema from "../schema"

export const reviewRelations = defineRelationsPart(schema, (r) => ({
  reviewModel: {
    workspace: r.one.workspaceModel({
      from: r.reviewModel.workspaceId,
      to: r.workspaceModel.id,
      optional: false,
    }),
    inbox: r.one.inboxModel({
      from: r.reviewModel.inboxId,
      to: r.inboxModel.id,
      optional: false,
    }),
  },
}))
