import {
  AuthType,
  buildFacebookDialogUrl,
  Integration,
  type IntegrationDefinition,
  probeVerify,
  SdkException,
} from "@chatbotx.io/sdk"
import {
  getAdAccountDetails,
  getAdAccounts,
  getCustomAudiences,
} from "./apis/ad-accounts"
import { createAdCreative } from "./apis/adcreatives"
import { uploadAdImage } from "./apis/adimages"
import { createAd, listAdsByIds, updateAdStatus } from "./apis/ads"
import { createAdSet, updateAdSetStatus } from "./apis/adsets"
import { getAdVideoStatus, uploadAdVideo } from "./apis/advideos"
import {
  buildHashedPayload,
  buildPageUidPayload,
  bulkSyncHashedAudienceUsers,
  getAudienceMarketingMessagesPage,
  mutateAudienceUsers,
} from "./apis/audience-users"
import {
  exchangeCodeForToken,
  exchangeLongLivedToken,
  listGrantedPermissions,
} from "./apis/auth"
import { createCampaign, updateCampaignStatus } from "./apis/campaigns"
import { createCustomAudience } from "./apis/custom-audiences"
import { getAdInsights, getMessagingAdsInsightsByAdIds } from "./apis/insights"
import {
  createPartnershipAdCreative,
  createPartnershipAdSet,
  getAdAccountBusinessId,
  listPartnershipContent,
} from "./apis/partnership-ads"
import { DEFAULT_API_VERSION, FACEBOOK_ADS_SCOPES } from "./constants"
import { FacebookAdsException, getGraphErrorCode } from "./exception"
import type {
  FacebookAdsActions,
  FacebookAdsAuthValue,
  FacebookAdsConfig,
} from "./schemas"

const config: IntegrationDefinition<
  FacebookAdsConfig,
  FacebookAdsAuthValue,
  FacebookAdsActions
