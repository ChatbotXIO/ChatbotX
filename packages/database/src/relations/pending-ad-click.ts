import { defineRelationsPart } from "drizzle-orm"
// biome-ignore lint/performance/noNamespaceImport: drizzle schema
import * as schema from "../schema"

export const pendingAdClickRelations = defineRelationsPart(schema, (r) => ({
  pendingAdClickModel: {
    workspace: r.one.workspaceModel({
      from: r.pendingAdClickModel.workspaceId,
      to: r.workspaceModel.id,
      optional: false,
    }),
    contactInbox: r.one.contactInboxModel({
      from: r.pendingAdClickModel.contactInboxId,
      to: r.contactInboxModel.id,
      optional: false,
    }),
  },
}))
