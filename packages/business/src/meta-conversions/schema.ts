import {
  metaCapiEventChannelSchema,
  metaCapiEventSourceSchema,
  metaCapiStatusSchema,
} from "@chatbotx.io/database/schema"
import type {
  IntegrationInstagramModel,
  IntegrationMessengerModel,
  IntegrationWhatsappModel,
  MetaCapiEventModel,
} from "@chatbotx.io/database/types"
import { withMetaCapiEventRefinements } from "@chatbotx.io/flow-config"
import {
  defaultMetaCapiActionSource,
  hashedCapiUserDataSchema,
  metaCapiActionSourceSchema,
  metaCapiContentTypeSchema,
  metaCapiCurrencySchema,
  metaCapiEventNameSchema,
  metaCapiOrderIdSchema,
  metaCapiValueSchema,
} from "@chatbotx.io/utils/meta-capi"
import { z } from "zod"
import type { ChannelIdentity } from "./channel-identity"
import { splitContentIds } from "./event-input"

const capiDatasetIdSchema = z.string().trim().regex(/^\d+$/)
const capiAccessTokenSchema = z.string().trim().min(1)
/**
 * Business-boundary input for enqueuing a Meta CAPI event, shared by the
 * flow-step handler and the trigger executor — both resolve any
 * `{{variable}}` templates first, then parse the resolved fields here.
 * `eventName`/`actionSource` default the same way the flow-config field
 * schema does, so a caller that omits them still produces today's
 * LeadSubmitted / business_messaging row. The Purchase cross-field rule and
 * the action-source event catalog are the exact same refinements the
 * flow/trigger schemas use — reused, not re-implemented.
 */
export const enqueueEventInput = withMetaCapiEventRefinements(
  z.object({
    workspaceId: z.string().min(1),
    channel: metaCapiEventChannelSchema,
    contactInboxId: z.string().min(1),
    inboxId: z.string().min(1),
    sourceKey: z.string().min(1),
    source: metaCapiEventSourceSchema,
    eventName: metaCapiEventNameSchema.default("LeadSubmitted"),
    actionSource: metaCapiActionSourceSchema.default(
      defaultMetaCapiActionSource,
    ),
    contentType: metaCapiContentTypeSchema.optional(),
    contentIds: z.preprocess(
      splitContentIds,
      z.array(z.string().min(1)).min(1).optional(),
    ),
    value: metaCapiValueSchema.optional(),
    currency: metaCapiCurrencySchema.optional(),
    contentCategory: z.string().trim().min(1).max(200).optional(),
    contentName: z.string().trim().min(1).max(200).optional(),
    // Meta `custom_data.order_id`; only a manual event sets it.
    orderId: metaCapiOrderIdSchema.optional(),
    occurredAt: z.date().optional(),
    // Hashed `em`/`ph` a member supplied with a manual event; merged with the
    // contact's own hashes by the worker. Never plaintext.
    userData: hashedCapiUserDataSchema.optional(),
    createdById: z.string().min(1).optional(),
    conversationId: z.string().min(1).optional(),
  }),
)

/**
 * `z.input`, not `z.infer`: `eventName`/`actionSource` are `.default()`ed,
 * so under `z.infer` (the *output* type) they would be required — which
 * would break any caller that omits them and relies on this schema's
 * defaults.
 */
export type EnqueueEventInput = z.input<typeof enqueueEventInput>

/** The validated, defaulted form of `EnqueueEventInput`. */
export type ParsedEnqueueEventInput = z.output<typeof enqueueEventInput>

export type MetaConversionsChannel = EnqueueEventInput["channel"]

/**
 * Channels with a CAPI *connect* UI (custom connection + disconnect).
 * WhatsApp gained a Custom connection + Disconnect flow in v1.7 — the
 * workaround to send WhatsApp CAPI while the embedded-signup `config_id`
 * does not yet grant `whatsapp_business_manage_events` — so it is included
 * here alongside messenger/instagram. Methods narrowed to this type are a
 * compile error to call with a channel outside this set, not a runtime
 * throw.
 */
export type CapiConnectChannel = "messenger" | "instagram" | "whatsapp"

export type MetaConversionsIntegrationByChannel = {
  messenger: IntegrationMessengerModel
  instagram: IntegrationInstagramModel
  whatsapp: IntegrationWhatsappModel
}

export type MetaConversionsIntegration =
  MetaConversionsIntegrationByChannel[MetaConversionsChannel]

export type CapiScopeCheckInput = {
  accessToken: string
  resourceId: string
}

export type DatasetProvisionInput = {
  /** Preferred token for the create call (e.g. WhatsApp's System User token). */
  accessToken: string
  /**
   * Token to retry the create with when Meta rejects `accessToken` for
   * authorization reasons, or `null`/omitted when the channel has no alternative
   * token. `ensureDatasetId` handles the retry channel-agnostically.
   */
  fallbackAccessToken?: string | null
  resourceId: string
  /**
   * Display name of the underlying Meta resource (page / IG page / WABA name).
   * Callers turn this into the dataset name so a freshly provisioned dataset
   * reads as `"{resourceName} Event Data"` in Events Manager instead of Meta's
   * default "unknown Event Data".
   */
  resourceName: string
}

