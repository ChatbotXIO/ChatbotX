import {
  hasPlatformStripeWebhook,
  platformCredentialService,
} from "@chatbotx.io/business"
import type {
  CredentialNotice,
  CredentialPublicByType,
  CredentialType,
  CredentialTypeWithNotice,
} from "@chatbotx.io/database/partials"
import { isCloud } from "@/env"
import { getBrokerOrigin } from "@/lib/oauth-broker"
import {
  buildCredentialWebhookUrl,
  resolveCredentialDisplayOrigin,
  resolveCredentialOwnerOrigin,
} from "@/lib/provider-origin"
import { CredentialNotices } from "./credential-notices"
import { GiphySettings } from "./giphy/giphy-settings"
import { GoogleSettings } from "./google/google-settings"
import { GoogleAdsSettings } from "./google-ads/google-ads-settings"
import { InstagramSettings } from "./instagram/instagram-settings"
import { InstagramFacebookSettings } from "./instagram-facebook/instagram-facebook-settings"
import { MakeSettings } from "./make/make-settings"
import { MessengerSettings } from "./messenger/messenger-settings"
import { CredentialScopeProvider } from "./provider/credential-scope-context"
import type { CredentialScope } from "./scope"
import { StripeSettings } from "./stripe/stripe-settings"
import { ThreadsSettings } from "./threads/threads-settings"
import { TiktokSettings } from "./tiktok/tiktok-settings"
import { TiktokAdsSettings } from "./tiktok-ads/tiktok-ads-settings"
import { TiktokPublishingSettings } from "./tiktok-publishing/tiktok-publishing-settings"
import { WhatsappSettings } from "./whatsapp/whatsapp-settings"
import { ZaloSettings } from "./zalo/zalo-settings"

type ManagePlatformCredentialsProps = {
  /**
   * `"user"` (default): white-label customer editing their own credentials in
   * cloud, or the platform-global credentials when self-hosted.
   * `"platform"`: the SaaS operator editing the global default credentials.
   */
  scope?: CredentialScope
  userId?: string
}

type ResolvedCredential<T extends CredentialType> = {
  credentialId?: string
  publicConfig: CredentialPublicByType[T] | null
  isInherited: boolean
  isVerified: boolean
  notice: CredentialNotice | null
}

/**
 * Resolve the public credential config for a manage-page card.
 *
 * - Reseller (user scope in cloud): their own credential. When none is set, the
 *   card is flagged `isInherited` (the platform default applies at runtime) but
 *   the platform's values are deliberately NOT returned — a reseller should only
 *   see the "Using platform default" badge, never the shared credential itself.
 * - Platform scope / self-hosted: the global credential, never inherited.
 */
async function resolveCard<T extends CredentialType>(
  scopedUserId: string | undefined,
  type: T,
): Promise<ResolvedCredential<T>> {
  if (scopedUserId === undefined) {
    const platform = await platformCredentialService.findPlatformPublic({
      type,
    })
    return {
      publicConfig: platform?.publicConfig ?? null,
      isInherited: false,
      isVerified: platform?.isVerified ?? false,
      notice: platform?.notice ?? null,
    }
  }

  const resolved = await platformCredentialService.resolvePublicForUser({
    userId: scopedUserId,
    type,
  })
  if (resolved?.isInherited) {
    return {
      publicConfig: null,
      isInherited: true,
      isVerified: false,
      notice: null,
    }
  }
  return {
    credentialId: resolved?.credentialId,
    publicConfig: resolved?.publicConfig ?? null,
    isInherited: false,
    isVerified: resolved?.isVerified ?? false,
    notice: resolved?.notice ?? null,
  }
}

