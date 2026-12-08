import type {
  CapiBatchOutcome,
  CapiConnectResult,
  CapiOAuthChannel,
} from "@/features/meta-conversions/lib/capi-connect-result"
import { assertWorkspaceSuperAdmin } from "@/lib/auth/assert-workspace-super-admin"
import { logger } from "@/lib/log"
import { consumeOAuthNonce } from "@/lib/oauth-state-nonce"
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
 * round-tripped through Facebook), so before any provider call this proves, in
 * order: the state names this callback's channel and an integration; the browser
 * holds the single-use nonce issued when Connect was pressed; the caller is a
 * super admin of the workspace; and the integration really is in that workspace.
 * Returns `"notFound"` for a malformed state or a non-admin — the caller turns it
 * into a 404 — and a `CapiConnectResult` otherwise: a nonce that is missing or
 * differs is `sessionExpired`, so the admin lands back on the Conversions destination.
 */
export async function completeMetaCapiConnect(input: {
  channel: CapiOAuthChannel
  state: { capiChannel?: string; capiIntegrationId?: string; nonce?: string }
  workspaceId: string
  userId: string
  credentialConfig: ProviderCredentialConfig
  callbackUrl: string
  code: string
  request: { ipAddress: string; userAgent: string | undefined }
}): Promise<CapiConnectResult | CapiBatchOutcome | "notFound"> {
  const { channel, state, workspaceId, userId } = input
  const integrationId = state.capiIntegrationId

  if (state.capiChannel !== channel || !state.nonce) {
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
  // The caller already passed the session and workspace-membership checks, so a
  // missing nonce is almost always a legitimate admin whose cookie expired or was
  // replaced by a second Connect in another tab — answer with a result (a redirect
  // that also carries the cookie deletion), not a bare 404.
  if (!(await consumeOAuthNonce(state.nonce))) {
    logger.info(
      { workspaceId, userId, channel },
      "metaCapi OAuth callback without the matching nonce cookie",
    )
    return capiConnectError("sessionExpired")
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
