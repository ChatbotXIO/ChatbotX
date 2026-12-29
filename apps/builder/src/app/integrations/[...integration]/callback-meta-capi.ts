import type {
  CapiBatchOutcome,
  CapiConnectResult,
  CapiOAuthChannel,
} from "@/features/meta-conversions/lib/capi-connect-result"
import { assertWorkspaceSuperAdmin } from "@/lib/auth/assert-workspace-super-admin"
import { logger } from "@/lib/log"
import {
  completeMetaCapiBatchConnect,
  connectCapiIntegration,
  recordConnectOutcomes,
} from "./callback-meta-capi-batch"
import {
  capiConnectError,
  type ProviderCredentialConfig,
} from "./callback-meta-capi-store"

/**
 * Finishes the dedicated Conversions API connect for the OAuth callback.
 *
 * The callback is an API boundary and `state` is attacker-forgeable (base64 JSON
 * round-tripped through Facebook). `handleCallback` has already consumed the
 * browser's single-use nonce, issued for exactly this state; before any provider
 * call this then proves, in order: the state names this callback's channel and
 * an integration; the caller is a super admin of the workspace; and the
 * integration really is in that workspace. Returns `"notFound"` for a malformed
 * state or a non-admin — the caller turns it into a 404 — and a
 * `CapiConnectResult` otherwise.
 */
export async function completeMetaCapiConnect(input: {
  channel: CapiOAuthChannel
  state: { capiChannel?: string; capiIntegrationId?: string; nonce: string }
  workspaceId: string
  userId: string
  credentialConfig: ProviderCredentialConfig
  callbackUrl: string
  code: string
  request: { ipAddress: string; userAgent: string | undefined }
}): Promise<CapiConnectResult | CapiBatchOutcome | "notFound"> {
  const { channel, state, workspaceId, userId } = input
  const integrationId = state.capiIntegrationId

  if (state.capiChannel !== channel) {
    logger.debug({ workspaceId, channel }, "metaCapi OAuth state is incomplete")
    return "notFound"
  }
  // No integration in the state: a bulk connect, whose integration ids live in
  // a server-side intent keyed by the nonce.
  if (!integrationId) {
    return await completeMetaCapiBatchConnect({
      channel,
      nonce: state.nonce,
      workspaceId,
      userId,
      credentialConfig: input.credentialConfig,
      callbackUrl: input.callbackUrl,
      code: input.code,
      request: input.request,
    })
  }
  try {
    await assertWorkspaceSuperAdmin(workspaceId)
  } catch {
    logger.info(
      { workspaceId, userId, channel },
      "metaCapi OAuth callback: non-super-admin blocked",
    )
    return "notFound"
  }

  let result: CapiConnectResult
  let recordable = true
  try {
    ;({ result, recordable } = await connectCapiIntegration(channel, {
      workspaceId,
      integrationId,
      userId,
      credentialConfig: input.credentialConfig,
      callbackUrl: input.callbackUrl,
      code: input.code,
    }))
  } catch (err) {
    logger.error(
      { err, workspaceId, channel, integrationId },
      "Meta CAPI connect failed unexpectedly",
    )
    result = capiConnectError("failed")
  }

  await recordConnectOutcomes({
    channel,
    workspaceId,
    userId,
    request: input.request,
    results: [{ integrationId, result, recordable }],
  })
  return result
}
