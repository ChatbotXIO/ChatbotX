import {
  Integration,
  type IntegrationDefinition,
  probeVerify,
  SdkException,
} from "@chatbotx.io/sdk"
import { conversationHandlers } from "./handlers/conversation"
import { messageHandlers } from "./handlers/message"
import {
  handleTwilioWebhook,
  type VoiceTwilioRequestConfig,
} from "./handlers/twilio-webhook"
import { twilioCredsFromAuth } from "./lib/context"
import type { VoiceActions, VoiceAuthValue, VoiceConfig } from "./schema"
import { fetchTwilioAccount, TwilioAuthError } from "./twilio/api"
import { restoreVoiceNumber, type VoiceDisconnectAuth } from "./twilio/restore"
import { speakModeFromTag } from "./twilio/twiml"

const isRevokedTokenError = (error: unknown): boolean =>
  error instanceof TwilioAuthError

const config: IntegrationDefinition<VoiceConfig, VoiceAuthValue, VoiceActions> =
  {
    name: "voice",
    channels: {
      channel: {
        message: messageHandlers,
        conversation: conversationHandlers,
      },
    },
    actions: {},
    connection: {
      kind: "channel",
      // Numbers connect through the voice feature's own procedures
      // (`voiceIntegrationService.connectTwilioNumbers`), never the generic
      // connect session: one Twilio account fans out to one inbox per number.
      strategy: "self_serve",
      multiAccount: false,
      configFields: [],
      describe: () => {
        throw new Error(
          "Voice auth has no number identity; connect numbers through the voice connect procedures",
        )
      },
      verify: async ({ auth }) =>
        await probeVerify(
          async () => await fetchTwilioAccount(await twilioCredsFromAuth(auth)),
          { label: "Twilio credentials", isRevoked: isRevokedTokenError },
        ),
      isRevokedTokenError,
    },
    // The Twilio webhook state machine (voice/gather/next/silence/status).
    // The builder route resolves the inbox and passes a
    // `VoiceTwilioRequestConfig`; the body is Twilio's form post.
    handleRequest: async ({ config, req, queue }) => {
      const c = config as unknown as VoiceTwilioRequestConfig
      if (!queue) {
        throw new SdkException("Voice webhook needs a queue")
      }
      const params = Object.fromEntries(new URLSearchParams(await req.text()))
      return await handleTwilioWebhook({
        action: c.action,
        params,
        speakMode: speakModeFromTag(new URL(req.url).searchParams.get("m")),
        config: c,
        queue,
        now: c.now ?? Date.now(),
        loadPendingChallenge: c.loadPendingChallenge,
      })
    },
    // Workspace teardown passes the row's auth plus `voiceNumber` (see
    // `VoiceDisconnectAuth`) and the number goes back on its previous config.
    // Best effort: `restoreVoiceNumber` never throws, so teardown goes on.
    // Plain auth (no number) has nothing to restore.
    disconnect: async (auth) => {
      const { voiceNumber } = auth as VoiceDisconnectAuth
      if (voiceNumber) {
        await restoreVoiceNumber({ auth, number: voiceNumber })
      }
    },
  }

export const integration = new Integration<
  IntegrationDefinition<VoiceConfig, VoiceAuthValue, VoiceActions>
>(config)
