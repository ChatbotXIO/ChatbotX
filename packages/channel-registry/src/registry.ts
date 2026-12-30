import {
  buildContext,
  type IntegrationContext,
  inboxService,
  integrationSmsService,
  integrationThreadsService,
  workspaceService,
} from "@chatbotx.io/business"
import { findOrFail } from "@chatbotx.io/database/client"
import type { IntegrationType } from "@chatbotx.io/database/partials"
import { integrationLookupRepository } from "@chatbotx.io/database/repositories"
import { inboxModel } from "@chatbotx.io/database/schema"
import type {
  ContactInboxModel,
  InboxModel,
  WorkspaceModel,
} from "@chatbotx.io/database/types"
import { integration as integrationActiveCampaign } from "@chatbotx.io/integration-active-campaign"
import { integration as integrationApi } from "@chatbotx.io/integration-api"
import { integration as integrationChatbotx } from "@chatbotx.io/integration-chatbotx"
import { integration as integrationDrip } from "@chatbotx.io/integration-drip"
import { integration as integrationFacebookAds } from "@chatbotx.io/integration-facebook-ads"
import { integration as integrationGetResponse } from "@chatbotx.io/integration-get-response"
import { integration as integrationGoogleAds } from "@chatbotx.io/integration-google-ads"
import { integration as integrationGoogleCalendar } from "@chatbotx.io/integration-google-calendar"
import { integration as integrationGoogleSheets } from "@chatbotx.io/integration-google-sheets"
import { integration as integrationInstagram } from "@chatbotx.io/integration-instagram"
import { integration as integrationInstagramFacebook } from "@chatbotx.io/integration-instagram-facebook"
import { integration as integrationKlaviyo } from "@chatbotx.io/integration-klaviyo"
import { integration as integrationLeadConnector } from "@chatbotx.io/integration-leadconnector"
import { integration as integrationLine } from "@chatbotx.io/integration-line"
import { integration as integrationMailchimp } from "@chatbotx.io/integration-mailchimp"
import { integration as integrationMailerLite } from "@chatbotx.io/integration-mailer-lite"
import { integration as integrationMessenger } from "@chatbotx.io/integration-messenger"
import { integration as integrationMoosend } from "@chatbotx.io/integration-moosend"
import { integration as integrationSendGrid } from "@chatbotx.io/integration-sendgrid"
import { integration as integrationSms } from "@chatbotx.io/integration-sms"
import { integration as integrationSmtp } from "@chatbotx.io/integration-smtp"
import { integration as integrationTelegram } from "@chatbotx.io/integration-telegram"
import { integration as integrationThreads } from "@chatbotx.io/integration-threads"
import { integration as integrationTiktok } from "@chatbotx.io/integration-tiktok"
import { integration as integrationTiktokPersonal } from "@chatbotx.io/integration-tiktok-personal"
import { integration as integrationVoice } from "@chatbotx.io/integration-voice"
import { integration as integrationWebchat } from "@chatbotx.io/integration-webchat"
import { integration as integrationWhatsapp } from "@chatbotx.io/integration-whatsapp"
import { integration as integrationZalo } from "@chatbotx.io/integration-zalo"
import { integration as integrationZaloPersonal } from "@chatbotx.io/integration-zalo-personal"
import {
  type AuthValue,
  type BaseConfig,
  ChannelError,
  ChannelErrorCategory,
  type Integration,
  type IntegrationDefinition,
  SdkException,
} from "@chatbotx.io/sdk"
import {
  INTEGRATION_AUTH_MISSING_CODE,
  IntegrationNotFoundError,
} from "./errors"

export { IntegrationNotFoundError } from "./errors"

export const integrations = {
  activeCampaign: integrationActiveCampaign,
  api: integrationApi,
  chatbotx: integrationChatbotx,
  drip: integrationDrip,
  facebookAds: integrationFacebookAds,
  getResponse: integrationGetResponse,
  googleAds: integrationGoogleAds,
  googleCalendar: integrationGoogleCalendar,
  googleSheets: integrationGoogleSheets,
  instagram: integrationInstagram,
  instagramFacebook: integrationInstagramFacebook,
  klaviyo: integrationKlaviyo,
  leadConnector: integrationLeadConnector,
  line: integrationLine,
  mailchimp: integrationMailchimp,
  mailerLite: integrationMailerLite,
  messenger: integrationMessenger,
  moosend: integrationMoosend,
  sendGrid: integrationSendGrid,
  sms: integrationSms,
  smtp: integrationSmtp,
  telegram: integrationTelegram,
  threads: integrationThreads,
  tiktok: integrationTiktok,
  voice: integrationVoice,
  webchat: integrationWebchat,
  whatsapp: integrationWhatsapp,
  zalo: integrationZalo,
  zaloPersonal: integrationZaloPersonal,
  tiktokPersonal: integrationTiktokPersonal,
} as const

