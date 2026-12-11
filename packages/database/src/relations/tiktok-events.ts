import { defineRelationsPart } from "drizzle-orm"
// biome-ignore lint/performance/noNamespaceImport: drizzle schema
import * as schema from "../schema"

export const tiktokEventsRelations = defineRelationsPart(schema, (r) => ({
  tiktokEventsConnectionModel: {
    workspace: r.one.workspaceModel({
      from: r.tiktokEventsConnectionModel.workspaceId,
      to: r.workspaceModel.id,
      optional: false,
    }),
    connectedBy: r.one.userModel({
      from: r.tiktokEventsConnectionModel.connectedById,
      to: r.userModel.id,
    }),
  },
  tiktokConversionEventModel: {
    workspace: r.one.workspaceModel({
      from: r.tiktokConversionEventModel.workspaceId,
      to: r.workspaceModel.id,
      optional: false,
    }),
    order: r.one.orderModel({
      from: r.tiktokConversionEventModel.orderId,
      to: r.orderModel.id,
    }),
    contact: r.one.contactModel({
      from: r.tiktokConversionEventModel.contactId,
      to: r.contactModel.id,
    }),
  },
}))
