import { defineRelationsPart } from "drizzle-orm"
// biome-ignore lint/performance/noNamespaceImport: drizzle schema
import * as schema from "../schema"

export const facebookPageHelperInviteRelations = defineRelationsPart(
  schema,
  (r) => ({
    facebookPageHelperInviteModel: {
      workspace: r.one.workspaceModel({
        from: r.facebookPageHelperInviteModel.workspaceId,
        to: r.workspaceModel.id,
        optional: false,
      }),
      inbox: r.one.inboxModel({
        from: r.facebookPageHelperInviteModel.inboxId,
        to: r.inboxModel.id,
        optional: false,
      }),
    },
  }),
)
