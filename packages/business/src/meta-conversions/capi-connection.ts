import {
  type MetaCapiSetupAuditValues,
  metaCapiDestinationRepository,
} from "@chatbotx.io/database/repositories"
import { encryptUtils } from "@chatbotx.io/encryption"
import { logger } from "../logger"
import { instagramCapiReadinessAdapter } from "./adapters/instagram"
import { messengerCapiReadinessAdapter } from "./adapters/messenger"
import type { CapiReadinessAdapter, CapiSendAdapter } from "./adapters/types"
import { whatsappCapiReadinessAdapter } from "./adapters/whatsapp"
import { createDatasetWithFallback } from "./dataset-fallback"
import {
  type CapiConnectChannel,
  type ClearCapiAccessTokenInput,
  type ConnectCapiWithTokenInput,
  connectCapiWithTokenInput,
  type DatasetValidationInput,
  type EnsureDatasetIdInput,
  type MetaCapiConnectFailureCode,
  type MetaConversionsChannel,
  type MetaConversionsIntegrationByChannel,
  metaCapiConnectFailureCodes,
  type SaveCapiAccessTokenInput,
  saveCapiAccessTokenInput,
} from "./schema"

/**
 * Graph error codes that say the token cannot see an object: permission denied
 * (10, 200-299), invalid or inaccessible id (100) and missing object (803).
 * Anything else — a timeout, a rate limit, a 5xx — says nothing about access.
 */
const DATASET_ACCESS_ERROR_CODES = new Set([10, 100, 803])

const isDatasetAccessError = (err: unknown): boolean => {
  if (typeof err !== "object" || err === null || !("code" in err)) {
    return false
  }
  const { code } = err
  return (
    typeof code === "number" &&
    (DATASET_ACCESS_ERROR_CODES.has(code) || (code >= 200 && code <= 299))
  )
}

// Send-path adapters: all 3 channels. Used by every method that runs on the
// worker send path or the lazy scope-refresh/dataset-provisioning paths.
const capiSendAdapters = {
  messenger: messengerCapiReadinessAdapter,
  instagram: instagramCapiReadinessAdapter,
  whatsapp: whatsappCapiReadinessAdapter,
} satisfies {
  [TChannel in MetaConversionsChannel]: CapiSendAdapter<TChannel>
}

export function sendAdapterFor<TChannel extends MetaConversionsChannel>(
  channel: TChannel,
): CapiSendAdapter<TChannel> {
  return capiSendAdapters[channel] as CapiSendAdapter<TChannel>
}

// Connect-path adapters: messenger/instagram/whatsapp — see CapiConnectAdapter.
const capiConnectAdapters = {
  messenger: messengerCapiReadinessAdapter,
  instagram: instagramCapiReadinessAdapter,
  whatsapp: whatsappCapiReadinessAdapter,
} satisfies {
  [TChannel in CapiConnectChannel]: CapiReadinessAdapter<TChannel>
}

function connectAdapterFor<TChannel extends CapiConnectChannel>(
  channel: TChannel,
): CapiReadinessAdapter<TChannel> {
  return capiConnectAdapters[channel] as CapiReadinessAdapter<TChannel>
}

/**
 * Asks Meta to provision (or hand back the already-linked) dataset for the
 * resource, via the adapter-selected create token(s). The `dataset` edge is
 * idempotent — it returns the dataset currently linked to the page/IG
 * user/WABA, creating and linking a new one only when nothing is linked.
 * Shared by `ensureDatasetId` (lazy, stored-id-first) and
 * `provisionDatasetNow` (always asks Meta), so the Meta-side mechanics never
 * drift between the two callers.
 */
export async function provisionDatasetViaMeta<
  TChannel extends MetaConversionsChannel,
>(
  adapter: CapiSendAdapter<TChannel>,
  integration: MetaConversionsIntegrationByChannel[TChannel],
  provisionDataset: EnsureDatasetIdInput<TChannel>["provisionDataset"],
): Promise<string> {
  // The adapter picks the create token(s); the retry stays channel-agnostic —
  // it fires only when the adapter supplied a distinct `fallbackAccessToken`
  // (currently WhatsApp's connect-token fallback for its System User token).
  const provisionInput = await adapter.buildDatasetProvisionInput(integration)
  return createDatasetWithFallback({
    primaryToken: provisionInput.accessToken,
    fallbackToken: provisionInput.fallbackAccessToken ?? null,
    create: (accessToken) =>
      provisionDataset({ ...provisionInput, accessToken }),
  })
}

/** Writes the setup audit columns; the audit must never turn a finished action into a failure. */
export async function recordSetupAudit(
  ref: {
    channel: MetaConversionsChannel
    workspaceId: string
    integrationId: string
  },
  values: MetaCapiSetupAuditValues,
): Promise<boolean> {
  try {
    return await metaCapiDestinationRepository.updateSetupAudit({
      ...ref,
      values,
    })
  } catch (err) {
    logger.warn(
      { err, ...ref },
      "meta-conversions: could not record the setup audit",
    )
    return false
  }
}

/**
 * Remembers why the last attempt to connect this destination failed, for the
 * setup state. The caller must have validated the workspace, the channel and
 * the integration (the write is scoped to all three, so another workspace's
 * row is never touched). Only a stable connect code is accepted: never a raw
 * error, callback parameter or token. False when nothing was written.
 */
export function recordConnectFailure(input: {
  channel: MetaConversionsChannel
  workspaceId: string
  integrationId: string
  code: MetaCapiConnectFailureCode
}): Promise<boolean> {
  const code = metaCapiConnectFailureCodes.parse(input.code)
  const { channel, workspaceId, integrationId } = input
  return recordSetupAudit(
    { channel, workspaceId, integrationId },
    {
      capiLastConnectFailedAt: new Date(),
      capiLastConnectFailureCode: code,
    },
  )
}

