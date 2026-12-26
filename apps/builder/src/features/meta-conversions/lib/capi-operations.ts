import {
  type CapiConnectChannel,
  CapiTestEventError,
  type CapiTestEventErrorReason,
  type CustomConnectionActor,
  connectCustomConnection,
  isMetaConversionsError,
  type MetaConversionsChannel,
  MetaConversionsRequestError,
  metaConversionsService,
} from "@chatbotx.io/business"
import { ChatbotXException } from "@chatbotx.io/business/errors"
import {
  getDataset,
  sendConversionEvent,
} from "@chatbotx.io/integration-meta-conversions"
import {
  findCapiCapableIntegration,
  findCapiIntegration,
} from "./find-capi-integration"
import { isNotFound } from "./is-not-found"
import { capiDatasetProvisioner } from "./provision-capi-dataset"
import { surfaceCapiError } from "./surface-capi-error"
import {
  isTestEventRefusalCode,
  type TestEventRefusalCode,
} from "./test-event-refusal"

// The channel-generic Meta Conversions API operations behind both the builder
// actions and the public API. Authorization (super admin in the builder, the
// `channels` scope for a token) and the wording of errors stay with the caller.

type IntegrationRef = { workspaceId: string; integrationId: string }

const requireIntegration = async (
  channel: MetaConversionsChannel,
  ref: IntegrationRef,
) => {
  // Instagram Business Login channels have no Meta CAPI: they are "not found"
  // for these operations, as the builder always treated them.
  const integration = await findCapiCapableIntegration(channel, {
    id: ref.integrationId,
    workspaceId: ref.workspaceId,
  })
  if (!integration) {
    throw new ChatbotXException("Channel not found", "notFound", 404)
  }
  return integration
}

/**
 * Validates the dataset with Meta, stores it on the channel and clears a
 * user-intent disconnect (saving a dataset is the way back to connected).
 */
export async function saveCapiDataset(
  input: IntegrationRef & {
    channel: MetaConversionsChannel
    datasetId: string
    /** Message to show when Meta rejects the token; Meta's own text otherwise. */
    invalidTokenMessage?: string
  },
): Promise<void> {
  const integration = await requireIntegration(input.channel, input)
  try {
    await metaConversionsService.saveDatasetId({
      channel: input.channel,
      integration,
      datasetId: input.datasetId,
      validate: getDataset,
    })
  } catch (error) {
    surfaceCapiError(error, input.invalidTokenMessage)
  }
  await metaConversionsService.reconnectCapi({
    channel: input.channel,
    integration,
  })
}

export async function saveCapiTestEventCodeFor(
  input: IntegrationRef & {
    channel: MetaConversionsChannel
    testEventCode: string | null
  },
): Promise<void> {
  const integration = await requireIntegration(input.channel, input)
  await metaConversionsService.saveCapiTestEventCode({
    channel: input.channel,
    integration,
    testEventCode: input.testEventCode,
  })
}

/**
 * Sends one sample ViewContent (no value) to Meta's Test Events; the caller maps
 * `CapiTestEventError`. The customer is `messagingId`, else `contact`; neither is
 * refused (`sampleCustomerRequired`). Returns the contact the sample was
 * about (null for an explicit `messagingId`), never a messaging id.
 */
export async function sendCapiTestEventFor(
  input: IntegrationRef & {
    channel: MetaConversionsChannel
    /** The code of this request, never stored; omitted only by a legacy caller. */
    testEventCode?: string
    messagingId?: string
    contact?: string
    assertContactAccess?: (contactId: string) => Promise<void>
    canMatchByEmailOrPhone?: boolean
  },
): Promise<{ contactId: string | null }> {
  const integration = await requireIntegration(input.channel, input)
  try {
    return await metaConversionsService.sendTestEvent({
      channel: input.channel,
      integration,
      testEventCode: input.testEventCode,
      messagingId: input.messagingId,
      contact: input.contact,
      assertContactAccess: input.assertContactAccess,
      canMatchByEmailOrPhone: input.canMatchByEmailOrPhone,
      provisionDataset: capiDatasetProvisioner(input.channel),
      send: sendConversionEvent,
    })
  } catch (error) {
    if (error instanceof CapiTestEventError) {
      throw error
    }
    surfaceCapiError(error)
  }
}

/**
 * Creates the channel's Meta dataset with the stored token — the dedicated
 * Conversions API token when one is connected, otherwise the channel's own (no
 * credential is passed in) — and reconnects a user-intent disconnect.
 */
export async function provisionCapiDatasetFor(
  input: IntegrationRef & { channel: MetaConversionsChannel },
): Promise<void> {
  const integration = await requireIntegration(input.channel, input)
  try {
    await metaConversionsService.provisionDatasetNow({
      channel: input.channel,
      integration,
      provisionDataset: capiDatasetProvisioner(input.channel),
    })
  } catch (error) {
    surfaceCapiError(error)
  }
  await metaConversionsService.reconnectCapi({
    channel: input.channel,
    integration,
  })
}

