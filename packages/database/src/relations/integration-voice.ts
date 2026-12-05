import { defineRelationsPart } from "drizzle-orm"
// biome-ignore lint/performance/noNamespaceImport: drizzle schema
import * as schema from "../schema"

export const integrationVoiceRelations = defineRelationsPart(schema, (r) => ({
  integrationVoiceModel: {
    workspace: r.one.workspaceModel({
      from: r.integrationVoiceModel.workspaceId,
      to: r.workspaceModel.id,
      optional: false,
    }),
    inbox: r.one.inboxModel({
      from: r.integrationVoiceModel.inboxId,
      to: r.inboxModel.id,
      optional: false,
    }),
  },
}))
