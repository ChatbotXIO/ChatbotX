import { defineRelationsPart } from "drizzle-orm"
// biome-ignore lint/performance/noNamespaceImport: drizzle schema
import * as schema from "../../schema"

export const deploymentQuotaRelations = defineRelationsPart(schema, (_r) => ({
  deploymentQuotaModel: {},
  deploymentUsagePeriodModel: {},
}))
