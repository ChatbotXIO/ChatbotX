import { defineRelationsPart } from "drizzle-orm"
// biome-ignore lint/performance/noNamespaceImport: drizzle schema
import * as schema from "../schema"

export const adsChangeRelations = defineRelationsPart(schema, (r) => ({
  adsChangeRequestModel: {
    workspace: r.one.workspaceModel({
      from: r.adsChangeRequestModel.workspaceId,
      to: r.workspaceModel.id,
      optional: false,
    }),
    changes: r.many.adsChangeModel({
      from: r.adsChangeRequestModel.id,
      to: r.adsChangeModel.requestId,
    }),
  },
  adsChangeModel: {
    workspace: r.one.workspaceModel({
      from: r.adsChangeModel.workspaceId,
      to: r.workspaceModel.id,
      optional: false,
    }),
    request: r.one.adsChangeRequestModel({
      from: r.adsChangeModel.requestId,
      to: r.adsChangeRequestModel.id,
      optional: false,
    }),
  },
}))
