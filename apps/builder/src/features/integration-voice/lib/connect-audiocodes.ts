import {
  voiceAudioCodesEndpointService,
  voiceIntegrationService,
} from "@chatbotx.io/business"
import { auditService } from "@chatbotx.io/business/audit"
import { notFoundException } from "@chatbotx.io/business/errors"
import type { UserModel } from "@chatbotx.io/database/types"
import { resolveConnectOwnerIdForCaller } from "@/features/channel-connect/lib/resolve-connect-owner-for-caller"
import { assertChannelCreatable } from "@/features/connections/lib/connect-flow"
import type {
  AudioCodesEndpointResource,
  AudioCodesNumberConnectResult,
} from "../schema/resource"
import { audiocodesBotUrl } from "./audiocodes-urls"
import { voiceWebhookBaseUrlForConnect } from "./webhook-base-url"

const REASON_BY_STATUS = {
  connected: null,
  duplicated: "duplicated",
  failed: "unknown",
} as const satisfies Record<
  AudioCodesNumberConnectResult["status"],
  AudioCodesNumberConnectResult["reason"]
>

const toEndpointResource = (
  workspaceId: string,
  endpoint: { tokenPrefix: string; token?: string },
): AudioCodesEndpointResource => ({
  botUrl: audiocodesBotUrl(voiceWebhookBaseUrlForConnect(), workspaceId),
  tokenPrefix: endpoint.tokenPrefix,
  token: endpoint.token ?? null,
})

/**
 * The single AudioCodes connect operation, shared by the public API and the
 * UI action: connects each distinct number as its own Voice inbox and returns
 * the workspace endpoint. `endpoint.token` is set only when this call minted
 * the credential. `endpoint` is null only when no number connected and the
 * workspace has no endpoint.
 */
export async function connectAudioCodes(input: {
  workspaceId: string
  /** The signed-in user (UI); null for a workspace-token call. */
  user: UserModel | null
  phoneNumbers: string[]
}): Promise<{
  results: AudioCodesNumberConnectResult[]
  endpoint: AudioCodesEndpointResource | null
}> {
  const { workspaceId, user } = input
  const phoneNumbers = [...new Set(input.phoneNumbers)]

  const ownerId = await resolveConnectOwnerIdForCaller({ workspaceId, user })
  await assertChannelCreatable(workspaceId, "voice")

  const connected = await voiceIntegrationService.connectAudioCodesNumbers({
    workspaceId,
    ownerId,
    phoneNumbers,
  })

  for (const result of connected.results) {
    // A number this workspace already held changed nothing: no audit entry.
    if (result.status === "connected" && !result.alreadyConnected) {
      await auditService.record({
        userId: user?.id ?? ownerId,
        workspaceId,
        action: "connect",
        detail: `connected the AudioCodes Voice number ${result.phoneNumber} (inbox #${result.inboxId})`,
      })
    }
  }

  const results = connected.results.map(
    (result): AudioCodesNumberConnectResult => ({
      phoneNumber: result.phoneNumber,
      status: result.status,
      inboxId: result.inboxId ?? null,
      reason: REASON_BY_STATUS[result.status],
    }),
  )

  // Nothing connected here: report the endpoint the workspace already has.
  const endpoint =
    connected.endpoint ??
    (await voiceAudioCodesEndpointService.find({ workspaceId }))
  return {
    results,
    endpoint: endpoint ? toEndpointResource(workspaceId, endpoint) : null,
  }
}

/** The endpoint without its token (it is never readable after creation). */
export async function getAudioCodesEndpoint(
  workspaceId: string,
): Promise<AudioCodesEndpointResource> {
  const endpoint = await voiceAudioCodesEndpointService.find({ workspaceId })
  if (!endpoint) {
    throw notFoundException("No AudioCodes endpoint: connect a number first")
  }
  return toEndpointResource(workspaceId, endpoint)
}

/** Replaces the token; the old one stops working at once. */
export async function regenerateAudioCodesToken(input: {
  workspaceId: string
  user: { id: string } | null
}): Promise<AudioCodesEndpointResource> {
  const { workspaceId, user } = input
  const regenerated = await voiceAudioCodesEndpointService.regenerate({
    workspaceId,
  })
  if (!regenerated) {
    throw notFoundException("No AudioCodes endpoint: connect a number first")
  }
  await auditService.record({
    userId: user?.id,
    workspaceId,
    action: "update",
    detail: "regenerated the AudioCodes LiveHub token",
  })
  return toEndpointResource(workspaceId, regenerated)
}
