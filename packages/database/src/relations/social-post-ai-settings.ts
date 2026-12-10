import { defineRelationsPart } from "drizzle-orm"
// biome-ignore lint/performance/noNamespaceImport: drizzle schema
import * as schema from "../schema"

export const socialPostAiSettingsRelations = defineRelationsPart(
  schema,
  (r) => ({
    socialPostAiSettingsModel: {
      workspace: r.one.workspaceModel({
        from: r.socialPostAiSettingsModel.workspaceId,
        to: r.workspaceModel.id,
        optional: false,
      }),
    },
  }),
)
