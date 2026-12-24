import { defineRelationsPart } from "drizzle-orm"
// biome-ignore lint/performance/noNamespaceImport: drizzle schema
import * as schema from "../schema"

export const adsTrackingLinkRelations = defineRelationsPart(schema, (r) => ({
  adsTrackingLinkModel: {
    workspace: r.one.workspaceModel({
      from: r.adsTrackingLinkModel.workspaceId,
      to: r.workspaceModel.id,
      optional: false,
    }),
    inbox: r.one.inboxModel({
      from: r.adsTrackingLinkModel.inboxId,
      to: r.inboxModel.id,
      optional: false,
    }),
    costEntries: r.many.adsCostEntryModel({
      from: r.adsTrackingLinkModel.id,
      to: r.adsCostEntryModel.trackingLinkId,
    }),
  },
  adsCostEntryModel: {
    workspace: r.one.workspaceModel({
      from: r.adsCostEntryModel.workspaceId,
      to: r.workspaceModel.id,
      optional: false,
    }),
    trackingLink: r.one.adsTrackingLinkModel({
      from: r.adsCostEntryModel.trackingLinkId,
      to: r.adsTrackingLinkModel.id,
      optional: false,
    }),
  },
}))
