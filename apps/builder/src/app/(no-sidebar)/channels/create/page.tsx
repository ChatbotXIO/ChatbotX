import {
  platformCredentialService,
  templateInstallIntentService,
  tenantService,
} from "@chatbotx.io/business"
import type { ChannelType } from "@chatbotx.io/database/partials"
import { availableInstagramLoginTypes } from "@chatbotx.io/integration-instagram/apis/login-type"
import { getIdFromParams } from "@chatbotx.io/utils"
import { notFound, redirect } from "next/navigation"
import { getStartHref } from "@/features/channel-connect/lib/connect-start-params"
import InboxSelectCard from "@/features/inboxes/components/inbox-select-card"
import { CreateApiForm } from "@/features/integration-api/components/create-api-form"
import { InstagramLoginSelect } from "@/features/integration-instagram/components/instagram-login-select"
import { LineConnect } from "@/features/integration-line/components/line-connect"
import { MessengerCreate } from "@/features/integration-messenger/components/messenger-create"
import { canConnectMessenger } from "@/features/integration-messenger/lib/can-connect"
import { SmsConnect } from "@/features/integration-sms/components/sms-connect"
import { TelegramConnect } from "@/features/integration-telegram/components/telegram-connect"
import { generateThreadsRedirectUri } from "@/features/integration-threads/libs/oauth"
import { generateTiktokRedirectUri } from "@/features/integration-tiktok/libs/tiktok"
import { TIKTOK_PERSONAL_CONNECT_PARAM } from "@/features/integration-tiktok-personal/lib/constants"
import { VoiceConnect } from "@/features/integration-voice/components/voice-connect"
import { SimpleCreateWebchat } from "@/features/integration-webchat/simple-create-webchat"
import WhatsappCreate from "@/features/integration-whatsapp/components/whatsapp-create"
import { loadWhatsappSessionResult } from "@/features/integration-whatsapp/libs/session-result"
import { connectWhatsappResultSchema } from "@/features/integration-whatsapp/schema"
import { generateZaloRedirectUri } from "@/features/integration-zalo/libs/zalo"
import { ZALO_PERSONAL_CONNECT_PARAM } from "@/features/integration-zalo-personal/lib/constants"
import { continuesInstallIntent } from "@/features/templates/lib/install-intent-marker"
import { requireWorkspacePermission } from "@/lib/auth/require-workspace-permission"
import { getCurrentUserId } from "@/lib/auth/utils"
import { resolvePlatformOwnerId } from "@/lib/platform-credential-owner"
import { resolveRequestTenantId } from "@/lib/tenant/request-tenant"
import {
  CREATE_CHANNEL_ERROR_MESSAGE_KEYS,
  isCreateChannelErrorCode,
} from "@/lib/workspace/create-first-workspace"
import { filterPreviewChannels } from "@/lib/workspace/preview-channels"

export const dynamic = "force-dynamic"

type CreateChannelPageProps = {
  searchParams: Promise<{
    channel?: string | null
    workspaceId?: string | null
    connectSession?: string | null
    /** Set by the WhatsApp start route when the connect could not start. */
    connectError?: string | null
    connectExisting?: string | null
    /** Set by the OAuth callback / SSO-reuse route when the first-channel workspace could not be created (plan limit). */
    error?: string | null
    /** Set when a template's share page opened this flow. */
    fromTemplate?: string | null
    /** `channel=instagram-direct` only: the login picked in the Add Instagram dialog, passed on to the start route. */
    login?: string | null
  }>
}

