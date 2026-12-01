import { defineRelationsPart } from "drizzle-orm"
// biome-ignore lint/performance/noNamespaceImport: drizzle schema
import * as schema from "../schema"

export const externalAgentConnectorRelations = defineRelationsPart(
  schema,
  (r) => ({
    externalAgentConnectorModel: {
      workspace: r.one.workspaceModel({
        from: r.externalAgentConnectorModel.workspaceId,
        to: r.workspaceModel.id,
        optional: false,
      }),
      inbox: r.one.inboxModel({
        from: r.externalAgentConnectorModel.inboxId,
        to: r.inboxModel.id,
      }),
    },
  }),
)
