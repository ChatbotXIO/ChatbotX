import { defineRelationsPart } from "drizzle-orm"
// biome-ignore lint/performance/noNamespaceImport: drizzle schema
import * as schema from "../schema"

export const connectLinkBundleRelations = defineRelationsPart(schema, (r) => ({
  connectLinkBundleModel: {
    workspace: r.one.workspaceModel({
      from: r.connectLinkBundleModel.workspaceId,
      to: r.workspaceModel.id,
      optional: false,
    }),
    issuerUser: r.one.userModel({
      from: r.connectLinkBundleModel.issuerUserId,
      to: r.userModel.id,
      optional: true,
    }),
    issuerToken: r.one.workspaceApiTokenModel({
      from: r.connectLinkBundleModel.issuerTokenId,
      to: r.workspaceApiTokenModel.id,
      optional: true,
    }),
    accounts: r.many.connectLinkBundleAccountModel({
      from: r.connectLinkBundleModel.id,
      to: r.connectLinkBundleAccountModel.bundleId,
    }),
  },
  connectLinkBundleAccountModel: {
    bundle: r.one.connectLinkBundleModel({
      from: r.connectLinkBundleAccountModel.bundleId,
      to: r.connectLinkBundleModel.id,
      optional: false,
    }),
    connection: r.one.connectionModel({
      from: r.connectLinkBundleAccountModel.connectionId,
      to: r.connectionModel.id,
      optional: false,
    }),
  },
}))
