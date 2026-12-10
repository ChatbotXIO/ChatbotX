import { defineRelationsPart } from "drizzle-orm"
// biome-ignore lint/performance/noNamespaceImport: drizzle schema
import * as schema from "../schema"

export const integrationElevenLabsRelations = defineRelationsPart(
  schema,
  (r) => ({
    integrationElevenLabsModel: {
      integration: r.one.integrationModel({
        from: r.integrationElevenLabsModel.integrationId,
        to: r.integrationModel.id,
      }),
    },
  }),
)
