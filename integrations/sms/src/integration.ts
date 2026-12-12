import {
  Integration,
  type IntegrationDefinition,
  probeVerify,
  SdkException,
} from "@chatbotx.io/sdk"
import {
  fetchTwilioAccount,
  removeNumberFromMessagingService,
  TwilioAuthError,
} from "@chatbotx.io/twilio"
import { messageHandlers } from "./handlers/message"
import {
  handleSmsTwilioWebhook,
  type SmsTwilioRequestConfig,
} from "./handlers/twilio-webhook"
import { twilioCredsFromSmsAuth } from "./lib/context"
import { logger } from "./lib/logger"
import type {
  SmsActions,
  SmsAuthValue,
  SmsConfig,
  SmsDisconnectAuth,
} from "./schema"

const isRevokedTokenError = (error: unknown): boolean =>
  error instanceof TwilioAuthError

const config: IntegrationDefinition<SmsConfig, SmsAuthValue, SmsActions> = {
  name: "sms",
  channels: {
    channel: {
      message: messageHandlers,
    },
  },
  actions: {},
  connection: {
    kind: "channel",
    // Numbers connect through the SMS feature's own procedures
    // (`integrationSmsService`), never the generic connect session.
    strategy: "self_serve",
    multiAccount: false,
    configFields: [],
    describe: () => {
      throw new Error(
        "SMS auth has no number identity; connect numbers through the SMS connect procedures",
      )
    },
    verify: async ({ auth }) =>
      await probeVerify(
        async () =>
          await fetchTwilioAccount(await twilioCredsFromSmsAuth(auth)),
        { label: "Twilio credentials", isRevoked: isRevokedTokenError },
      ),
    isRevokedTokenError,
  },
  // Twilio's inbound/status webhooks. The builder route resolves the service
  // and passes a `SmsTwilioRequestConfig`; the body is Twilio's form post.
  handleRequest: async ({ config, req, queue }) => {
    const c = config as unknown as SmsTwilioRequestConfig
    if (!queue) {
      throw new SdkException("SMS webhook needs a queue")
    }
    const params = Object.fromEntries(new URLSearchParams(await req.text()))
    return await handleSmsTwilioWebhook({ config: c, params, queue })
  },
  // Workspace teardown passes the service row's auth plus `smsNumber` (see
  // `SmsDisconnectAuth`). Best effort and never throws: the number leaves the
  // Messaging Service pool and teardown goes on. Its own SMS/Voice settings
  // are never touched.
  disconnect: async (auth) => {
    const { smsNumber } = auth as SmsDisconnectAuth
    if (!smsNumber) {
      return
    }
    try {
      await removeNumberFromMessagingService(
        await twilioCredsFromSmsAuth(auth as SmsDisconnectAuth),
        smsNumber.messagingServiceSid,
        smsNumber.providerNumberId,
      )
    } catch (error) {
      logger.warn(
        { err: error, providerNumberId: smsNumber.providerNumberId },
        "SMS disconnect: could not remove the number from its Messaging Service",
      )
    }
  },
}

export const integration = new Integration<
  IntegrationDefinition<SmsConfig, SmsAuthValue, SmsActions>
>(config)
