import {
  type ChannelMediaLocation,
  uploader as defaultUploader,
  getChannelMediaPrefix,
  getStoragePrefix,
} from "@chatbotx.io/filesystem"
import { distributedStore } from "@chatbotx.io/redis"
import type {
  AuthStore,
  AuthValue,
  Context,
  ContextEphemeralStore,
} from "@chatbotx.io/sdk"
import { publishGuestRealtimeEvent } from "../platform/realtime-broadcast"
import { resolveTenantSettings } from "../platform/settings"
import { type AuthStoreIntegrationRow, makeAuthStore } from "./auth-store"

type PublishGuestRealtimeEvent =
  Context<AuthValue>["platform"]["publishGuestRealtimeEvent"]

const buildPublishGuestRealtimeEvent =
  (workspaceId: string): PublishGuestRealtimeEvent =>
  async (guestConversationId, event) => {
    await publishGuestRealtimeEvent({ guestConversationId, workspaceId }, event)
  }

export type PlatformData = {
  appUrl: string
  publicRealtimeUrl: string
  storageUrl: string
  publishGuestRealtimeEvent: PublishGuestRealtimeEvent
}

const resolvePlatformData = async (
  workspaceId: string,
): Promise<PlatformData> => ({
  ...(await resolveTenantSettings({ workspaceId })),
  publishGuestRealtimeEvent: buildPublishGuestRealtimeEvent(workspaceId),
})
export type IntegrationContext<TAuth extends AuthValue = AuthValue> = {
  storagePrefix: string
  mediaStoragePrefix?: string
  auth: TAuth
  authStore: AuthStore<TAuth>
  integrationDetail: Record<string, unknown>
  uploader: typeof defaultUploader
  platform: PlatformData
  ephemeral?: ContextEphemeralStore
}

/**
 * The `ctx.ephemeral` store of one channel integration. Exported for a
 * long-running process outside a job (the Zalo personal listener) that must
 * write where that integration's jobs read.
 */
export const buildIntegrationEphemeralStore = (
  workspaceMedia: Omit<ChannelMediaLocation, "workspaceId">,
): ContextEphemeralStore => {
  const prefix = `integration-ephemeral:${workspaceMedia.channel}:${workspaceMedia.integrationId}:`
  return {
    put: (key, value, ttlSeconds) =>
      distributedStore.put(`${prefix}${key}`, value, ttlSeconds),
    take: (key) => distributedStore.take<string>(`${prefix}${key}`),
  }
}

/**
 * Shape `buildContext` accepts as the integration row — typically a row from
 * the `Integration<Channel>` table (`IntegrationMessengerModel`,
 * `IntegrationZaloModel`, `IntegrationGoogleSheetsModel`, etc.).
 */
export type BuildContextIntegrationRow<TAuth extends AuthValue = AuthValue> =
  AuthStoreIntegrationRow & {
    auth: TAuth
  } & Record<string, unknown>

/**
 * Build an {@link IntegrationContext} from an already-constructed
 * {@link AuthStore} instead of deriving one from `integrationType` — for auth
 * tables that don't follow the `Integration<Channel>` naming convention
 * `buildContext` assumes (see `makeAuthStoreForTable` in `./auth-store.ts`).
 * `buildContext` is a thin wrapper over this for the common case.
 */
export async function buildContextWithAuthStore<TAuth extends AuthValue>(args: {
  workspaceId: string
  auth: TAuth
  authStore: AuthStore<TAuth>
  integrationDetail: Record<string, unknown>
  // The channel integration whose received media this context will store.
  media?: Omit<ChannelMediaLocation, "workspaceId">
}): Promise<IntegrationContext<TAuth>> {
  const platformData = await resolvePlatformData(args.workspaceId)

  return {
    storagePrefix: getStoragePrefix(args.workspaceId),
    ...(args.media
      ? {
          mediaStoragePrefix: getChannelMediaPrefix({
            ...args.media,
            workspaceId: args.workspaceId,
          }),
        }
      : {}),
    ...(args.media
      ? { ephemeral: buildIntegrationEphemeralStore(args.media) }
      : {}),
    auth: args.auth,
    authStore: args.authStore,
    integrationDetail: args.integrationDetail,
    uploader: defaultUploader,
    platform: platformData,
  }
}

/**
 * Build an {@link IntegrationContext} from an integration row.
 *
 * - `auth`, `id`, and (optionally) `inboxId` are read off the row
 * - `authStore` is auto-wired (load/save/lock + markOffline) from `channel + row.id`
 * - The remaining row fields become `ctx.integrationDetail`
 * - `platformData` are resolved from the user's PlatformCredential on enterprise/cloud
 *   editions, and from `NEXT_PUBLIC_*` env vars on community
 *
 * Used identically from worker handlers and builder server actions.
 */
export function buildContext<TAuth extends AuthValue>(args: {
  workspaceId: string
  integrationType: string
  integration: BuildContextIntegrationRow<TAuth>
}): Promise<IntegrationContext<TAuth>> {
  return buildContextWithAuthStore({
    workspaceId: args.workspaceId,
    auth: args.integration.auth,
    authStore: makeAuthStore<TAuth>(args.integrationType, args.integration),
    integrationDetail: args.integration,
    media: {
      channel: args.integrationType,
      integrationId: args.integration.id,
    },
  })
}
