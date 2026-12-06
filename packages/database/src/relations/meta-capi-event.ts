import { defineRelationsPart } from "drizzle-orm"
// biome-ignore lint/performance/noNamespaceImport: drizzle schema
import * as schema from "../schema"

export const metaCapiEventRelations = defineRelationsPart(schema, (r) => ({
  metaCapiEventModel: {
    workspace: r.one.workspaceModel({
      from: r.metaCapiEventModel.workspaceId,
      to: r.workspaceModel.id,
      optional: false,
    }),
    contactInbox: r.one.contactInboxModel({
      from: r.metaCapiEventModel.contactInboxId,
      to: r.contactInboxModel.id,
      optional: true,
    }),
    import: r.one.importModel({
      from: r.metaCapiEventModel.importId,
      to: r.importModel.id,
    }),
    resendOf: r.one.metaCapiEventModel({
      from: r.metaCapiEventModel.resendOfEventId,
      to: r.metaCapiEventModel.id,
      alias: "metaCapiEventResend",
    }),
    createdBy: r.one.userModel({
      from: r.metaCapiEventModel.createdById,
      to: r.userModel.id,
    }),
    conversation: r.one.conversationModel({
      from: r.metaCapiEventModel.conversationId,
      to: r.conversationModel.id,
    }),
  },
}))
