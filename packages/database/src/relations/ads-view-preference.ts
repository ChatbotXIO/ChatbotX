import { defineRelationsPart } from "drizzle-orm"
// biome-ignore lint/performance/noNamespaceImport: drizzle schema
import * as schema from "../schema"

export const adsViewPreferenceRelations = defineRelationsPart(schema, (r) => ({
  adsViewPreferenceModel: {
    workspace: r.one.workspaceModel({
      from: r.adsViewPreferenceModel.workspaceId,
      to: r.workspaceModel.id,
      optional: false,
    }),
    user: r.one.userModel({
      from: r.adsViewPreferenceModel.userId,
      to: r.userModel.id,
      optional: false,
    }),
  },
}))
