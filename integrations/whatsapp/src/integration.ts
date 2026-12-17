import {
  HandleRequestType,
  Integration,
  type IntegrationDefinition,
  probeVerify,
  SdkException,
} from "@chatbotx.io/sdk"
import { exchangeLongLivedToken } from "./api/auth"
import { getCallingSettings, updateCallingSettings } from "./api/calling"
import {
  deleteFlow,
  deleteFlowDraft,
  getFlowAssets,
  getFlowPreview,
  getFlowResponseFields,
  publishFlowDraft,
  publishFlowJson,
} from "./api/flow"
import {
  findConversationalAutomation,
  updateConversationalAutomation,
} from "./api/phone-number"
import { listFlows, listMessageTemplates } from "./api/waba"
import { subscribeWebhook, unsubscribeWebhook } from "./api/webhook"
import { uploadMedia, verifyAccessToken } from "./client"
import { botHandlers } from "./handlers/bot"
import { conversationHandlers } from "./handlers/conversation"
import { messageHandlers } from "./handlers/message"
import { webhookHandler } from "./handlers/webhook"
import { isRevokedTokenError } from "./lib/error-mapper"
import { whatsappWebhookEcho } from "./lib/webhook-echo"
import type {
  WhatsappActions,
  WhatsappAuthValue,
  WhatsappConfig,
} from "./schema"

const config: IntegrationDefinition<
  WhatsappConfig,
  WhatsappAuthValue,
  WhatsappActions
> = {
  name: "whatsapp",
  // No typingIndicatorExpiresAfterMs: WhatsApp shows typing once per incoming
  // message (up to ~25 s) and ignores a repeat on a message already read, so a
  // refresh job would only cost a lookup and an API call.
  deliveryReceipts: true,
  webhookEcho: whatsappWebhookEcho,
  channels: {
    channel: {
      message: messageHandlers,
      conversation: conversationHandlers,
      bot: botHandlers,
    },
  },
  actions: {
    verifyAccessToken: async ({ ctx }) => await verifyAccessToken(ctx.auth),
    uploadMedia: async ({ ctx, file }) => await uploadMedia(ctx.auth, file),
    listMessageTemplates: async ({ ctx }) =>
      await listMessageTemplates(ctx.auth),
    listFlows: async ({ ctx }) => await listFlows(ctx),
    getFlowAssets: async ({ ctx, params }) =>
      await getFlowAssets({
        auth: ctx.auth,
        flowSourceId: params.flowSourceId,
      }),
    getFlowResponseFields: async ({ ctx, params }) =>
      await getFlowResponseFields({
        auth: ctx.auth,
        flowSourceId: params.flowSourceId,
      }),
    publishFlowJson: async ({ ctx, params }) =>
      await publishFlowJson({ auth: ctx.auth, params }),
    publishFlowDraft: async ({ ctx, params }) =>
      await publishFlowDraft({ auth: ctx.auth, flowId: params.flowSourceId }),
    getFlowPreview: async ({ ctx, params }) =>
      await getFlowPreview({ auth: ctx.auth, flowId: params.flowSourceId }),
    deleteFlow: async ({ ctx, params }) =>
      await deleteFlow({ auth: ctx.auth, flowId: params.flowSourceId }),
    deleteFlowDraft: async ({ ctx, params }) =>
      await deleteFlowDraft({ auth: ctx.auth, flowId: params.flowSourceId }),
    findConversationalAutomation: async ({ ctx }) =>
      await findConversationalAutomation(ctx.auth),
    updateConversationalAutomation: async ({ ctx, data }) =>
      await updateConversationalAutomation(ctx.auth, data),
    getCallingSettings: async ({ ctx }) => await getCallingSettings(ctx.auth),
    updateCallingSettings: async ({ ctx, data }) =>
      await updateCallingSettings(ctx.auth, data),
  },
  connection: {
    kind: "channel",
    strategy: "self_serve",
    multiAccount: false,
    configFields: [],
    describe: (auth) => ({
      sourceId: auth.metadata.phoneNumber.id,
      displayName:
        auth.metadata.phoneNumber.verified_name ||
        auth.metadata.phoneNumber.display_phone_number ||
        "WhatsApp",
    }),
    verify: async ({ auth }) =>
      await probeVerify(() => verifyAccessToken(auth), {
        label: "WhatsApp connection",
        expiresAt: auth.tokens.expiresAt,
        isRevoked: isRevokedTokenError,
      }),
    isRevokedTokenError,
    webhook: {
      subscribe: async ({ auth }) => await subscribeWebhook({ auth }),
      unsubscribe: async ({ auth }) => await unsubscribeWebhook({ auth }),
    },
  },
  handleRequest: async (props) => {
    const segments = new URL(props.req.url).pathname.split("/")

    if (segments.includes(HandleRequestType.webhook)) {
      return await webhookHandler(props)
    }

    throw new SdkException(
      `Handler: ${props.req.method} ${props.req.url} is not implemented`,
    )
  },
  disconnect: async (auth: WhatsappAuthValue): Promise<void> => {
    await unsubscribeWebhook({ auth })
  },
  refreshAuth: async ({ auth }) => {
    const accessToken = await exchangeLongLivedToken(
      { clientId: auth.clientId, clientSecret: auth.clientSecret },
      auth.tokens.accessToken,
    )
    return {
      ...auth,
      tokens: {
        ...auth.tokens,
        accessToken,
      },
    }
  },
}

export const integration = new Integration<
  IntegrationDefinition<WhatsappConfig, WhatsappAuthValue, WhatsappActions>
>(config)
