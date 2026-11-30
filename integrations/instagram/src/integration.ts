import {
  HandleRequestType,
  Integration,
  type IntegrationDefinition,
  oauth2Auth,
  probeVerify,
} from "@chatbotx.io/sdk"
import {
  isMetaMessageEchoOnlyWebhook,
  META_ECHO_FLAG,
} from "@chatbotx.io/utils/meta-webhook-echo"
import { exchangeCodeForToken, fetchInstagramAccount } from "./apis/auth"
import {
  refreshLongLivedToken,
  subscribePageToInstagramWebhook,
  unsubscribePageFromInstagramWebhook,
} from "./apis/page"
import { getPostDetails } from "./apis/post"
import { INSTAGRAM_BUSINESS_SCOPES, INSTAGRAM_FORCE_REAUTH } from "./constants"
import { InstagramAPIException } from "./exception"
import { botHandlers } from "./handlers/bot"
import { commentHandlers } from "./handlers/comment"
import { contactHandlers } from "./handlers/contact"
import { conversationHandlers } from "./handlers/conversation"
import { messageHandlers } from "./handlers/message"
import { postHandlers } from "./handlers/post"
import { webhookHandler } from "./handlers/webhook"
import { isRevokedTokenError } from "./lib/error-mapper"
import type {
  InstagramActions,
  InstagramAuthValue,
  InstagramConfig,
} from "./schema"

const config: IntegrationDefinition<
  InstagramConfig,
  InstagramAuthValue,
  InstagramActions
> = {
  name: "instagram",
  connection: {
    kind: "channel",
    strategy: "oauth_redirect",
    multiAccount: false,
    configFields: [],
    authorizeUrl: ({ credential, callbackUrl, state }) => {
      const config = credential as InstagramConfig
      const params = new URLSearchParams({
        client_id: config.clientId,
        redirect_uri: callbackUrl,
        response_type: "code",
        state,
        scope: INSTAGRAM_BUSINESS_SCOPES.join(","),
        force_reauth: INSTAGRAM_FORCE_REAUTH,
      })
      return `https://www.instagram.com/oauth/authorize?${params.toString()}`
    },
    exchangeCode: async ({ code, callbackUrl, credential }) => {
      const config = credential as InstagramConfig
      const { accessToken, grantedScopes } = await exchangeCodeForToken(
        config,
        code,
        callbackUrl,
      )
      const account = await fetchInstagramAccount(accessToken)
      if (!account) {
        throw new Error(
          "Instagram account is not a supported Business/Creator account.",
        )
      }
      return oauth2Auth(
        config,
        callbackUrl,
        { accessToken },
        {
          igId: account.userId,
          igName: account.name,
          pageId: account.id,
          version: config.version,
          username: account.username,
          grantedScopes,
        },
      ) satisfies InstagramAuthValue
    },
    candidateToConfig: (auth) => ({
      pageId: auth.metadata.pageId,
      username: auth.metadata.username,
    }),
    describe: (auth) => ({
      sourceId: auth.metadata.igId,
      displayName: auth.metadata.igName,
    }),
    verify: async ({ auth }) =>
      await probeVerify(
        async () => {
          const account = await fetchInstagramAccount(auth.tokens.accessToken)
          if (!account || account.userId !== auth.metadata.igId) {
            throw new Error("Instagram account could not be verified")
          }
        },
        {
          label: "Instagram connection",
          expiresAt: auth.tokens.expiresAt,
          isRevoked: isRevokedTokenError,
        },
      ),
    isRevokedTokenError,
    webhook: {
      subscribe: ({ auth }) =>
        subscribePageToInstagramWebhook({
          igId: auth.metadata.pageId,
          accessToken: auth.tokens.accessToken,
          version: auth.metadata.version,
        }),
      unsubscribe: ({ auth }) =>
        unsubscribePageFromInstagramWebhook({
          igId: auth.metadata.pageId,
          accessToken: auth.tokens.accessToken,
          version: auth.metadata.version,
        }),
    },
  },
  channels: {
    channel: {
      message: messageHandlers,
      comment: commentHandlers,
      conversation: conversationHandlers,
      contact: contactHandlers,
      bot: botHandlers,
      post: postHandlers,
    },
  },
  actions: {
    getPostDetails,
  },
  webhookEcho: {
    markers: [META_ECHO_FLAG],
    isEchoOnly: isMetaMessageEchoOnlyWebhook,
  },
  handleRequest: async (props) => {
    const segments = new URL(props.req.url).pathname.split("/")
    const action = segments.pop()

    switch (action) {
      case HandleRequestType.webhook:
        return await webhookHandler(props)
      default:
        throw new InstagramAPIException(
          `${props.req.method} ${props.req.url} is not implemented`,
        )
    }
  },
  disconnect: async (auth: InstagramAuthValue): Promise<void> => {
    await unsubscribePageFromInstagramWebhook({
      igId: auth.metadata.pageId,
      accessToken: auth.tokens.accessToken,
      version: auth.metadata.version,
    })
  },
  refreshAuth: async ({ auth }) => {
    const refreshed = await refreshLongLivedToken(auth.tokens.accessToken)
    return {
      ...auth,
      tokens: {
        ...auth.tokens,
        accessToken: refreshed.access_token,
        expiresAt: new Date(
          Date.now() + refreshed.expires_in * 1000,
        ).toISOString(),
      },
    }
  },
}

export const integration = new Integration<
  IntegrationDefinition<InstagramConfig, InstagramAuthValue, InstagramActions>
>(config)
