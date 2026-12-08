import { defineRelationsPart } from "drizzle-orm"
// biome-ignore lint/performance/noNamespaceImport: drizzle schema
import * as schema from "../schema"

export const connectLinkRelations = defineRelationsPart(schema, (r) => ({
  connectLinkModel: {
    workspace: r.one.workspaceModel({
      from: r.connectLinkModel.workspaceId,
      to: r.workspaceModel.id,
      optional: false,
    }),
    issuerUser: r.one.userModel({
      from: r.connectLinkModel.issuerUserId,
      to: r.userModel.id,
      optional: true,
    }),
    issuerToken: r.one.workspaceApiTokenModel({
      from: r.connectLinkModel.issuerTokenId,
      to: r.workspaceApiTokenModel.id,
      optional: true,
    }),
  },
}))
