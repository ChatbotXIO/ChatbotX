import { defineRelationsPart } from "drizzle-orm"
// biome-ignore lint/performance/noNamespaceImport: drizzle schema
import * as schema from "../schema"
export const customerIssueRelations = defineRelationsPart(schema, (r) => ({
  customerIssueModel: {
    workspace: r.one.workspaceModel({
      from: r.customerIssueModel.workspaceId,
      to: r.workspaceModel.id,
    }),
    contact: r.one.contactModel({
      from: r.customerIssueModel.contactId,
      to: r.contactModel.id,
    }),
    inbox: r.one.inboxModel({
      from: r.customerIssueModel.inboxId,
      to: r.inboxModel.id,
    }),
  },
  customerIssueOccurrenceModel: {
    workspace: r.one.workspaceModel({
      from: r.customerIssueOccurrenceModel.workspaceId,
      to: r.workspaceModel.id,
    }),
    issue: r.one.customerIssueModel({
      from: r.customerIssueOccurrenceModel.issueId,
      to: r.customerIssueModel.id,
    }),
    episode: r.one.conversationEpisodeModel({
      from: r.customerIssueOccurrenceModel.episodeId,
      to: r.conversationEpisodeModel.id,
    }),
    analysis: r.one.conversationAnalysisModel({
      from: r.customerIssueOccurrenceModel.analysisId,
      to: r.conversationAnalysisModel.id,
    }),
  },
  customerCommitmentModel: {
    workspace: r.one.workspaceModel({
      from: r.customerCommitmentModel.workspaceId,
      to: r.workspaceModel.id,
    }),
    issue: r.one.customerIssueModel({
      from: r.customerCommitmentModel.issueId,
      to: r.customerIssueModel.id,
    }),
    episode: r.one.conversationEpisodeModel({
      from: r.customerCommitmentModel.episodeId,
      to: r.conversationEpisodeModel.id,
    }),
    analysis: r.one.conversationAnalysisModel({
      from: r.customerCommitmentModel.analysisId,
      to: r.conversationAnalysisModel.id,
    }),
  },
  customerIssueEventModel: {
    workspace: r.one.workspaceModel({
      from: r.customerIssueEventModel.workspaceId,
      to: r.workspaceModel.id,
    }),
    issue: r.one.customerIssueModel({
      from: r.customerIssueEventModel.issueId,
      to: r.customerIssueModel.id,
    }),
    commitment: r.one.customerCommitmentModel({
      from: r.customerIssueEventModel.commitmentId,
      to: r.customerCommitmentModel.id,
    }),
  },
}))
