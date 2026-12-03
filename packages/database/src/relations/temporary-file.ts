import { defineRelationsPart } from "drizzle-orm"
// biome-ignore lint/performance/noNamespaceImport: drizzle schema
import * as schema from "../schema"

export const temporaryFileRelations = defineRelationsPart(schema, (r) => ({
  temporaryFileModel: {
    workspace: r.one.workspaceModel({
      from: r.temporaryFileModel.workspaceId,
      to: r.workspaceModel.id,
      optional: false,
    }),
    inbox: r.one.inboxModel({
      from: r.temporaryFileModel.inboxId,
      to: r.inboxModel.id,
    }),
    createdByUser: r.one.userModel({
      from: r.temporaryFileModel.createdByUserId,
      to: r.userModel.id,
    }),
  },
}))
