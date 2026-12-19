import { defineRelationsPart } from "drizzle-orm"
// biome-ignore lint/performance/noNamespaceImport: drizzle schema
import * as schema from "../schema"

export const integrationTiktokAdsRelations = defineRelationsPart(
  schema,
  (r) => ({
    integrationTiktokAdsModel: {
      integration: r.one.integrationModel({
        from: r.integrationTiktokAdsModel.integrationId,
        to: r.integrationModel.id,
      }),
    },
  }),
)