export async function ManagePlatformCredentials({
  scope = "user",
  userId,
}: ManagePlatformCredentialsProps) {
  const isUserScope = scope === "user"
  const scopedUserId = isUserScope && isCloud() ? userId : undefined

  const [
    whatsappResult,
    messengerResult,
    instagramResult,
    instagramFacebookResult,
    threadsResult,
    googleResult,
    googleAdsResult,
    zaloResult,
    giphyResult,
    tiktokResult,
    tiktokPublishingResult,
    tiktokAdsResult,
    makeResult,
    stripeResult,
    stripeWebhookResult,
  ] = await Promise.allSettled([
    resolveCard(scopedUserId, "whatsapp"),
    resolveCard(scopedUserId, "messenger"),
    resolveCard(scopedUserId, "instagram"),
    resolveCard(scopedUserId, "instagramFacebook"),
    resolveCard(scopedUserId, "threads"),
    resolveCard(scopedUserId, "google"),
    resolveCard(scopedUserId, "googleAds"),
    resolveCard(scopedUserId, "zalo"),
    resolveCard(scopedUserId, "giphy"),
    resolveCard(scopedUserId, "tiktok"),
    resolveCard(scopedUserId, "tiktokPublishing"),
    resolveCard(scopedUserId, "tiktokAds"),
    resolveCard(scopedUserId, "make"),
    resolveCard(scopedUserId, "stripe"),
    hasPlatformStripeWebhook({ userId: scopedUserId }),
  ])

  const emptyCard = {
    publicConfig: null,
    isInherited: false,
    isVerified: false,
    notice: null,
  } as const
  const whatsapp =
    whatsappResult.status === "fulfilled" ? whatsappResult.value : emptyCard
  const messenger =
    messengerResult.status === "fulfilled" ? messengerResult.value : emptyCard
  const instagram =
    instagramResult.status === "fulfilled" ? instagramResult.value : emptyCard
  const instagramFacebook =
    instagramFacebookResult.status === "fulfilled"
      ? instagramFacebookResult.value
      : emptyCard
  const threads =
    threadsResult.status === "fulfilled" ? threadsResult.value : emptyCard
  const google =
    googleResult.status === "fulfilled" ? googleResult.value : emptyCard
  const googleAds =
    googleAdsResult.status === "fulfilled" ? googleAdsResult.value : emptyCard
  const zalo = zaloResult.status === "fulfilled" ? zaloResult.value : emptyCard
  const giphy =
    giphyResult.status === "fulfilled" ? giphyResult.value : emptyCard
  const tiktok =
    tiktokResult.status === "fulfilled" ? tiktokResult.value : emptyCard
  const tiktokPublishing =
    tiktokPublishingResult.status === "fulfilled"
      ? tiktokPublishingResult.value
      : emptyCard
  const tiktokAds =
    tiktokAdsResult.status === "fulfilled" ? tiktokAdsResult.value : emptyCard
  const make = makeResult.status === "fulfilled" ? makeResult.value : emptyCard
  const stripe =
    stripeResult.status === "fulfilled" ? stripeResult.value : emptyCard
  const hasStripeWebhook =
    stripeWebhookResult.status === "fulfilled" && stripeWebhookResult.value

  // A type with a notice rule must be listed here, or this stops compiling.
  const cardsWithNotice: Record<
    CredentialTypeWithNotice,
    { notice: CredentialNotice | null }
  > = { zalo }
  const notices = Object.entries(cardsWithNotice).map(([type, card]) => ({
    type: type as CredentialTypeWithNotice,
    notice: card.notice,
  }))

  // Tenant-owned credentials use the reseller's custom domain. Entitled users
  // without an active tenant use the broker for callbacks and credential-scoped
  // webhooks; OAuth callback state already binds the connection to its owner.
  const brokerOrigin = getBrokerOrigin()
  const { customDomainOrigin, hasActiveTenant } = scopedUserId
    ? await resolveCredentialOwnerOrigin(scopedUserId)
    : { customDomainOrigin: undefined, hasActiveTenant: false }
  const providerOriginFor = (isInherited: boolean) =>
    resolveCredentialDisplayOrigin({
      brokerOrigin,
      customDomainOrigin,
      hasActiveTenant,
      isInherited,
    })
  const webhookUrlFor = <T extends CredentialType>(
    type: T,
    credential: ResolvedCredential<T>,
  ) =>
    buildCredentialWebhookUrl({
      credentialId: credential.credentialId,
      hasActiveTenant,
      origin: providerOriginFor(credential.isInherited),
      type,
    })

  return (
    <CredentialScopeProvider scope={scope}>
      <CredentialNotices notices={notices} />
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <MessengerSettings
          callbackOrigin={providerOriginFor(messenger.isInherited)}
          isInherited={messenger.isInherited}
          publicConfig={messenger.publicConfig}
          webhookUrl={webhookUrlFor("messenger", messenger)}
        />
        <InstagramSettings
          callbackOrigin={providerOriginFor(instagram.isInherited)}
          isInherited={instagram.isInherited}
          publicConfig={instagram.publicConfig}
          webhookUrl={webhookUrlFor("instagram", instagram)}
        />
        <InstagramFacebookSettings
          callbackOrigin={providerOriginFor(instagramFacebook.isInherited)}
          isInherited={instagramFacebook.isInherited}
          publicConfig={instagramFacebook.publicConfig}
          webhookUrl={webhookUrlFor("instagramFacebook", instagramFacebook)}
        />
        <ThreadsSettings
          callbackOrigin={providerOriginFor(threads.isInherited)}
          isInherited={threads.isInherited}
          publicConfig={threads.publicConfig}
        />
        <GoogleSettings
          callbackOrigin={providerOriginFor(google.isInherited)}
          isInherited={google.isInherited}
          publicConfig={google.publicConfig}
        />
        <GoogleAdsSettings
          callbackOrigin={providerOriginFor(googleAds.isInherited)}
          isInherited={googleAds.isInherited}
          publicConfig={googleAds.publicConfig}
        />
        <WhatsappSettings
          callbackOrigin={providerOriginFor(whatsapp.isInherited)}
          isInherited={whatsapp.isInherited}
          publicConfig={whatsapp.publicConfig}
          webhookUrl={webhookUrlFor("whatsapp", whatsapp)}
        />
        <ZaloSettings
          callbackOrigin={providerOriginFor(zalo.isInherited)}
          isInherited={zalo.isInherited}
          isVerified={zalo.isVerified}
          notice={zalo.notice}
          publicConfig={zalo.publicConfig}
          webhookUrl={webhookUrlFor("zalo", zalo)}
        />
        <TiktokSettings
          callbackOrigin={providerOriginFor(tiktok.isInherited)}
          isInherited={tiktok.isInherited}
          publicConfig={tiktok.publicConfig}
          webhookUrl={webhookUrlFor("tiktok", tiktok)}
        />
        <TiktokPublishingSettings
          callbackOrigin={providerOriginFor(tiktokPublishing.isInherited)}
          isInherited={tiktokPublishing.isInherited}
          publicConfig={tiktokPublishing.publicConfig}
        />
        <TiktokAdsSettings
          callbackOrigin={providerOriginFor(tiktokAds.isInherited)}
          isInherited={tiktokAds.isInherited}
          publicConfig={tiktokAds.publicConfig}
        />
        <GiphySettings
          isConfigured={giphy.publicConfig !== null}
          isInherited={giphy.isInherited}
        />
        <MakeSettings
          isInherited={make.isInherited}
          publicConfig={make.publicConfig}
        />
        <StripeSettings
          callbackOrigin={providerOriginFor(stripe.isInherited)}
          hasConnectWebhook={hasStripeWebhook}
          isInherited={stripe.isInherited}
          publicConfig={stripe.publicConfig}
        />
      </div>
    </CredentialScopeProvider>
  )
}
