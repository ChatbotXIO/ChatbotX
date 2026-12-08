import {
  Integration,
  type IntegrationDefinition,
  probeVerify,
  SdkException,
} from "@chatbotx.io/sdk"
import { zaloPersonalActions } from "./actions"
import { contactHandlers } from "./handlers/contact"
import { conversationHandlers } from "./handlers/conversation"
import { receiveMessage } from "./handlers/message/incoming-message"
import { sendFlowStep, sendMessage } from "./handlers/message/outgoing-message"
import { forgetZaloApi } from "./lib/client"
import { isZaloPersonalSessionError } from "./lib/error-mapper"
import type {
  ZaloPersonalActions,
  ZaloPersonalAuthValue,
  ZaloPersonalConfig,
} from "./schema"

export const ZALO_PERSONAL_INTEGRATION_NAME = "zaloPersonal"

const config: IntegrationDefinition<
  ZaloPersonalConfig,
  ZaloPersonalAuthValue,
  ZaloPersonalActions
> = {
  name: ZALO_PERSONAL_INTEGRATION_NAME,
  channels: {
    channel: {
      message: { receiveMessage, sendMessage, sendFlowStep },
      conversation: conversationHandlers,
      contact: contactHandlers,
    },
  },
  actions: zaloPersonalActions,
  connection: {
    kind: "channel",
    // Connected by a QR scan the worker drives, never by pasted credentials:
    // the dedicated `zaloPersonal.startQrLogin` API is the only way in.
    strategy: "self_serve",
    multiAccount: false,
    configFields: [],
    describe: (auth) => ({
      sourceId: auth.zaloUserId,
      displayName: "Zalo",
    }),
    verify: async ({ auth }) =>
      await probeVerify(() => zaloPersonalActions.verifySession({ auth }), {
        label: "Zalo personal account",
        isRevoked: isZaloPersonalSessionError,
      }),
    isRevokedTokenError: isZaloPersonalSessionError,
  },
  // Zalo pushes nothing over HTTP: messages arrive on the worker's listener.
  handleRequest: () => {
    throw new SdkException("Zalo personal accounts have no webhook")
  },
  // Zalo Web has no logout call; forgetting the cached login is all there is.
  // The stored session is removed with the integration row.
  disconnect: (auth) => {
    forgetZaloApi(auth.zaloUserId)
    return Promise.resolve()
  },
}

export const integration = new Integration<
  IntegrationDefinition<
    ZaloPersonalConfig,
    ZaloPersonalAuthValue,
    ZaloPersonalActions
  >
>(config)
