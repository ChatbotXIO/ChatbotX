import { defineRelationsPart } from "drizzle-orm"
// biome-ignore lint/performance/noNamespaceImport: drizzle schema
import * as schema from "../schema"

export const integrationTiktokPersonalRelations = defineRelationsPart(
  schema,
  (r) => ({
    integrationTiktokPersonalModel: {
      workspace: r.one.workspaceModel({
        from: r.integrationTiktokPersonalModel.workspaceId,
        to: r.workspaceModel.id,
        optional: false,
      }),
      inbox: r.one.inboxModel({
        from: r.integrationTiktokPersonalModel.inboxId,
        to: r.inboxModel.id,
        optional: false,
      }),
    },
  }),
)