export default async function CreateChannelPage(props: CreateChannelPageProps) {
  const searchParams = await props.searchParams
  const workspaceId = getIdFromParams(searchParams, "workspaceId")

  const access = workspaceId
    ? await requireWorkspacePermission(workspaceId, "superAdmin")
    : undefined

  const selectedChannel = searchParams.channel

  const userId = await getCurrentUserId()
  if (!userId) {
    return notFound()
  }

  // Server-side, so a tab that never left a dashboard can not pick up a choice
  // made in another one.
  if (!continuesInstallIntent(searchParams)) {
    await templateInstallIntentService.clear(userId)
  }

  const platformOwnerId = await resolvePlatformOwnerId({ userId, workspaceId })

  // Two-tier channel-visibility policy (platform admin + white-label owner).
  // Pure UI gate — checked before every create branch (including the
  // self-serve telegram/webchat ones) so this page never *renders* the entry
  // point for a hidden channel, even via a direct `?channel=` deep link. This
  // is UI visibility, not authorization: the underlying connect actions
  // (e.g. `connectTelegramAction`) deliberately do not re-check the policy,
  // so a hidden channel remains creatable by invoking its action directly —
  // hiding is a hint, never an access control. Never consulted by
  // webhooks/outbound send/`Inbox` itself, so an already-connected inbox of a
  // hidden channel keeps working unaffected.
  // `filterPreviewChannels` layers the pending-provider-approval allowlist
  // (Threads) on top of that policy — same UI-only semantics.
  // Keyed by the workspace's tenant; with no workspace yet, by the host's, which
  // is where the new workspace will be created.
  const tenantId =
    access?.targetWorkspace.tenantId ?? (await resolveRequestTenantId())
  const visibleChannels = await filterPreviewChannels(
    await tenantService.resolveVisibleChannels({ tenantId }),
  )
  const isVisible = (channel: ChannelType) => visibleChannels.includes(channel)

  if (selectedChannel === "telegram" && isVisible("telegram")) {
    return <TelegramConnect autoOpen={true} workspaceId={workspaceId} />
  }

  if (selectedChannel === "line" && isVisible("line")) {
    return <LineConnect autoOpen={true} workspaceId={workspaceId} />
  }

  // A personal Zalo account is connected by QR into an existing workspace:
  // the channel settings page opens the QR dialog.
  if (
    selectedChannel === "zaloPersonal" &&
    workspaceId &&
    isVisible("zaloPersonal")
  ) {
    redirect(
      `/space/${workspaceId}/settings/channels/zaloPersonal?${ZALO_PERSONAL_CONNECT_PARAM}=1`,
    )
  }

  // A personal TikTok account is connected by QR the same way.
  if (
    selectedChannel === "tiktokPersonal" &&
    workspaceId &&
    isVisible("tiktokPersonal")
  ) {
    redirect(
      `/space/${workspaceId}/settings/channels/tiktokPersonal?${TIKTOK_PERSONAL_CONNECT_PARAM}=1`,
    )
  }

  // Voice connects numbers into an existing workspace (one inbox per number),
  // so it is offered only once a workspace exists.
  if (selectedChannel === "voice" && isVisible("voice") && workspaceId) {
    return <VoiceConnect autoOpen={true} workspaceId={workspaceId} />
  }

  // SMS connects numbers into an existing workspace, like Voice.
  if (selectedChannel === "sms" && isVisible("sms") && workspaceId) {
    return <SmsConnect autoOpen={true} workspaceId={workspaceId} />
  }

  if (selectedChannel === "webchat" && isVisible("webchat")) {
    return <SimpleCreateWebchat workspaceId={workspaceId} />
  }

  if (selectedChannel === "api" && isVisible("api")) {
    return <CreateApiForm autoOpen={true} workspaceId={workspaceId} />
  }

  const [
    whatsapp,
    messenger,
    instagram,
    instagramFacebook,
    threads,
    zalo,
    tiktok,
  ] = await Promise.all([
    platformCredentialService.resolveForOwner({
      ownerId: platformOwnerId,
      type: "whatsapp",
    }),
    platformCredentialService.resolveForOwner({
      ownerId: platformOwnerId,
      type: "messenger",
    }),
    platformCredentialService.resolveForOwner({
      ownerId: platformOwnerId,
      type: "instagram",
    }),
    platformCredentialService.resolveForOwner({
      ownerId: platformOwnerId,
      type: "instagramFacebook",
    }),
    platformCredentialService.resolveForOwner({
      ownerId: platformOwnerId,
      type: "threads",
    }),
    platformCredentialService.resolveForOwner({
      ownerId: platformOwnerId,
      type: "zalo",
    }),
    platformCredentialService.resolveForOwner({
      ownerId: platformOwnerId,
      type: "tiktok",
    }),
  ])

  if (selectedChannel === "whatsapp" && whatsapp && isVisible("whatsapp")) {
    // A session only exists inside a workspace; a failed start may come back without one.
    const restored = await loadWhatsappSessionResult({
      sessionId: workspaceId ? searchParams.connectSession : undefined,
      startError: searchParams.connectError,
      workspaceId: workspaceId ?? "",
      purpose: "connect",
      schema: connectWhatsappResultSchema,
    })
    // The choice the connect started with: its session's, or the failed start's own query.
    const connectExisting = restored?.returnUrl
      ? new URL(restored.returnUrl, "https://return.invalid").searchParams.get(
          "connectExisting",
        )
      : searchParams.connectExisting
    const initialConnectResult = restored && {
      result: restored.result,
      error:
        restored.result || restored.status === "cancelled"
          ? undefined
          : ("connectFailed" as const),
      errorMessage: restored.errorMessage,
      errorKey: restored.startErrorKey,
      connectExisting: connectExisting === "1",
    }
    return (
      <WhatsappCreate
        initialConnectResult={initialConnectResult}
        workspaceId={workspaceId}
      />
    )
  }

  if (
    selectedChannel === "messenger" &&
    isVisible("messenger") &&
    canConnectMessenger(messenger)
  ) {
    // Reusing an already-granted authorization (the saved grant, then the
    // sign-in login when the provider declares one) needs to mint a
    // `ConnectSession` synchronously on a hit, which a Server Component's
    // render can't do — hand off to a Route Handler that either redirects to
    // the Page picker (session minted) or falls back to the full OAuth
    // dialog. See that route's comment. In a workspace the Messenger connect
    // card comes first: Facebook login (that hand-off, only with an OAuth
    // credential) or a pasted token (which needs no OAuth credential: an
    // account may hold only its own Meta app).
    const facebookLoginPath = getStartHref({
      startPath: "/channels/create/messenger",
      workspaceId,
    })
    if (workspaceId) {
      return (
        <MessengerCreate
          canLoginWithFacebook={Boolean(messenger)}
          facebookLoginHref={facebookLoginPath}
          workspaceId={workspaceId}
        />
      )
    }
    // Without a workspace there is nothing to connect a pasted token into yet.
    if (messenger) {
      redirect(facebookLoginPath)
    }
  }

  if (selectedChannel === "instagram" && instagram && isVisible("instagram")) {
    return (
      <InstagramLoginSelect
        loginTypes={availableInstagramLoginTypes(instagram.config)}
        workspaceId={workspaceId}
      />
    )
  }

  if (
    selectedChannel === "instagram-direct" &&
    instagram &&
    isVisible("instagram")
  ) {
    const query = new URLSearchParams()
    if (workspaceId) {
      query.set("workspaceId", workspaceId)
    }
    if (searchParams.login) {
      query.set("login", searchParams.login)
    }
    redirect(`/channels/instagram${query.size > 0 ? `?${query}` : ""}`)
  }

  // `instagram-facebook` is a login-flavor route discriminator, not its own
  // `ChannelType` — it still creates an `instagram` channel, so it's gated on
  // the same `instagram` visibility flag as the other IG login paths.
  if (
    selectedChannel === "instagram-facebook" &&
    instagramFacebook &&
    isVisible("instagram")
  ) {
    redirect(
      getStartHref({ startPath: "/channels/instagram-facebook", workspaceId }),
    )
  }

  if (selectedChannel === "threads" && threads && isVisible("threads")) {
    const redirectUri = await generateThreadsRedirectUri(threads, workspaceId)
    redirect(redirectUri)
  }

  if (selectedChannel === "zalo" && zalo && isVisible("zalo")) {
    const redirectUri = await generateZaloRedirectUri(zalo, workspaceId)
    redirect(redirectUri)
  }

  if (selectedChannel === "tiktok" && tiktok && isVisible("tiktok")) {
    const redirectUri = await generateTiktokRedirectUri(tiktok, workspaceId)
    redirect(redirectUri)
  }

  // `instagramFacebook` is deliberately absent: it is a login flavor of the
  // `instagram` channel, never a channel of its own.
  const configuredChannels: ChannelType[] = (
    [
      ["whatsapp", whatsapp],
      // Inside a workspace a pasted token connects Messenger even without the platform's credential (cloud).
      [
        "messenger",
        messenger || (workspaceId && canConnectMessenger(messenger)),
      ],
      ["instagram", instagram],
      ["threads", threads],
      ["zalo", zalo],
      ["tiktok", tiktok],
    ] as const
  )
    .filter(([, credential]) => Boolean(credential))
    .map(([channel]) => channel)

  // `connectError` is a WhatsApp start's, shown here when its card is gone (no credential).
  const errorCode = searchParams.error ?? searchParams.connectError
  const errorMessageKey = isCreateChannelErrorCode(errorCode)
    ? CREATE_CHANNEL_ERROR_MESSAGE_KEYS[errorCode]
    : undefined

  return (
    <InboxSelectCard
      configuredChannels={configuredChannels}
      errorMessageKey={errorMessageKey}
      offeredChannels={
        // Without a workspace there is nowhere to scan a Zalo account into,
        // and Voice and SMS connect numbers into an existing workspace.
        workspaceId
          ? visibleChannels
          : visibleChannels.filter(
              (channel) =>
                channel !== "zaloPersonal" &&
                channel !== "tiktokPersonal" &&
                channel !== "voice" &&
                channel !== "sms",
            )
      }
    />
  )
}
