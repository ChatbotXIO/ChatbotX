import { defineRelationsPart } from "drizzle-orm"
// biome-ignore lint/performance/noNamespaceImport: drizzle schema
import * as schema from "../schema"

export const inboxRelations = defineRelationsPart(schema, (r) => ({
  inboxModel: {
    workspace: r.one.workspaceModel({
      from: r.inboxModel.workspaceId,
      to: r.workspaceModel.id,
      optional: false,
    }),
    integrationMessenger: r.one.integrationMessengerModel({
      from: r.inboxModel.id,
      to: r.integrationMessengerModel.inboxId,
    }),
    integrationWebchat: r.one.integrationWebchatModel({
      from: r.inboxModel.id,
      to: r.integrationWebchatModel.inboxId,
    }),
    integrationZalo: r.one.integrationZaloModel({
      from: r.inboxModel.id,
      to: r.integrationZaloModel.inboxId,
    }),
    integrationZaloPersonal: r.one.integrationZaloPersonalModel({
      from: r.inboxModel.id,
      to: r.integrationZaloPersonalModel.inboxId,
    }),
    integrationTiktokPersonal: r.one.integrationTiktokPersonalModel({
      from: r.inboxModel.id,
      to: r.integrationTiktokPersonalModel.inboxId,
    }),
    integrationLine: r.one.integrationLineModel({
      from: r.inboxModel.id,
      to: r.integrationLineModel.inboxId,
    }),
    integrationWhatsapp: r.one.integrationWhatsappModel({
      from: r.inboxModel.id,
      to: r.integrationWhatsappModel.inboxId,
    }),
    integrationTelegram: r.one.integrationTelegramModel({
      from: r.inboxModel.id,
      to: r.integrationTelegramModel.inboxId,
    }),
    integrationVoice: r.one.integrationVoiceModel({
      from: r.inboxModel.id,
      to: r.integrationVoiceModel.inboxId,
    }),
    integrationSms: r.one.integrationSmsModel({
      from: r.inboxModel.id,
      to: r.integrationSmsModel.inboxId,
    }),
    integrationSmtp: r.one.integrationSmtpModel({
      from: r.inboxModel.id,
      to: r.integrationSmtpModel.inboxId,
    }),
    integrationTiktok: r.one.integrationTiktokModel({
      from: r.inboxModel.id,
      to: r.integrationTiktokModel.inboxId,
    }),
    contactInboxes: r.many.contactInboxModel({
      from: r.inboxModel.id,
      to: r.contactInboxModel.inboxId,
    }),
    broadcastTargets: r.many.broadcastTargetModel({
      from: r.inboxModel.id,
      to: r.broadcastTargetModel.inboxId,
    }),
    contactStats: r.one.inboxContactStatsModel({
      from: r.inboxModel.id,
      to: r.inboxContactStatsModel.inboxId,
    }),
    integrationInstagram: r.one.integrationInstagramModel({
      from: r.inboxModel.id,
      to: r.integrationInstagramModel.inboxId,
    }),
    integrationThreads: r.one.integrationThreadsModel({
      from: r.inboxModel.id,
      to: r.integrationThreadsModel.inboxId,
    }),
    connection: r.one.connectionModel({
      from: r.inboxModel.id,
      to: r.connectionModel.inboxId,
      optional: true,
    }),
  },
}))
