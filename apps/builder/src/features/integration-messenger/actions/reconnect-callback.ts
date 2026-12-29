import {
  connectionStateService,
  messengerIntegrationService,
  publishDestinationService,
  userService,
} from "@chatbotx.io/business"
import { ChatbotXException } from "@chatbotx.io/business/errors"
import type { MessengerAuthValue } from "@chatbotx.io/integration-messenger"
import {
  debugToken,
  exchangeCodeForToken,
  getFacebookUser,
  getUserPages,
  integration as messengerChannelIntegration,
} from "@chatbotx.io/integration-messenger"
import {
  ensureMessengerWhitelistedDomain,
  exchangeLongLivedToken,
  scopesToPageSubscribeFields,
  subscribePageToAppWebhook,
} from "@chatbotx.io/integration-messenger/apis/page"
import { AuthType, toAppAccessToken } from "@chatbotx.io/sdk"
import { normalizeError } from "universal-error-normalizer"
import { seedReconnectBranding } from "@/features/channel-connect/lib/branding-follow-ups"
import { buildFacebookUserAuth } from "@/features/channel-connect/lib/facebook-user-auth"
import { runReconnectFanOut } from "@/features/channel-connect/lib/reconnect-fan-out"
import type { ReconnectResult } from "@/lib/channel-reconnect"
import { lookupIntegrationUserInfo } from "@/lib/integration-user-info"
import { logger } from "@/lib/log"

/**
 * Complete an OAuth reconnect for an existing Messenger integration: the user
 * re-authorized the Facebook app, so exchange the code for a user token, find
 * the already-connected page among the user's pages (matched by the stored
 * `pageId` — never by anything from OAuth state) and store its fresh token.
 * The page-select screen is skipped entirely.
 */
