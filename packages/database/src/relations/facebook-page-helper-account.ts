import { defineRelationsPart } from "drizzle-orm"
// biome-ignore lint/performance/noNamespaceImport: drizzle schema
import * as schema from "../schema"

export const facebookPageHelperAccountRelations = defineRelationsPart(
  schema,
  (r) => ({
    facebookPageHelperAccountModel: {
      workspace: r.one.workspaceModel({
        from: r.facebookPageHelperAccountModel.workspaceId,
        to: r.workspaceModel.id,
        optional: false,
      }),
      inbox: r.one.inboxModel({
        from: r.facebookPageHelperAccountModel.inboxId,
        to: r.inboxModel.id,
        optional: false,
      }),
    },
  }),
)
