import {
  type ConnectCapiWithTokenInput,
  metaConversionsService,
} from "@chatbotx.io/business"
import { getDataset } from "@chatbotx.io/integration-meta-conversions"
import type {
  CapiConnectErrorReason,
  CapiConnectResult,
  CapiOAuthChannel,
} from "@/features/meta-conversions/lib/capi-connect-result"
import { logger } from "@/lib/log"

export type ProviderCredentialConfig = {
  clientId: string
  clientSecret: string
  version: string
}

export const CAPI_CONNECT_SUCCESS: CapiConnectResult = { status: "success" }

export const capiConnectError = (
  reason: CapiConnectErrorReason,
): CapiConnectResult => ({
  status: "error",
  reason,
})

/**
 * Creates the dataset with the freshly minted token and stores both together —
 * or stores nothing. Failing here is a Meta-side refusal (usually a permission
 * the admin withheld in the dialog), so it is reported as its own outcome.
 */
export async function storeDedicatedCapiToken<
  TChannel extends CapiOAuthChannel,
>(
  input: Omit<ConnectCapiWithTokenInput<TChannel>, "validate">,
): Promise<CapiConnectResult> {
  try {
    const connected = await metaConversionsService.connectCapiWithToken({
      ...input,
      validate: getDataset,
    })
    // The write matched no row: the integration was removed after the lookup.
    return connected ? CAPI_CONNECT_SUCCESS : capiConnectError("notFound")
  } catch (err) {
    logger.warn(
      { err, channel: input.channel, integrationId: input.integration.id },
      "Meta CAPI dataset could not be created with the dedicated token",
    )
    return capiConnectError("datasetFailed")
  }
}
