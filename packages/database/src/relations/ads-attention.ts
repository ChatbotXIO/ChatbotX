import { defineRelationsPart } from "drizzle-orm"
// biome-ignore lint/performance/noNamespaceImport: drizzle schema
import * as schema from "../schema"

export const adsAttentionRelations = defineRelationsPart(schema, (r) => ({
  adsAttentionItemModel: {
    workspace: r.one.workspaceModel({
      from: r.adsAttentionItemModel.workspaceId,
      to: r.workspaceModel.id,
      optional: false,
    }),
  },
  adsAttentionAccountModel: {
    workspace: r.one.workspaceModel({
      from: r.adsAttentionAccountModel.workspaceId,
      to: r.workspaceModel.id,
      optional: false,
    }),
  },
  adsAttentionChangeModel: {
    workspace: r.one.workspaceModel({
      from: r.adsAttentionChangeModel.workspaceId,
      to: r.workspaceModel.id,
      optional: false,
    }),
  },
  adsAttentionEventModel: {
    workspace: r.one.workspaceModel({
      from: r.adsAttentionEventModel.workspaceId,
      to: r.workspaceModel.id,
      optional: false,
    }),
  },
  adsAttentionWebhookSummaryModel: {
    workspace: r.one.workspaceModel({
      from: r.adsAttentionWebhookSummaryModel.workspaceId,
      to: r.workspaceModel.id,
      optional: false,
    }),
    webhook: r.one.webhookModel({
      from: r.adsAttentionWebhookSummaryModel.webhookId,
      to: r.webhookModel.id,
      optional: false,
    }),
    members: r.many.adsAttentionWebhookSummaryMemberModel(),
  },
  adsAttentionWebhookSummaryMemberModel: {
    workspace: r.one.workspaceModel({
      from: r.adsAttentionWebhookSummaryMemberModel.workspaceId,
      to: r.workspaceModel.id,
      optional: false,
    }),
    summary: r.one.adsAttentionWebhookSummaryModel({
      from: r.adsAttentionWebhookSummaryMemberModel.summaryId,
      to: r.adsAttentionWebhookSummaryModel.id,
      optional: false,
    }),
  },
}))