> = {
  name: "facebookAds",
  connection: {
    kind: "integration",
    strategy: "oauth_redirect",
    multiAccount: false,
    configFields: [],
    authorizeUrl: ({ credential, callbackUrl, state }) => {
      const config = credential as FacebookAdsConfig
      return buildFacebookDialogUrl({
        clientId: config.clientId,
        callbackUrl,
        scopes: FACEBOOK_ADS_SCOPES,
        state,
        version: DEFAULT_API_VERSION,
      })
    },
    exchangeCode: async ({ code, callbackUrl, credential }) => {
      const config = credential as FacebookAdsConfig
      const shortLivedToken = await exchangeCodeForToken(
        config,
        code,
        callbackUrl,
      )
      const longLivedToken = await exchangeLongLivedToken(
        config,
        shortLivedToken,
      )
      return {
        authType: AuthType.custom,
        accessToken: longLivedToken.accessToken,
        expiresAt: longLivedToken.expiresIn
          ? new Date(Date.now() + longLivedToken.expiresIn * 1000).toISOString()
          : undefined,
      } satisfies FacebookAdsAuthValue
    },
    describe: (auth) => ({
      // Facebook Ads auth does not retain an ad-account identifier.
      sourceId: "workspace",
      displayName: "Facebook Ads",
      authExpiresAt: auth.expiresAt,
    }),
    verify: async ({ auth }) =>
      await probeVerify(() => getAdAccounts(auth.accessToken), {
        label: "Facebook Ads credentials",
        expiresAt: auth.expiresAt,
        isRevoked: (error) => getGraphErrorCode(error) === 190,
      }),
    isRevokedTokenError: (error) => getGraphErrorCode(error) === 190,
  },
  actions: {
    getAdAccounts: ({ ctx }) => getAdAccounts(ctx.auth.accessToken),
    getCustomAudiences: ({ ctx, props }) =>
      getCustomAudiences(ctx.auth.accessToken, props.adAccountId),
    getAdInsights: ({ ctx, props }) =>
      getAdInsights({
        accessToken: ctx.auth.accessToken,
        adAccountId: props.adAccountId,
        since: props.since,
        until: props.until,
        timeIncrement: props.timeIncrement,
      }),
    createCustomAudience: ({ ctx, props }) =>
      createCustomAudience({
        accessToken: ctx.auth.accessToken,
        adAccountId: props.adAccountId,
        name: props.name,
        description: props.description,
      }),
    bulkSyncHashedAudienceUsers: ({ ctx, props }) =>
      bulkSyncHashedAudienceUsers({
        accessToken: ctx.auth.accessToken,
        customAudienceId: props.customAudienceId,
        contacts: props.contacts,
        operation: props.operation,
        fallbackCountry: props.fallbackCountry,
      }),
    syncAudienceUser: async ({ ctx, props }): Promise<void> => {
      const { accessToken } = ctx.auth

      const marketingPageId = await getAudienceMarketingMessagesPage(
        accessToken,
        props.customAudienceId,
      )

      let payload: ReturnType<typeof buildPageUidPayload> | null
      if (marketingPageId) {
        payload = await buildHashedPayload(props.contact, props.fallbackCountry)
        if (!payload) {
          throw new FacebookAdsException(
            "Contact has no email or phone number to match against the marketing message audience",
            400,
            "missingContactData",
          )
        }
      } else {
        if (!(props.psid && props.pageId)) {
          throw new FacebookAdsException(
            "Contact is not a Messenger subscriber; normal custom audiences require a page-scoped user id",
            400,
            "missingMessengerIdentity",
          )
        }
        payload = buildPageUidPayload({
          psid: props.psid,
          pageId: props.pageId,
        })
      }

      await mutateAudienceUsers({
        accessToken,
        customAudienceId: props.customAudienceId,
        operation: props.operation,
        payload,
      })
    },

    // --- Messaging ads (CTM/CTID/CTWA) --------------------------------
    getAdAccountDetails: ({ ctx, props }) =>
      getAdAccountDetails(ctx.auth.accessToken, props.adAccountId),
    createMessagingCampaign: ({ ctx, props }) =>
      createCampaign({
        accessToken: ctx.auth.accessToken,
        ...props,
      }),
    updateMessagingCampaignStatus: ({ ctx, props }) =>
      updateCampaignStatus({
        accessToken: ctx.auth.accessToken,
        ...props,
      }),
    createMessagingAdSet: ({ ctx, props }) =>
      createAdSet({
        accessToken: ctx.auth.accessToken,
        ...props,
      }),
    updateMessagingAdSetStatus: ({ ctx, props }) =>
      updateAdSetStatus({
        accessToken: ctx.auth.accessToken,
        ...props,
      }),
    createMessagingAdCreative: ({ ctx, props }) =>
      createAdCreative({
        accessToken: ctx.auth.accessToken,
        ...props,
      }),
    listGrantedPermissions: ({ ctx }) =>
      listGrantedPermissions(ctx.auth.accessToken),
    getAdAccountBusinessId: ({ ctx, props }) =>
      getAdAccountBusinessId(ctx.auth.accessToken, props.adAccountId),
    listPartnershipContent: ({ ctx, props }) =>
      listPartnershipContent({ accessToken: ctx.auth.accessToken, ...props }),
    createPartnershipAdSet: ({ ctx, props }) =>
      createPartnershipAdSet({ accessToken: ctx.auth.accessToken, ...props }),
    createPartnershipAdCreative: ({ ctx, props }) =>
      createPartnershipAdCreative({
        accessToken: ctx.auth.accessToken,
        ...props,
      }),
    createMessagingAd: ({ ctx, props }) =>
      createAd({
        accessToken: ctx.auth.accessToken,
        ...props,
      }),
    updateMessagingAdStatus: ({ ctx, props }) =>
      updateAdStatus({
        accessToken: ctx.auth.accessToken,
        ...props,
      }),
    listMessagingAdsByIds: ({ ctx, props }) =>
      listAdsByIds({
        accessToken: ctx.auth.accessToken,
        ...props,
      }),
    getMessagingAdsInsights: ({ ctx, props }) =>
      getMessagingAdsInsightsByAdIds({
        accessToken: ctx.auth.accessToken,
        ...props,
      }),
    uploadMessagingAdImage: ({ ctx, props }) =>
      uploadAdImage({
        accessToken: ctx.auth.accessToken,
        ...props,
      }),
    uploadMessagingAdVideo: ({ ctx, props }) =>
      uploadAdVideo({
        accessToken: ctx.auth.accessToken,
        ...props,
      }),
    getMessagingAdVideoStatus: ({ ctx, props }) =>
      getAdVideoStatus({
        accessToken: ctx.auth.accessToken,
        ...props,
      }),
  },
  handleRequest: () => {
    throw SdkException.methodNotImplemented()
  },
  // The engine path must never de-authorize the Meta app. Revoking
  // ads_management/ads_read is decided per Facebook user by
  // `metaAdsGrantService.releaseAdsPermissionsIfUnused` (packages/business),
  // which knows whether another stored connection still needs them; the
  // connections registry runs it from the facebookAds `teardown` hook.
  disconnect: (): Promise<void> => Promise.resolve(),
}

export const integration = new Integration(config)
