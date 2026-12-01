import { defineRelationsPart } from "drizzle-orm"
// biome-ignore lint/performance/noNamespaceImport: drizzle schema
import * as schema from "../schema"

export const channelPostAuthorRelations = defineRelationsPart(schema, (r) => ({
  channelPostAuthorModel: {
    workspace: r.one.workspaceModel({
      from: r.channelPostAuthorModel.workspaceId,
      to: r.workspaceModel.id,
      optional: false,
    }),
    inbox: r.one.inboxModel({
      from: r.channelPostAuthorModel.inboxId,
      to: r.inboxModel.id,
      optional: false,
    }),
  },
}))
