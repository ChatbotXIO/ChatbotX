import { defineRelationsPart } from "drizzle-orm"
// biome-ignore lint/performance/noNamespaceImport: drizzle schema
import * as schema from "../schema"

export const platformAiProviderRelations = defineRelationsPart(schema, (r) => ({
  platformAiProviderModel: {
    user: r.one.userModel({
      from: r.platformAiProviderModel.userId,
      to: r.userModel.id,
    }),
  },
}))
