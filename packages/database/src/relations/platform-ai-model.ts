import { defineRelationsPart } from "drizzle-orm"
// biome-ignore lint/performance/noNamespaceImport: drizzle schema
import * as schema from "../schema"

export const platformAiModelRelations = defineRelationsPart(schema, (r) => ({
  platformAiModel: {
    user: r.one.userModel({
      from: r.platformAiModel.userId,
      to: r.userModel.id,
    }),
  },
}))
