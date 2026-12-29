import {
  connectionStateService,
  instagramIntegrationService,
  publishDestinationService,
  userService,
} from "@chatbotx.io/business"
import type { InstagramAuthValue } from "@chatbotx.io/integration-instagram"
import {
  getInstagramAccount,
  getUnifiedInstagramAccounts,
  type InstagramAccount,
  integration as instagramChannelIntegration,
  subscribePageToInstagramWebhook,
} from "@chatbotx.io/integration-instagram"
import {
  getFacebookUser,
  getGrantedPermissions,
  getUserInstagramAccounts,
  integration as instagramFacebookChannelIntegration,
  subscribePageToInstagramWebhook as subscribeFacebookPageToInstagramWebhook,
} from "@chatbotx.io/integration-instagram-facebook"
import { AuthType } from "@chatbotx.io/sdk"
import { seedReconnectBranding } from "@/features/channel-connect/lib/branding-follow-ups"
import { buildFacebookUserAuth } from "@/features/channel-connect/lib/facebook-user-auth"
import { runReconnectFanOut } from "@/features/channel-connect/lib/reconnect-fan-out"
import type { ReconnectResult } from "@/lib/channel-reconnect"
import {
  buildIntegrationUserInfo,
  lookupIntegrationUserInfo,
} from "@/lib/integration-user-info"
import { logger } from "@/lib/log"

/**
 * The account behind a freshly exchanged token that matches the stored
 * `igId`: the one account a direct Instagram Login token belongs to, or one of
 * the accounts a Unified Login system-user token was assigned.
 */
const findReconnectedAccount = async (props: {
  igId: string
  loginType: "direct" | "unified"
  userToken: string
  version: string
}): Promise<InstagramAccount | undefined> => {
  if (props.loginType === "unified") {
    const accounts = await getUnifiedInstagramAccounts(
      props.userToken,
      props.version,
    )
    return accounts.find((account) => account.userId === props.igId)
  }
  const account = await getInstagramAccount(props.userToken)
  return account?.userId === props.igId ? account : undefined
}

/**
 * Complete an OAuth reconnect for an Instagram integration connected through
 * the `instagram` credential (`type === "instagram"`): the direct Instagram
 * Login, or Meta Unified Login when the credential holds a Unified Login
 * configuration (`loginType`, decided by the callback from the same
 * credential the authorize URL used). The freshly authorized account must be
 * the one already stored (matched by `igId` — never by anything from OAuth
 * state); its token replaces the stored one. The account-select screen is
 * skipped entirely.
 */