export async function reconnectMessengerHandler(props: {
  credentialConfig: { clientId: string; clientSecret: string; version: string }
  workspaceId: string
  integrationId: string
  userId: string
  code: string
  callbackUrl: string
}): Promise<ReconnectResult> {
  // Rows written after this moment belong to a newer authorization: a delayed
  // fan-out never overwrites them.
  const authorizedAt = new Date()
  const integrationMessenger =
    await messengerIntegrationService.findByIdForWorkspace({
      id: props.integrationId,
      workspaceId: props.workspaceId,
    })
  if (!integrationMessenger) {
    return { status: "error", reason: "notFound" }
  }

  try {
    const shortLivedToken = await exchangeCodeForToken(
      props.credentialConfig,
      props.code,
      props.callbackUrl,
    )
    const userToken = await exchangeLongLivedToken(
      props.credentialConfig,
      shortLivedToken,
    ).catch((error) => {
      logger.warn(
        { err: error },
        "Messenger long-lived token exchange failed during reconnect, using short-lived token",
      )
      return shortLivedToken
    })

    const { pages } = await getUserPages(
      userToken,
      props.credentialConfig.version,
    )
    const page = pages.find(
      (userPage) =>
        userPage.id === integrationMessenger.pageId && userPage.access_token,
    )
    if (!page?.access_token) {
      return { status: "error", reason: "pageNotFound" }
    }

    const pageToken = await exchangeLongLivedToken(
      props.credentialConfig,
      page.access_token,
    )

    // Best-effort: a failed lookup only leaves `userInfo` untouched.
    const userInfo = await lookupIntegrationUserInfo({
      workspaceId: props.workspaceId,
      userAccessToken: userToken,
      existingAvatar: integrationMessenger.userInfo?.avatar,
      fetchUser: () =>
        getFacebookUser(userToken, props.credentialConfig.version),
    })

    const auth: MessengerAuthValue = {
      authType: AuthType.oauth2,
      clientId: props.credentialConfig.clientId,
      clientSecret: props.credentialConfig.clientSecret,
      redirectUrl: "",
      version: props.credentialConfig.version,
      tokens: {
        accessToken: pageToken,
      },
      metadata: {
        pageId: integrationMessenger.pageId,
        pageName: page.name,
        version: props.credentialConfig.version,
      },
    }

    // The user-level token, as the connect route's SSO reuse stores it.
    await userService.recordConnectionAuthorization({
      userId: props.userId,
      provider: "messenger",
      auth: buildFacebookUserAuth(
        props.credentialConfig,
        userToken,
        props.callbackUrl,
      ),
      phase: "reconnectValidated",
      workspaceId: props.workspaceId,
      // The signed-in user's own browser finished this reconnect.
      verifiedActor: true,
    })

    // Read before the commit: the granted scopes are stored with the new token,
    // and they decide which webhook fields the page is re-subscribed to.
    // Re-subscribe the page to exactly the webhook fields its reconnected
    // token's scopes support (a plain reconnect would otherwise re-subscribe
    // with only the base fields and silently drop `leadgen` delivery for any
    // Facebook Lead Ads automation on this page). The app access token is
    // mandatory: Facebook rejects a page token inspecting itself, which would
    // land in the base-fields fallback below and drop `leadgen` anyway.
    // Best-effort otherwise — a failed check falls back to the base fields, so
    // log it rather than failing the whole reconnect.
    const debug = await debugToken({
      inputToken: pageToken,
      appAccessToken: toAppAccessToken(props.credentialConfig),
      version: props.credentialConfig.version,
    }).catch((error) => {
      logger.warn(
        { err: error, pageId: integrationMessenger.pageId },
        "Messenger debug_token failed during reconnect; subscribing base webhook fields only (leadgen delivery may be dropped)",
      )
      return
    })

    // DB write before the webhook subscription (matching the connect flow) so
    // a failed write never leaves the webhook re-bound while the stored auth
    // still holds the stale token (see `commitReconnect`'s doc for the
    // transaction rationale).
    await connectionStateService.commitReconnect({
      inboxId: integrationMessenger.inboxId,
      workspaceId: props.workspaceId,
      auth,
      writeAuth: async (tx) => {
        await messengerIntegrationService.updateAuth({
          id: integrationMessenger.id,
          workspaceId: props.workspaceId,
          auth,
          name: page.name,
          ...(userInfo ? { userInfo } : {}),
          // Checked in the write itself: a reconnect started before the Page
          // was converted must not put a login's token over a pasted one.
          oauthOnly: true,
          tx,
        })
        await publishDestinationService.captureInboxScopes(
          {
            grantedScopes: debug?.scopes ?? null,
            inboxId: integrationMessenger.inboxId,
            publisherKey: "facebook",
            workspaceId: props.workspaceId,
          },
          tx,
        )
      },
    })

    const { appUrl } = await seedReconnectBranding({
      workspaceId: props.workspaceId,
      integrationId: props.integrationId,
      channel: "messenger",
      integrationRow: { ...integrationMessenger, auth },
      integration: messengerChannelIntegration,
      integrationType: "messenger",
      persistBrandingMenu: integrationMessenger.persistentMenus.length
        ? undefined
        : (entry) =>
            messengerIntegrationService.seedPersistentMenu({
              id: integrationMessenger.id,
              entry,
            }),
      logLabel: "Messenger",
    })

    // Re-subscribe the page to exactly the webhook fields its reconnected
    // token's scopes support (see the comment where `debug` is read above).
    await subscribePageToAppWebhook({
      pageId: integrationMessenger.pageId,
      accessToken: pageToken,
      version: props.credentialConfig.version,
      subscribedFields: scopesToPageSubscribeFields(debug?.scopes).join(","),
      includeMarketingMessages: true,
    })

    await ensureMessengerWhitelistedDomain({
      appUrl,
      ctx: {
        auth,
        platform: {
          appUrl,
          publicRealtimeUrl: "",
          storageUrl: "",
          publishGuestRealtimeEvent: async () => undefined,
        },
        storagePrefix: "",
      },
    }).catch((error) => {
      logger.warn(
        {
          err: normalizeError(error),
          workspaceId: props.workspaceId,
          integrationId: props.integrationId,
          action: "ensureMessengerWhitelistedDomain",
          reason: "messengerReconnectProfileSyncFailed",
        },
        "Messenger whitelist refresh failed during reconnect",
      )
    })

    // The same Facebook login manages other Pages of this workspace: refresh
    // their tokens too, so one reconnect fixes every Page of the login.
    await runReconnectFanOut({
      authorizedAt,
      clientId: props.credentialConfig.clientId,
      facebookUserId: userInfo?.userId,
      grantedScopes: debug?.scopes ?? null,
      kinds: ["messenger", "instagramFacebook"],
      pages: pages.flatMap((userPage) =>
        userPage.access_token
          ? [{ accessToken: userPage.access_token, id: userPage.id }]
          : [],
      ),
      selectedIntegrationId: integrationMessenger.id,
      workspaceId: props.workspaceId,
    })

    return { status: "success" }
  } catch (error) {
    // The Page was converted to a System User token while this login was open.
    if (
      error instanceof ChatbotXException &&
      error.code === "connectionManualTokenUpdateRequired"
    ) {
      return { status: "error", reason: "systemUserPage" }
    }
    logger.error({ err: error }, "Failed to reconnect Messenger integration")
    return { status: "error", reason: "failed" }
  }
}