/** Marks the Conversions API as user-disconnected; the stored dataset is kept. */
export async function disconnectCapiFor(
  input: IntegrationRef & { channel: MetaConversionsChannel },
): Promise<void> {
  const integration = await requireIntegration(input.channel, input)
  await metaConversionsService.disconnectCapi({
    channel: input.channel,
    integration,
  })
}

/**
 * Stores a dataset id and access token pasted from Events Manager: the one
 * operation behind the three builder actions and the public route, so the stored
 * state is identical. The pair is checked with Meta first and nothing is stored
 * when Meta refuses it (`invalidToken`); an Instagram Business Login channel is
 * `channelUnsupported`, a channel of another workspace `notFound`. The credential
 * is encrypted at rest and never appears in an error, a log line or the audit
 * entry (see `connectCustomConnection`).
 */
export async function connectCustomCapiFor<TChannel extends CapiConnectChannel>(
  input: IntegrationRef & {
    channel: TChannel
    datasetId: string
    accessToken: string
    actor: CustomConnectionActor
    /** Spends the per-workspace attempt budget before anything reaches Meta. */
    spendBudget: () => Promise<void>
    /** Browser only: show Meta's own message when it refuses the pair (see `connectCustomConnection`). */
    surfaceProviderMessage?: boolean
    /** Wording for the browser, which translates its messages; the API keeps the stable English ones. */
    messages?: Partial<Record<CustomConnectionMessageKey, string>>
  },
): Promise<{ datasetId: string; capiConnected: true }> {
  const { messages } = input
  const integration = await findCapiIntegration(input.channel, {
    id: input.integrationId,
    workspaceId: input.workspaceId,
  })
  if (!integration) {
    throw new ChatbotXException(
      messages?.notFound ?? "Channel not found",
      "notFound",
      404,
    )
  }
  try {
    return await connectCustomConnection({
      channel: input.channel,
      integration,
      datasetId: input.datasetId,
      accessToken: input.accessToken,
      actor: input.actor,
      spendBudget: input.spendBudget,
      surfaceProviderMessage: input.surfaceProviderMessage,
    })
  } catch (error) {
    const key = customConnectionMessageKey(error)
    const message = key && messages?.[key]
    if (!message) {
      throw error
    }
    throw key === "notFound"
      ? new ChatbotXException(message, "notFound", 404)
      : new MetaConversionsRequestError(key, message)
  }
}

/** The refusals of a custom connection a browser shows in its own words. */
type CustomConnectionMessageKey =
  | "notFound"
  | "invalidToken"
  | "channelUnsupported"
  | "rateLimited"

const customConnectionRefusals: readonly CustomConnectionMessageKey[] = [
  "invalidToken",
  "channelUnsupported",
  "rateLimited",
]

/** Which translatable refusal `error` is: a stable code of the service, or the channel gone after the write. */
function customConnectionMessageKey(
  error: unknown,
): CustomConnectionMessageKey | undefined {
  if (isNotFound(error)) {
    return "notFound"
  }
  return customConnectionRefusals.find((key) =>
    isMetaConversionsError(error, key),
  )
}

/** What the legacy `capiTestEventRefused` code says for each refusal that has no code of its own. */
const capiTestEventRefusalMessages: Partial<
  Record<CapiTestEventErrorReason, string>
> = {
  testEventCodeRequired:
    "Pass `testEventCode` (the code Events Manager shows under Test events). Without it the call needs a code saved with `setCapiTestEventCode`, which is deprecated.",
  capiDisconnected:
    "Conversions API is disconnected for this channel. Save a dataset to reconnect it.",
  invalidMessagingId: "`messagingId` is not a valid messaging id.",
}

/** The stable code of a refused test event, or null when it has none of its own (or is not a refusal). */
export function capiTestEventRefusalCodeOf(
  error: unknown,
): TestEventRefusalCode | null {
  return error instanceof CapiTestEventError &&
    isTestEventRefusalCode(error.reason)
    ? error.reason
    : null
}

/**
 * Turns a refused test event into its API error: a stable code where there is
 * one (`sampleCustomerRequired`, `testEventCodeInvalid`), else the legacy
 * `capiTestEventRefused`. A Meta rejection is `capiRequestFailed`; anything else is
 * rethrown as it is.
 */
export function throwCapiTestEventRefusal(error: unknown): never {
  if (!(error instanceof CapiTestEventError)) {
    return surfaceCapiError(error)
  }
  const code = capiTestEventRefusalCodeOf(error)
  if (code) {
    throw new MetaConversionsRequestError(code)
  }
  throw new ChatbotXException(
    capiTestEventRefusalMessages[error.reason] ?? error.reason,
    "capiTestEventRefused",
    422,
  )
}
