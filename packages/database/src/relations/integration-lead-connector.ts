import { defineRelationsPart } from "drizzle-orm"
// biome-ignore lint/performance/noNamespaceImport: drizzle schema
import * as schema from "../schema"

export const integrationLeadConnectorRelations = defineRelationsPart(
  schema,
  (r) => ({
    integrationLeadConnectorModel: {
      workspace: r.one.workspaceModel({
        from: r.integrationLeadConnectorModel.workspaceId,
        to: r.workspaceModel.id,
        optional: false,
      }),
      integration: r.one.integrationModel({
        from: r.integrationLeadConnectorModel.integrationId,
        to: r.integrationModel.id,
        optional: false,
      }),
    },
  }),
)