export type IntegrationKey = keyof typeof integrations

export type ResolvedIntegration = Integration<
  IntegrationDefinition<BaseConfig, AuthValue>
>

const registeredIntegrations = {
  ...integrations,
  gemini: undefined,
  openai: undefined,
}

export const allIntegrations = registeredIntegrations as unknown as Record<
  string,
  ResolvedIntegration | undefined
> &
  Pick<typeof registeredIntegrations, "messenger" | "threads">

export const getRegisteredIntegration = (
  integrationType: string,
): ResolvedIntegration | undefined => allIntegrations[integrationType]

export type IntegrationRow = {
  id: string
  auth: AuthValue
  inboxId: string
  type?: string
  [key: string]: unknown
}

export function isInstagramViaFacebook(row: IntegrationRow): boolean {
  return row.type === "facebook"
}

/**
 * An SMS inbox's integration row with the Twilio secret merged into `auth`:
 * the number row holds only a non-secret pointer, the Auth Token lives on the
 * shared service row.
 */
async function findSmsIntegrationRow(
  inboxId: string,
): Promise<(IntegrationRow & { workspaceId: string }) | null> {
  const row = await integrationSmsService.findByInboxIdWithService({ inboxId })
  if (!row) {
    return null
  }
  const { service, ...rest } = row
  return {
    ...rest,
    auth: {
      ...service.auth,
      serviceId: row.serviceId,
      messagingServiceSid: service.messagingServiceSid,
      phoneNumber: row.phoneNumber,
      providerNumberId: row.providerNumberId,
    } as AuthValue,
  }
}

