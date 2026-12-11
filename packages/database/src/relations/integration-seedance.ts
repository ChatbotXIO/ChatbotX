import { defineRelationsPart } from "drizzle-orm"
// biome-ignore lint/performance/noNamespaceImport: drizzle schema
import * as schema from "../schema"

export const integrationSeedanceRelations = defineRelationsPart(
  schema,
  (r) => ({
    integrationSeedanceModel: {
      integration: r.one.integrationModel({
        from: r.integrationSeedanceModel.integrationId,
        to: r.integrationModel.id,
      }),
    },
  }),
)
