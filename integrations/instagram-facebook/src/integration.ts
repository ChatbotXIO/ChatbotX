import {
  buildFacebookDialogUrl,
  checkReusableMetaToken,
  HandleRequestType,
  Integration,
  type IntegrationDefinition,
  oauth2Auth,
  verifyGraphToken,
} from "@chatbotx.io/sdk"
import {
  isMetaMessageEchoOnlyWebhook,
  META_ECHO_FLAG,
} from "@chatbotx.io/utils/meta-webhook-echo"
import {
  debugToken,
  exchangeCodeForToken,
  getGrantedPermissions,
  getUserInstagramAccounts,
  INSTAGRAM_SCOPES,
  toAppAccessToken,
} from "./apis/auth"
import {
  exchangeLongLivedToken,
  subscribePageToInstagramWebhook,
  unsubscribePageFromInstagramWebhook,
} from "./apis/page"
import { getPostDetails } from "./apis/post"
import { DEFAULT_API_VERSION } from "./constants"
import { InstagramAPIException } from "./exception"
import { botHandlers } from "./handlers/bot"
import { commentHandlers } from "./handlers/comment"
import { contactHandlers } from "./handlers/contact"
import { conversationHandlers } from "./handlers/conversation"
import { messageHandlers } from "./handlers/message"
import { postHandlers } from "./handlers/post"
import { webhookHandler } from "./handlers/webhook"
import { isRevokedTokenError, isTemporaryGraphError } from "./lib/error-mapper"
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
  name: "instagramFacebook",
  connection: {
    kind: "channel",
    strategy: "oauth_redirect",
    multiAccount: true,
    configFields: [],
    authorizeUrl: ({ credential, callbackUrl, state }) => {
      const config = credential as InstagramConfig
      return buildFacebookDialogUrl({
        clientId: config.clientId,
        callbackUrl,
        scopes: INSTAGRAM_SCOPES,
        state,
        version: config.version,
      })
    },
    exchangeCode: async ({ code, callbackUrl, credential }) => {
      const config = credential as InstagramConfig
      const accessToken = await exchangeCodeForToken(config, code, callbackUrl)
      return oauth2Auth(config, callbackUrl, { accessToken })
    },
    reuseAuthorization: {
      // No `signInProviderId`: the Facebook sign-in login never asks for the
      // Instagram permissions, so its token cannot pass this check.
      checkAccessToken: ({ accessToken, credential }) =>
        checkReusableMetaToken({
          accessToken,
          credential: credential as InstagramConfig,
          requiredScopes: INSTAGRAM_SCOPES,
          debugToken,
          isTemporaryFailure: isTemporaryGraphError,
        }),
      buildAuth: ({ accessToken, credential, callbackUrl }) =>
        oauth2Auth(credential as InstagramConfig, callbackUrl, { accessToken }),
    },
    listCandidates: async ({ auth }) => {
      if (auth.authType !== "oauth2") {
        return []
      }

      const version = auth.version ?? DEFAULT_API_VERSION
      const accounts = await getUserInstagramAccounts(
        auth.tokens.accessToken,
        version,
      )
      // One lookup for the login; unknown (null) when it fails.
      const grantedScopes = await getGrantedPermissions(
        auth.tokens.accessToken,
        version,
      ).catch(() => null)
      return accounts.map((account) => ({
        sourceId: account.id,
        displayName: account.name,
        auth: oauth2Auth(
          auth,
          auth.redirectUrl,
          { accessToken: account.pageAccessToken },
          {
            igId: account.id,
            igName: account.name,
            pageId: account.pageId,
            version,
            username: account.username,
            grantedScopes,
          },
        ) satisfies InstagramAuthValue,
      }))
    },
    candidateToConfig: (auth) => ({
      pageId: auth.metadata.pageId,
      username: auth.metadata.username,
    }),
    describe: (auth) => ({
      sourceId: auth.metadata.igId,
      displayName: auth.metadata.igName,
    }),
    verify: verifyGraphToken<InstagramAuthValue>({
      label: "Instagram",
      debugToken,
      isRevoked: isRevokedTokenError,
    }),
    isRevokedTokenError,
    webhook: {
      subscribe: ({ auth }) =>
        subscribePageToInstagramWebhook({
          pageId: auth.metadata.pageId,
          accessToken: auth.tokens.accessToken,
          version: auth.metadata.version,
        }),
      unsubscribe: ({ auth }) =>
        unsubscribePageFromInstagramWebhook({
          pageId: auth.metadata.pageId,
          appAccessToken: toAppAccessToken(auth),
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
      pageId: auth.metadata.pageId,
      appAccessToken: `${auth.clientId}|${auth.clientSecret}`,
      version: auth.metadata.version,
    })
  },
  refreshAuth: async ({ auth }) => {
    const accessToken = await exchangeLongLivedToken(
      {
        clientId: auth.clientId,
        clientSecret: auth.clientSecret,
        version: auth.metadata.version,
      },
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
  IntegrationDefinition<InstagramConfig, InstagramAuthValue, InstagramActions>
>(config)
