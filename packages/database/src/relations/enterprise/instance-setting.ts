import { defineRelationsPart } from "drizzle-orm"
// biome-ignore lint/performance/noNamespaceImport: drizzle schema
import * as schema from "../../schema"

export const instanceSettingRelations = defineRelationsPart(schema, (_r) => ({
  instanceSettingModel: {},
}))