export const integrationService = {
  identifyInboxAndIntegrationAuthFromIdentifier: async (
    integrationType: IntegrationType,
    integrationIdentifier: string,
  ): Promise<{
    workspace: WorkspaceModel
    inbox: InboxModel
    integrationRow: IntegrationRow
  }> => {
    if (integrationType === "threads") {
      const integrationRow =
        await integrationThreadsService.findByThreadsUserId(
          integrationIdentifier,
        )

      if (!integrationRow) {
        throw new IntegrationNotFoundError(
          integrationType,
          integrationIdentifier,
        )
      }

      const [workspace, inbox] = await Promise.all([
        workspaceService.findById({ id: integrationRow.workspaceId }),
        inboxService.find({ where: { id: integrationRow.inboxId } }),
      ])

      if (!inbox) {
        throw new IntegrationNotFoundError(
          integrationType,
          integrationIdentifier,
        )
      }

      return {
        integrationRow: {
          ...integrationRow,
          auth: integrationRow.auth as AuthValue,
        },
        workspace,
        inbox,
      }
    }

    if (integrationType === "sms") {
      // The identifier is the inbox id; the secret lives on the service row.
      const integrationRow = await findSmsIntegrationRow(integrationIdentifier)

      if (!integrationRow) {
        throw new IntegrationNotFoundError(
          integrationType,
          integrationIdentifier,
        )
      }

      const [workspace, inbox] = await Promise.all([
        workspaceService.findById({ id: integrationRow.workspaceId }),
        inboxService.find({ where: { id: integrationRow.inboxId } }),
      ])

      if (!inbox) {
        throw new IntegrationNotFoundError(
          integrationType,
          integrationIdentifier,
        )
      }

      return { integrationRow, workspace, inbox }
    }

    let modelName: string
    let columnName: string

    switch (integrationType) {
      case "whatsapp": {
        modelName = "IntegrationWhatsapp"
        columnName = "phoneNumberId"
        break
      }
      case "telegram": {
        modelName = "IntegrationTelegram"
        columnName = "botId"
        break
      }
      case "line": {
        modelName = "IntegrationLine"
        columnName = "channelId"
        break
      }
      case "messenger": {
        modelName = "IntegrationMessenger"
        columnName = "pageId"
        break
      }
      case "zalo": {
        modelName = "IntegrationZalo"
        columnName = "oaId"
        break
      }
      case "zaloPersonal": {
        modelName = "IntegrationZaloPersonal"
        columnName = "zaloUserId"
        break
      }
      case "tiktokPersonal": {
        modelName = "IntegrationTiktokPersonal"
        columnName = "tiktokUserId"
        break
      }
      case "instagram":
      case "instagramFacebook": {
        modelName = "IntegrationInstagram"
        columnName = "igId"
        break
      }
      case "tiktok": {
        modelName = "IntegrationTiktok"
        columnName = "openId"
        break
      }
      case "smtp": {
        modelName = "IntegrationSmtp"
        columnName = "inboxId"
        break
      }
      case "webchat": {
        modelName = "IntegrationWebchat"
        columnName = "inboxId"
        break
      }
      case "api": {
        modelName = "IntegrationApi"
        columnName = "inboxId"
        break
      }
      case "voice": {
        modelName = "IntegrationVoice"
        columnName = "inboxId"
        break
      }
      default:
        throw new Error(`Unsupported integration: ${integrationType}`)
    }

    const row = await integrationLookupRepository.findAuthByIdentifier({
      modelName,
      columnName,
      identifier: integrationIdentifier,
    })

    if (!row) {
      throw new IntegrationNotFoundError(integrationType, integrationIdentifier)
    }

    const integrationRow = row as IntegrationRow & { workspaceId: string }
    const workspace = await workspaceService.findById({
      id: integrationRow.workspaceId,
    })
    const inbox = await findOrFail({
      table: inboxModel,
      where: { id: integrationRow.inboxId },
      message: "Inbox not found",
    })

    return { integrationRow, workspace, inbox }
  },

  getIntegrationFromContactInbox: async (
    contactInbox: ContactInboxRoute,
  ): Promise<IntegrationRow> => {
    if (contactInbox.channel === "threads") {
      const integrationRow = await integrationThreadsService.findByInboxId(
        contactInbox.inboxId,
      )

      if (!integrationRow) {
        throw new ChannelError(
          `Unable to find integration auth for channel: ${contactInbox.channel}`,
          ChannelErrorCategory.AUTH_FAILED,
          { code: INTEGRATION_AUTH_MISSING_CODE },
        )
      }

      return {
        ...integrationRow,
        auth: integrationRow.auth as AuthValue,
      }
    }

    if (contactInbox.channel === "sms") {
      const integrationRow = await findSmsIntegrationRow(contactInbox.inboxId)

      if (!integrationRow) {
        throw new ChannelError(
          `Unable to find integration auth for channel: ${contactInbox.channel}`,
          ChannelErrorCategory.AUTH_FAILED,
          { code: INTEGRATION_AUTH_MISSING_CODE },
        )
      }

      return integrationRow
    }

    const integrationTableByChannel: Partial<Record<string, string>> = {
      api: "IntegrationApi",
      instagram: "IntegrationInstagram",
      line: "IntegrationLine",
      messenger: "IntegrationMessenger",
      smtp: "IntegrationSmtp",
      telegram: "IntegrationTelegram",
      tiktok: "IntegrationTiktok",
      voice: "IntegrationVoice",
      webchat: "IntegrationWebchat",
      whatsapp: "IntegrationWhatsapp",
      zalo: "IntegrationZalo",
      zaloPersonal: "IntegrationZaloPersonal",
      tiktokPersonal: "IntegrationTiktokPersonal",
    }
    const integrationTable = integrationTableByChannel[contactInbox.channel]
    if (!integrationTable) {
      throw new ChannelError(
        `Unsupported integration channel: ${contactInbox.channel}`,
        ChannelErrorCategory.AUTH_FAILED,
        { code: "unsupported_channel" },
      )
    }

    const row = await integrationLookupRepository.findAuthByInboxId({
      modelName: integrationTable,
      inboxId: contactInbox.inboxId,
    })

    if (!row) {
      throw new ChannelError(
        `Unable to find integration auth for channel: ${contactInbox.channel}`,
        ChannelErrorCategory.AUTH_FAILED,
        { code: INTEGRATION_AUTH_MISSING_CODE },
      )
    }

    return row as IntegrationRow
  },
}

/** What locates a contact's integration: its channel and inbox, nothing else. */
export type ContactInboxRoute = Pick<ContactInboxModel, "channel" | "inboxId">

export type ResolvedIntegrationContext = {
  integration: ResolvedIntegration
  ctx: IntegrationContext
  integrationRow: Awaited<
    ReturnType<typeof integrationService.getIntegrationFromContactInbox>
  >
}

export async function resolveIntegrationContextFromContactInbox(args: {
  workspaceId: string
  contactInbox: ContactInboxRoute
}): Promise<ResolvedIntegrationContext> {
  let integration = getRegisteredIntegration(args.contactInbox.channel)
  if (!integration) {
    throw new SdkException(
      `No integration registered for channel: ${args.contactInbox.channel}`,
    )
  }

  const integrationRow =
    await integrationService.getIntegrationFromContactInbox(args.contactInbox)

  if (
    args.contactInbox.channel === "instagram" &&
    isInstagramViaFacebook(integrationRow)
  ) {
    integration = getRegisteredIntegration("instagramFacebook") ?? integration
  }

  return {
    integration,
    integrationRow,
    ctx: await buildContext({
      workspaceId: args.workspaceId,
      integrationType: args.contactInbox.channel,
      integration: integrationRow,
    }),
  }
}