export async function reconnectInstagramHandler(props: {
  credentialConfig: { clientId: string; clientSecret: string; version: string }
  workspaceId: string
  integrationId: string
  userId: string
  userToken: string
  /** What the Business Login code exchange reported; null when it did not. */
  grantedScopes: string[] | null
  loginType: "direct" | "unified"
  /** Unified Login only: the business the system-user token belongs to. */
  clientBusinessId?: string
}): Promise<ReconnectResult> {
  const integrationInstagram =
    await instagramIntegrationService.findByIdForWorkspace({
      id: props.integrationId,
      workspaceId: props.workspaceId,
    })
  if (integrationInstagram?.type !== "instagram") {
    return { status: "error", reason: "notFound" }
  }

  try {
    const account = await findReconnectedAccount({
      igId: integrationInstagram.igId,
      loginType: props.loginType,
      userToken: props.userToken,
      version: props.credentialConfig.version,
    })
    if (!account) {
      return { status: "error", reason: "accountNotFound" }
    }
    // Unified Login addresses the account by its id on graph.facebook.com
    // (webhook subscription included), where the direct login's app-scoped
    // `pageId` means nothing.
    const pageId =
      props.loginType === "unified"
        ? integrationInstagram.igId
        : integrationInstagram.pageId

    const auth: InstagramAuthValue = {
      authType: AuthType.oauth2,
      clientId: props.credentialConfig.clientId,
      clientSecret: props.credentialConfig.clientSecret,
      redirectUrl: "",
      tokens: {
        accessToken: props.userToken,
      },
      metadata: {
        igId: integrationInstagram.igId,
        igName: account.name,
        pageId,
        version: props.credentialConfig.version,
        loginType: props.loginType,
        ...(props.clientBusinessId
          ? { clientBusinessId: props.clientBusinessId }
          : {}),
      },
    }

    await userService.recordConnectionAuthorization({
      userId: props.userId,
      provider: "instagram",
      auth,
      phase: "reconnectValidated",
      workspaceId: props.workspaceId,
    })

    // Direct Instagram login authenticates as the account itself, so the
    // account IS the user. Best-effort — a failed build leaves `userInfo`
    // untouched.
    const userInfo = await buildIntegrationUserInfo({
      workspaceId: props.workspaceId,
      userId: account.userId,
      userName: account.name,
      userAccessToken: props.userToken,
      avatarUrl: account.profile_picture_url,
      existingAvatar: integrationInstagram.userInfo?.avatar,
    })

    // DB write before the webhook subscription (matching the connect flow) so
    // a failed write never leaves the webhook re-bound while the stored auth
    // still holds the stale token (see `commitReconnect`'s doc for the
    // transaction rationale).
    await connectionStateService.commitReconnect({
      inboxId: integrationInstagram.inboxId,
      workspaceId: props.workspaceId,
      auth,
      writeAuth: async (tx) => {
        await instagramIntegrationService.updateAuth({
          id: integrationInstagram.id,
          workspaceId: props.workspaceId,
          auth,
          name: account.name,
          username: account.username,
          ...(userInfo ? { userInfo } : {}),
          tx,
        })
        await publishDestinationService.captureInboxScopes(
          {
            grantedScopes: props.grantedScopes,
            inboxId: integrationInstagram.inboxId,
            publisherKey: "instagram",
            workspaceId: props.workspaceId,
          },
          tx,
        )
      },
    })

    await seedReconnectBranding({
      workspaceId: props.workspaceId,
      integrationId: props.integrationId,
      channel: "instagram",
      integrationRow: { ...integrationInstagram, auth },
      integration: instagramChannelIntegration,
      integrationType: "instagram",
      persistBrandingMenu: integrationInstagram.persistentMenus.length
        ? undefined
        : (entry) =>
            instagramIntegrationService.seedPersistentMenu({
              id: integrationInstagram.id,
              entry,
            }),
      logLabel: "Instagram",
    })

    await subscribePageToInstagramWebhook({
      igId: pageId,
      accessToken: props.userToken,
      version: props.credentialConfig.version,
      loginType: props.loginType,
    })

    return { status: "success" }
  } catch (error) {
    logger.error({ err: error }, "Failed to reconnect Instagram integration")
    return { status: "error", reason: "failed" }
  }
}

/**
 * Complete an OAuth reconnect for an Instagram integration connected through
 * Facebook login (`type === "facebook"`). The stored Instagram business
 * account (`igId`) is looked up among the user's pages; its page access token
 * replaces the stored one. `pageId` is refreshed too because the Instagram
 * account may have been re-linked to a different Facebook page.
 */
