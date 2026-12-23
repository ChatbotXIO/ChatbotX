import {
  type BuildContextIntegrationRow,
  buildContext,
  type ContactProfileFetcher,
  type IntegrationContext,
  instagramIntegrationService,
  integrationTiktokPersonalService,
  integrationZaloPersonalService,
  lineIntegrationService,
  messengerIntegrationService,
  type OnDemandProfileChannel,
  telegramIntegrationService,
  zaloIntegrationService,
} from "@chatbotx.io/business"
import type { InstagramAuthValue } from "@chatbotx.io/integration-instagram/schema"
import type { InstagramAuthValue as InstagramFacebookAuthValue } from "@chatbotx.io/integration-instagram-facebook"
import type { LineAuthValue } from "@chatbotx.io/integration-line"
import type { MessengerAuthValue } from "@chatbotx.io/integration-messenger/schema"
import type { TelegramAuthValue } from "@chatbotx.io/integration-telegram"
import type { TiktokPersonalAuthValue } from "@chatbotx.io/integration-tiktok-personal/schema"
import type { ZaloAuthValue } from "@chatbotx.io/integration-zalo/schema"
import type { ZaloPersonalAuthValue } from "@chatbotx.io/integration-zalo-personal/schema"
import type { AuthValue } from "@chatbotx.io/sdk"
import { integrations } from "@/integration"

export type ProfileFetcherFactoryInput = {
  workspaceId: string
  inboxId: string
  sourceId: string
  /** Ask the same lookup for the channel's relationship facts (no second call). */
  includeProfileSnapshot?: boolean
}
export type ProfileFetcherFactory = (
  input: ProfileFetcherFactoryInput,
) => ContactProfileFetcher

type ChannelProfileRunner<TAuth extends AuthValue> = (
  group: "contact",
  name: "getProfile",
  props: {
    ctx: IntegrationContext<TAuth>
    data: {
      sourceId: string
      includeAvatar?: boolean
      includeProfileSnapshot?: boolean
    }
  },
) => ReturnType<ContactProfileFetcher>

/**
 * Shared core behind every `profileFetcherFactories` entry: `buildContext`
 * from the already-fetched integration row, then dispatch
 * `contact.getProfile` through the caller's (already-bound)
 * `runChannelHandler`. Per-channel closures below keep their own literal
 * `integrationType`, auth cast, and registry lookup (instagram's
 * facebook-vs-direct split) so `runChannelHandler` stays typed per channel.
 */
const fetchChannelProfile = async <TAuth extends AuthValue>({
  workspaceId,
  sourceId,
  integrationType,
  row,
  runChannelHandler,
  includeAvatar,
  includeProfileSnapshot,
}: {
  workspaceId: string
  sourceId: string
  integrationType: OnDemandProfileChannel
  row: BuildContextIntegrationRow<TAuth>
  runChannelHandler: ChannelProfileRunner<TAuth>
  includeAvatar?: boolean
  includeProfileSnapshot?: boolean
}): ReturnType<ContactProfileFetcher> => {
  const ctx = await buildContext<TAuth>({
    workspaceId,
    integrationType,
    integration: row,
  })
  return runChannelHandler("contact", "getProfile", {
    ctx,
    data: { sourceId, includeAvatar, includeProfileSnapshot },
  })
}

/**
 * One lazy `ContactProfileFetcher` factory per on-demand-capable channel,
 * exhaustive over `OnDemandProfileChannel`. Each entry does ALL channel
 * resolution (integration row, `buildContext`, registry lookup, Graph call)
 * inside the returned callback — a missing/disconnected integration
 * (`findByInboxIdForWorkspace` throws) surfaces inside
 * `contactProfileRefreshService.refresh` as `failed` + cooldown instead of an
 * action rejection.
 */
export const profileFetcherFactories: Record<
  OnDemandProfileChannel,
  ProfileFetcherFactory
