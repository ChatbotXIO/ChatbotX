import { defineRelationsPart } from "drizzle-orm"
// biome-ignore lint/performance/noNamespaceImport: drizzle schema
import * as schema from "../schema"

export const integrationSmsRelations = defineRelationsPart(schema, (r) => ({
  integrationSmsServiceModel: {
    workspace: r.one.workspaceModel({
      from: r.integrationSmsServiceModel.workspaceId,
      to: r.workspaceModel.id,
      optional: false,
    }),
    numbers: r.many.integrationSmsModel({
      from: r.integrationSmsServiceModel.id,
      to: r.integrationSmsModel.serviceId,
    }),
  },
  integrationSmsModel: {
    workspace: r.one.workspaceModel({
      from: r.integrationSmsModel.workspaceId,
      to: r.workspaceModel.id,
      optional: false,
    }),
    inbox: r.one.inboxModel({
      from: r.integrationSmsModel.inboxId,
      to: r.inboxModel.id,
      optional: false,
    }),
    service: r.one.integrationSmsServiceModel({
      from: r.integrationSmsModel.serviceId,
      to: r.integrationSmsServiceModel.id,
      optional: false,
    }),
  },
}))
