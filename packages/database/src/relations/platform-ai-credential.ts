import { defineRelationsPart } from "drizzle-orm"
// biome-ignore lint/performance/noNamespaceImport: drizzle schema
import * as schema from "../schema"

export const platformAiCredentialRelations = defineRelationsPart(
  schema,
  (r) => ({
    platformAiCredentialModel: {
      user: r.one.userModel({
        from: r.platformAiCredentialModel.userId,
        to: r.userModel.id,
      }),
    },
  }),
)