> = {
  messenger:
    ({ workspaceId, inboxId, sourceId }) =>
    async (options) => {
      const row = await messengerIntegrationService.findByInboxIdForWorkspace({
        inboxId,
        workspaceId,
      })
      return fetchChannelProfile<MessengerAuthValue>({
        ...options,
        workspaceId,
        sourceId,
        integrationType: "messenger",
        row: { ...row, auth: row.auth as MessengerAuthValue },
        runChannelHandler: (group, name, props) =>
          integrations.messenger.runChannelHandler(group, name, props),
      })
    },
  instagram:
    ({ workspaceId, inboxId, sourceId, includeProfileSnapshot }) =>
    async (options) => {
      const row = await instagramIntegrationService.findByInboxIdForWorkspace({
        inboxId,
        workspaceId,
      })
      // Mirrors apps/worker/src/services/integrations.ts (isInstagramViaFacebook).
      if (row.type === "facebook") {
        return fetchChannelProfile<InstagramFacebookAuthValue>({
          ...options,
          includeProfileSnapshot,
          workspaceId,
          sourceId,
          integrationType: "instagram",
          row: { ...row, auth: row.auth as InstagramFacebookAuthValue },
          runChannelHandler: (group, name, props) =>
            integrations.instagramFacebook.runChannelHandler(
              group,
              name,
              props,
            ),
        })
      }
      return fetchChannelProfile<InstagramAuthValue>({
        ...options,
        includeProfileSnapshot,
        workspaceId,
        sourceId,
        integrationType: "instagram",
        row: { ...row, auth: row.auth as InstagramAuthValue },
        runChannelHandler: (group, name, props) =>
          integrations.instagram.runChannelHandler(group, name, props),
      })
    },
  zalo:
    ({ workspaceId, inboxId, sourceId, includeProfileSnapshot }) =>
    async (options) => {
      const row = await zaloIntegrationService.findByInboxIdForWorkspace({
        inboxId,
        workspaceId,
      })
      return fetchChannelProfile<ZaloAuthValue>({
        ...options,
        includeProfileSnapshot,
        workspaceId,
        sourceId,
        integrationType: "zalo",
        row: { ...row, auth: row.auth as ZaloAuthValue },
        runChannelHandler: (group, name, props) =>
          integrations.zalo.runChannelHandler(group, name, props),
      })
    },
  line:
    ({ workspaceId, inboxId, sourceId }) =>
    async (options) => {
      const row = await lineIntegrationService.findByInboxIdForWorkspace({
        inboxId,
        workspaceId,
      })
      return fetchChannelProfile<LineAuthValue>({
        ...options,
        workspaceId,
        sourceId,
        integrationType: "line",
        row: { ...row, auth: row.auth as LineAuthValue },
        runChannelHandler: (group, name, props) =>
          integrations.line.runChannelHandler(group, name, props),
      })
    },
  telegram:
    ({ workspaceId, inboxId, sourceId }) =>
    async (options) => {
      const row = await telegramIntegrationService.findByInboxIdForWorkspace({
        inboxId,
        workspaceId,
      })
      return fetchChannelProfile<TelegramAuthValue>({
        ...options,
        workspaceId,
        sourceId,
        integrationType: "telegram",
        row: { ...row, auth: row.auth as TelegramAuthValue },
        runChannelHandler: (group, name, props) =>
          integrations.telegram.runChannelHandler(group, name, props),
      })
    },
  zaloPersonal:
    ({ workspaceId, inboxId, sourceId, includeProfileSnapshot }) =>
    async (options) => {
      const row =
        await integrationZaloPersonalService.findByInboxIdForWorkspace({
          inboxId,
          workspaceId,
        })
      return fetchChannelProfile<ZaloPersonalAuthValue>({
        ...options,
        includeProfileSnapshot,
        workspaceId,
        sourceId,
        integrationType: "zaloPersonal",
        row: { ...row, auth: row.auth as ZaloPersonalAuthValue },
        runChannelHandler: (group, name, props) =>
          integrations.zaloPersonal.runChannelHandler(group, name, props),
      })
    },
  tiktokPersonal:
    ({ workspaceId, inboxId, sourceId, includeProfileSnapshot }) =>
    async (options) => {
      const row =
        await integrationTiktokPersonalService.findByInboxIdForWorkspace({
          inboxId,
          workspaceId,
        })
      return fetchChannelProfile<TiktokPersonalAuthValue>({
        ...options,
        includeProfileSnapshot,
        workspaceId,
        sourceId,
        integrationType: "tiktokPersonal",
        row: { ...row, auth: row.auth as TiktokPersonalAuthValue },
        runChannelHandler: (group, name, props) =>
          integrations.tiktokPersonal.runChannelHandler(group, name, props),
      })
    },
}
