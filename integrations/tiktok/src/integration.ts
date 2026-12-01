import {
  HandleRequestType,
  Integration,
  type IntegrationDefinition,
  oauth2Auth,
  probeVerify,
} from "@chatbotx.io/sdk"
import { exchangeCodeForToken } from "./apis/auth"
import { listTiktokComments } from "./apis/comment"
import { getUserInfo } from "./apis/user"
import { TiktokAPIException } from "./exception"
import { callbackHandler } from "./handlers/callback"
import { commentHandlers } from "./handlers/comment"
import { contactHandlers } from "./handlers/contact"
import { conversationHandlers } from "./handlers/conversation"
import { messageHandlers } from "./handlers/message"
import { postHandlers } from "./handlers/post"
import { webhookHandler } from "./handlers/webhook"
import { isRevokedTokenError } from "./lib/error-mapper"
import { refreshTiktokAuth } from "./lib/refresh-auth"
import { assertTiktokGrant, tiktokRequestedScopes } from "./lib/scopes"
import { buildTokenTimestamps } from "./lib/token-utils"
import { tiktokWebhookEcho } from "./lib/webhook-echo"
import type { TiktokActions, TiktokAuthValue, TiktokConfig } from "./schema"

const config: IntegrationDefinition<
  TiktokConfig,
  TiktokAuthValue,
  TiktokActions
> = {
  name: "tiktok",
  channels: {
    channel: {
      message: messageHandlers,
      conversation: conversationHandlers,
      contact: contactHandlers,
      comment: commentHandlers,
      post: postHandlers,
    },
  },
  actions: {
    listComments: async ({ ctx, input }) =>
      await listTiktokComments(ctx.auth.tokens.accessToken, {
        ...input,
        businessId: ctx.auth.metadata.openId,
      }),
  },
  connection: {
    kind: "channel",
    strategy: "oauth_redirect",
    multiAccount: false,
    configFields: [],
    authorizeUrl: ({ credential, callbackUrl, state }) => {
      const config = credential as TiktokConfig
      const params = new URLSearchParams({
        client_key: config.clientId,
        response_type: "code",
        scope: tiktokRequestedScopes(config.features),
        redirect_uri: callbackUrl,
        disable_auto_auth: "1",
        state,
      })
      return `https://www.tiktok.com/v2/auth/authorize/?${params.toString()}`
    },
    exchangeCode: async ({ code, callbackUrl, credential }) => {
      const config = credential as TiktokConfig
      const tokenResponse = await exchangeCodeForToken(
        {
          clientId: config.clientId,
          clientSecret: config.clientSecret,
          redirectUrl: callbackUrl,
        },
        code,
      )
      const grant = assertTiktokGrant(tokenResponse.scope, config.features)

      const userInfo = await getUserInfo({
        accessToken: tokenResponse.access_token,
      })

      return oauth2Auth(
        config,
        callbackUrl,
        {
          accessToken: tokenResponse.access_token,
          refreshToken: tokenResponse.refresh_token,
          ...buildTokenTimestamps(
            tokenResponse.expires_in,
            tokenResponse.refresh_expires_in,
          ),
        },
        {
          openId: tokenResponse.open_id,
          username: userInfo.username,
          displayName: userInfo.display_name,
          scopes: grant.scopes,
          features: grant.features,
        },
      ) satisfies TiktokAuthValue
    },
    describe: (auth) => ({
      sourceId: auth.metadata.openId,
      displayName:
        auth.metadata.displayName || auth.metadata.username || "TikTok",
    }),
    verify: async ({ auth }) =>
      await probeVerify(
        () => getUserInfo({ accessToken: auth.tokens.accessToken }),
        {
          label: "TikTok connection",
          expiresAt: auth.tokens.expiresAt,
          isRevoked: isRevokedTokenError,
        },
      ),
    isRevokedTokenError,
  },
  refreshAuth: async ({ auth }) => await refreshTiktokAuth(auth),
  webhookEcho: tiktokWebhookEcho,
  handleRequest: async (props) => {
    const segments = new URL(props.req.url).pathname.split("/")
    const action = segments.pop()

    switch (action) {
      case HandleRequestType.webhook:
        return await webhookHandler(props)
      case HandleRequestType.callback:
        return await callbackHandler(props)
      default:
        throw new TiktokAPIException(
          `${props.req.method} ${props.req.url} is not implemented`,
        )
    }
  },
  disconnect: async (_auth: TiktokAuthValue): Promise<void> => {
    // TikTok webhooks are configured in the developer portal — nothing to call
  },
}

export const integration = new Integration<
  IntegrationDefinition<TiktokConfig, TiktokAuthValue, TiktokActions>
>(config)
