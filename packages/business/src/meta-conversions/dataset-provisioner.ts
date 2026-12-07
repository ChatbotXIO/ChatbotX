import {
  buildDatasetName,
  ensureDataset,
} from "@chatbotx.io/integration-meta-conversions"
import { capiDatasetResourceType } from "./channel-policy"
import type { EnsureDatasetIdInput, MetaConversionsChannel } from "./schema"

/**
 * The `provisionDataset` callback of every send that runs inside the business
 * layer (the worker send, the offline Test Events send, an Auto send test):
 * creates, or finds, the channel's CAPI dataset under the Meta resource the
 * channel hangs off. `accessToken` is the per-channel creation token the
 * adapter resolved, so Meta attributes the "Creator" correctly.
 */
export const capiDatasetProvisioner =
  (channel: MetaConversionsChannel): EnsureDatasetIdInput["provisionDataset"] =>
  ({ accessToken, resourceId, resourceName }) =>
    ensureDataset({
      resourceType: capiDatasetResourceType(channel),
      resourceId,
      accessToken,
      datasetName: buildDatasetName(resourceName),
    })
