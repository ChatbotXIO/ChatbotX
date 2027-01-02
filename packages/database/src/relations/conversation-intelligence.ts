import { defineRelationsPart } from "drizzle-orm"
// biome-ignore lint/performance/noNamespaceImport: drizzle schema
import * as schema from "../schema"

export const conversationIntelligenceRelations = defineRelationsPart(
  schema,
  (r) => ({
    conversationIntelligenceSettingModel: {
      workspace: r.one.workspaceModel({
        from: r.conversationIntelligenceSettingModel.workspaceId,
        to: r.workspaceModel.id,
      }),
    },
    conversationEpisodeModel: {
      workspace: r.one.workspaceModel({
        from: r.conversationEpisodeModel.workspaceId,
        to: r.workspaceModel.id,
      }),
      conversation: r.one.conversationModel({
        from: r.conversationEpisodeModel.conversationId,
        to: r.conversationModel.id,
      }),
      contact: r.one.contactModel({
        from: r.conversationEpisodeModel.contactId,
        to: r.contactModel.id,
      }),
      inbox: r.one.inboxModel({
        from: r.conversationEpisodeModel.inboxId,
        to: r.inboxModel.id,
      }),
    },
    conversationAnalysisModel: {
      workspace: r.one.workspaceModel({
        from: r.conversationAnalysisModel.workspaceId,
        to: r.workspaceModel.id,
      }),
      episode: r.one.conversationEpisodeModel({
        from: r.conversationAnalysisModel.episodeId,
        to: r.conversationEpisodeModel.id,
      }),
    },
  }),
)
