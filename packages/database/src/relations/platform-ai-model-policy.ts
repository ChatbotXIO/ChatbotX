import { defineRelationsPart } from "drizzle-orm"
// biome-ignore lint/performance/noNamespaceImport: drizzle schema
import * as schema from "../schema"

export const platformAiModelPolicyRelations = defineRelationsPart(
  schema,
  (r) => ({
    platformAiModelPolicyModel: {
      credential: r.one.platformAiCredentialModel({
        from: r.platformAiModelPolicyModel.credentialId,
        to: r.platformAiCredentialModel.id,
      }),
    },
  }),
)