export async function reconnectInstagramFacebookHandler(props: {
  credentialConfig: { clientId: string; clientSecret: string; version: string }
  workspaceId: string
  integrationId: string
  userId: string
  userToken: string
}): Promise<ReconnectResult> {
  // Rows written after this moment belong to a newer authorization: a delayed
  // fan-out never overwrites them.
  const authorizedAt = new Date()
  const integrationInstagram =
    await instagramIntegrationService.findByIdForWorkspace({
      id: props.integrationId,
      workspaceId: props.workspaceId,
    })
  if (integrationInstagram?.type !== "facebook") {
    return { status: "error", reason: "notFound" }
  }

  try {
    const accounts = await getUserInstagramAccounts(
      props.userToken,
      props.credentialConfig.version,
    )
    const account = accounts.find(
      (candidate) => candidate.id === integrationInstagram.igId,
    )
    if (!account) {
      return { status: "error", reason: "accountNotFound" }
    }

    // Best-effort: a failed lookup only leaves `userInfo` untouched.
    const userInfo = await lookupIntegrationUserInfo({
      workspaceId: props.workspaceId,
      userAccessToken: props.userToken,
      existingAvatar: integrationInstagram.userInfo?.avatar,
      fetchUser: () =>
        getFacebookUser(props.userToken, props.credentialConfig.version),
    })

    // Granted permissions of the login; unknown (null) when the lookup fails,
    // which leaves the destination to be judged by its publish attempts.
    const grantedScopes = await getGrantedPermissions(
      props.userToken,
      props.credentialConfig.version,
    ).catch((error) => {
      logger.warn(
        { err: error },
        "Instagram (via Facebook) permission lookup failed during reconnect",
      )
      return null
    })

    const auth: InstagramAuthValue = {
      authType: AuthType.oauth2,
      clientId: props.credentialConfig.clientId,
      clientSecret: props.credentialConfig.clientSecret,
      redirectUrl: "",
      tokens: {
        accessToken: account.pageAccessToken,
      },
      metadata: {
        igId: integrationInstagram.igId,
        igName: account.name,
        pageId: account.pageId,
        version: props.credentialConfig.version,
      },
    }

    await userService.recordConnectionAuthorization({
      userId: props.userId,
      provider: "instagramFacebook",
      // The user-level token; `auth` above holds the page token.
      auth: buildFacebookUserAuth(props.credentialConfig, props.userToken, ""),
      phase: "reconnectValidated",
      // The signed-in user's own browser finished this reconnect.
      verifiedActor: true,
      workspaceId: props.workspaceId,
    })

    // DB write before the webhook subscription (matching the connect flow) so
    // a failed write never leaves the webhook bound to the new page while the
    // stored row still points at the old one (see `commitReconnect`'s doc for
    // the transaction rationale).
    await connectionStateService.commitReconnect({
      inboxId: integrationInstagram.inboxId,
      workspaceId: props.workspaceId,
      auth,
      writeAuth: async (tx) => {
        await instagramIntegrationService.updateAuth({
          id: integrationInstagram.id,
          workspaceId: props.workspaceId,
          auth,
          name: account.name,
          username: account.username,
          pageId: account.pageId,
          ...(userInfo ? { userInfo } : {}),
          tx,
        })
        await publishDestinationService.captureInboxScopes(
          {
            grantedScopes,
            inboxId: integrationInstagram.inboxId,
            publisherKey: "instagramFacebook",
            workspaceId: props.workspaceId,
          },
          tx,
        )
      },
    })

    await seedReconnectBranding({
      workspaceId: props.workspaceId,
      integrationId: props.integrationId,
      channel: "instagram",
      integrationRow: { ...integrationInstagram, auth },
      integration: instagramFacebookChannelIntegration,
      integrationType: "instagramFacebook",
      persistBrandingMenu: integrationInstagram.persistentMenus.length
        ? undefined
        : (entry) =>
            instagramIntegrationService.seedPersistentMenu({
              id: integrationInstagram.id,
              entry,
            }),
      logLabel: "Instagram (via Facebook)",
    })

    await subscribeFacebookPageToInstagramWebhook({
      pageId: account.pageId,
      accessToken: account.pageAccessToken,
      version: props.credentialConfig.version,
    })

    // The same login manages other Instagram accounts of this workspace.
    await runReconnectFanOut({
      authorizedAt,
      clientId: props.credentialConfig.clientId,
      facebookUserId: userInfo?.userId,
      grantedScopes,
      kinds: ["instagramFacebook"],
      pages: accounts.map((candidate) => ({
        accessToken: candidate.pageAccessToken,
        id: candidate.pageId,
      })),
      selectedIntegrationId: integrationInstagram.id,
      workspaceId: props.workspaceId,
    })

    return { status: "success" }
  } catch (error) {
    logger.error(
      { err: error },
      "Failed to reconnect Instagram integration via Facebook",
    )
    return { status: "error", reason: "failed" }
  }
}
