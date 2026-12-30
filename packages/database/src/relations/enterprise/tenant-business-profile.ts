import { defineRelationsPart } from "drizzle-orm"
// biome-ignore lint/performance/noNamespaceImport: drizzle schema
import * as schema from "../../schema"

export const tenantBusinessProfileRelations = defineRelationsPart(
  schema,
  (r) => ({
    tenantBusinessProfileModel: {
      tenant: r.one.tenantModel({
        from: r.tenantBusinessProfileModel.tenantId,
        to: r.tenantModel.id,
      }),
    },
  }),
)
