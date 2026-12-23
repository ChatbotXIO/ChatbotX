import {
  Integration,
  type IntegrationDefinition,
  probeVerify,
  SdkException,
} from "@chatbotx.io/sdk"
import { tiktokPersonalActions } from "./actions"
import { contactHandlers } from "./handlers/contact"
import { receiveMessage } from "./handlers/message/incoming-message"
import { sendFlowStep, sendMessage } from "./handlers/message/outgoing-message"
import { forgetTiktokApi } from "./lib/client"
import { isTiktokPersonalSessionError } from "./lib/error-mapper"
import type {
  TiktokPersonalActions,
  TiktokPersonalAuthValue,
  TiktokPersonalConfig,
} from "./schema"

export const TIKTOK_PERSONAL_INTEGRATION_NAME = "tiktokPersonal"

const config: IntegrationDefinition<
  TiktokPersonalConfig,
  TiktokPersonalAuthValue,
  TiktokPersonalActions
> = {
  name: TIKTOK_PERSONAL_INTEGRATION_NAME,
  channels: {
    channel: {
      message: { receiveMessage, sendMessage, sendFlowStep },
      contact: contactHandlers,
    },
  },
  actions: tiktokPersonalActions,
  connection: {
    kind: "channel",
    // Connected by a QR scan the worker drives, never by pasted credentials:
    // the dedicated `tiktokPersonal.startQrLogin` API is the only way in.
    strategy: "self_serve",
    multiAccount: false,
    configFields: [],
    describe: (auth) => ({
      sourceId: auth.tiktokUserId,
      displayName: "TikTok",
    }),
    verify: async ({ auth }) =>
      await probeVerify(() => tiktokPersonalActions.verifySession({ auth }), {
        label: "TikTok personal account",
        isRevoked: isTiktokPersonalSessionError,
      }),
    isRevokedTokenError: isTiktokPersonalSessionError,
  },
  // TikTok pushes nothing over HTTP: messages arrive on the worker's listener.
  handleRequest: () => {
    throw new SdkException("TikTok personal accounts have no webhook")
  },
  // TikTok Web logout would sign the person out of TikTok in that session
  // only; forgetting the cached login is all there is. The stored session is
  // removed with the integration row.
  disconnect: (auth) => {
    forgetTiktokApi(auth.tiktokUserId)
    return Promise.resolve()
  },
}

export const integration = new Integration<
  IntegrationDefinition<
    TiktokPersonalConfig,
    TiktokPersonalAuthValue,
    TiktokPersonalActions
  >
>(config)