export type DatasetValidationInput = {
  datasetId: string
  accessToken: string
}

export type RefreshCapiScopeCacheInput<
  TChannel extends MetaConversionsChannel = MetaConversionsChannel,
> = {
  channel: TChannel
  integration: MetaConversionsIntegrationByChannel[TChannel]
  checkScope: (input: CapiScopeCheckInput) => Promise<boolean>
  now?: Date
  maxAgeMs?: number
}

export type EnsureDatasetIdInput<
  TChannel extends MetaConversionsChannel = MetaConversionsChannel,
> = {
  channel: TChannel
  integration: MetaConversionsIntegrationByChannel[TChannel]
  provisionDataset: (input: DatasetProvisionInput) => Promise<string>
}

export type SaveDatasetIdInput<
  TChannel extends MetaConversionsChannel = MetaConversionsChannel,
> = {
  channel: TChannel
  integration: MetaConversionsIntegrationByChannel[TChannel]
  datasetId: string
  validate: (input: DatasetValidationInput) => Promise<string>
}

/**
 * Meta issues codes like `TEST12345`; accept any short token so a future
 * format change on Meta's side does not lock users out. `null` clears it.
 */
export const saveCapiTestEventCodeInput = z.object({
  testEventCode: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .regex(/^[A-Za-z0-9_-]+$/)
    .nullable(),
})

export type SaveCapiTestEventCodeInput<
  TChannel extends MetaConversionsChannel = MetaConversionsChannel,
> = {
  channel: TChannel
  integration: MetaConversionsIntegrationByChannel[TChannel]
  testEventCode: string | null
}

export type CapiTestEventSendInput<
  TChannel extends MetaConversionsChannel = MetaConversionsChannel,
> = {
  datasetId: string
  accessToken: string
  testEventCode: string
  event: {
    eventName: "Purchase"
    occurredAt: Date
    eventId: string
    value: string
    currency: string
  } & ChannelIdentity<TChannel>
}

export type SendTestEventInput<
  TChannel extends MetaConversionsChannel = MetaConversionsChannel,
> = {
  channel: TChannel
  integration: MetaConversionsIntegrationByChannel[TChannel]
  messagingId: string
  provisionDataset: EnsureDatasetIdInput<TChannel>["provisionDataset"]
  send: (input: CapiTestEventSendInput<TChannel>) => Promise<void>
}

export type ProvisionDatasetNowInput<
  TChannel extends MetaConversionsChannel = MetaConversionsChannel,
> = EnsureDatasetIdInput<TChannel>

export type SaveCapiAccessTokenInput<
  TChannel extends CapiConnectChannel = CapiConnectChannel,
> = {
  channel: TChannel
  integration: MetaConversionsIntegrationByChannel[TChannel]
  accessToken: string
  datasetId: string
  validate: (input: DatasetValidationInput) => Promise<string>
}

export type ConnectCapiWithTokenInput<
  TChannel extends CapiConnectChannel = CapiConnectChannel,
> = {
  channel: TChannel
  integration: MetaConversionsIntegrationByChannel[TChannel]
  /** Token minted by the dedicated Conversions API OAuth, never the channel token. */
  accessToken: string
  provisionDataset: EnsureDatasetIdInput<TChannel>["provisionDataset"]
  /** Checks a dataset id against the new token; used to keep a dataset the row already stores. */
  validate: (input: DatasetValidationInput) => Promise<string>
}

export type ClearCapiAccessTokenInput<
  TChannel extends CapiConnectChannel = CapiConnectChannel,
> = {
  channel: TChannel
  integration: MetaConversionsIntegrationByChannel[TChannel]
}

export const saveDatasetIdInput = z.object({
  datasetId: capiDatasetIdSchema,
})

export const connectCapiWithTokenInput = z.object({
  accessToken: capiAccessTokenSchema,
})

export const saveCapiAccessTokenInput = z.object({
  accessToken: capiAccessTokenSchema,
  datasetId: capiDatasetIdSchema,
})

export const finishSendingInput = z.object({
  id: z.string().min(1),
  workspaceId: z.string().min(1),
  claimToken: z.string().min(1),
  to: metaCapiStatusSchema.exclude(["pending", "sending"]),
  capiSentAt: z.date().optional(),
  capiError: z.string().nullable().optional(),
})

export type FinishSendingInput = z.infer<typeof finishSendingInput>

/** The statuses a claimed event ends in, and the send lease one worker holds on it. */
export type {
  MetaCapiFinishStatus,
  MetaCapiLeaseRef as MetaCapiLease,
} from "@chatbotx.io/database/repositories"

export type FindWorkspaceEventInput = Pick<
  MetaCapiEventModel,
  "id" | "workspaceId"
>