/**
 * Custom connection: validates the pasted dataset id + token pair, then
 * writes dataset id, encrypted token, and the cleared disconnect flag in a
 * single atomic update — no half-connected state is ever visible.
 */
export async function connectCustomCapi<TChannel extends CapiConnectChannel>(
  input: SaveCapiAccessTokenInput<TChannel>,
): Promise<MetaConversionsIntegrationByChannel[TChannel] | null> {
  const parsed = saveCapiAccessTokenInput.parse({
    accessToken: input.accessToken,
    datasetId: input.datasetId,
  })
  const adapter = connectAdapterFor(input.channel)
  adapter.assertSupported(input.integration)

  await input.validate({
    datasetId: parsed.datasetId,
    accessToken: parsed.accessToken,
  })

  const capiAccessToken = await encryptUtils.encryptObject({
    accessToken: parsed.accessToken,
  })

  return adapter.connectCustomCapi({
    id: input.integration.id,
    workspaceId: input.integration.workspaceId,
    datasetId: parsed.datasetId,
    capiAccessToken,
    capiSettingsUpdatedById: input.capiSettingsUpdatedById,
    capiConnectionMethod: "customDataset",
  })
}

/**
 * Dedicated connect: the Ads tab's own OAuth minted `accessToken`, kept apart
 * from the channel token. The dataset is settled with it *before* anything is
 * stored — the worker treats a stored token without a dataset as "no scope"
 * and drops the event for good, so a half-connected row must never exist. If
 * Meta refuses the dataset this throws and the row is left untouched.
 *
 * A dataset the row already stores (picked by the user, or chosen before the
 * dedicated connect existed) is kept when the new token can read it, so events
 * keep flowing where they did. Only a row without one — or whose one the new
 * token cannot read — gets the dataset Meta has linked to the page / account /
 * WABA. The adapter still chooses who creates that dataset (WhatsApp prefers
 * the agency System User and falls back to this token).
 *
 * Only the dataset id and the encrypted token are written, atomically, with
 * the disconnect flag cleared.
 */
export async function connectCapiWithToken<TChannel extends CapiConnectChannel>(
  input: ConnectCapiWithTokenInput<TChannel>,
): Promise<MetaConversionsIntegrationByChannel[TChannel] | null> {
  const parsed = connectCapiWithTokenInput.parse({
    accessToken: input.accessToken,
  })
  const sendAdapter = sendAdapterFor(input.channel)
  const connectAdapter = connectAdapterFor(input.channel)
  connectAdapter.assertSupported(input.integration)

  const capiAccessToken = await encryptUtils.encryptObject({
    accessToken: parsed.accessToken,
  })
  const datasetId =
    (await findReadableStoredDataset({
      integration: input.integration,
      accessToken: parsed.accessToken,
      validate: input.validate,
    })) ??
    (await provisionDatasetViaMeta(
      sendAdapter,
      { ...input.integration, capiAccessToken },
      input.provisionDataset,
    ))

  return connectAdapter.connectCustomCapi({
    id: input.integration.id,
    workspaceId: input.integration.workspaceId,
    datasetId,
    capiAccessToken,
    capiSettingsUpdatedById: input.capiSettingsUpdatedById,
    capiConnectionMethod: "facebookLogin",
  })
}

/** The dataset id a row already stores, when `accessToken` can read it; `null` otherwise. */
async function findReadableStoredDataset(input: {
  integration: { id: string; datasetId: string | null }
  accessToken: string
  validate: (input: DatasetValidationInput) => Promise<string>
}): Promise<string | null> {
  const storedDatasetId = input.integration.datasetId
  if (!storedDatasetId) {
    return null
  }
  try {
    await input.validate({
      datasetId: storedDatasetId,
      accessToken: input.accessToken,
    })
    return storedDatasetId
  } catch (err) {
    // Only a definite "this token cannot read it" may swap the dataset events
    // flow to; a timeout or rate limit is surfaced so the admin just retries.
    if (!isDatasetAccessError(err)) {
      throw err
    }
    logger.info(
      { err, integrationId: input.integration.id },
      "Stored CAPI dataset is not readable with the dedicated token; using the dataset linked at Meta",
    )
    return null
  }
}

/**
 * User-intent disconnect: sets the disconnect flag and clears the manual
 * token in one write. The dataset id is kept — it still belongs to the
 * page/account and reconnecting reuses it.
 */
export function disconnectCapi<TChannel extends CapiConnectChannel>(
  input: ClearCapiAccessTokenInput<TChannel>,
): Promise<MetaConversionsIntegrationByChannel[TChannel] | null> {
  const adapter = connectAdapterFor(input.channel)
  adapter.assertSupported(input.integration)

  return adapter.setCapiDisconnectedAt({
    id: input.integration.id,
    workspaceId: input.integration.workspaceId,
    capiDisconnectedAt: new Date(),
  })
}

/**
 * Re-enables CAPI after a user disconnect (a dataset save or a dataset
 * creation) and clears the last connect failure with it, in one write.
 */
export function reconnectCapi<TChannel extends CapiConnectChannel>(
  input: ClearCapiAccessTokenInput<TChannel>,
): Promise<MetaConversionsIntegrationByChannel[TChannel] | null> {
  const adapter = connectAdapterFor(input.channel)
  adapter.assertSupported(input.integration)

  return adapter.clearCapiDisconnectedAt({
    id: input.integration.id,
    workspaceId: input.integration.workspaceId,
  })
}
