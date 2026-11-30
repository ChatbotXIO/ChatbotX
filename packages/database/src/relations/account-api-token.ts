import { defineRelationsPart } from "drizzle-orm"
// biome-ignore lint/performance/noNamespaceImport: drizzle schema
import * as schema from "../schema"

export const accountApiTokenRelations = defineRelationsPart(schema, (r) => ({
  accountApiTokenModel: {
    user: r.one.userModel({
      from: r.accountApiTokenModel.userId,
      to: r.userModel.id,
      optional: false,
    }),
  },
}))
