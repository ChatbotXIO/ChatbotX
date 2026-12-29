import type { DatabaseClient } from "@chatbotx.io/database/client"
import type {
  AdsLeadSignalDestinationTarget,
  GoogleAdsEventOptions,
} from "@chatbotx.io/database/partials"
import { googleAdsConversionEventRepository } from "@chatbotx.io/database/repositories"
import type { GoogleAdsConversionEventModel } from "@chatbotx.io/database/types"
import {
  type GoogleAdsAuthValue,
  uploadMethodOf,
} from "@chatbotx.io/integration-google-ads"
import type { GoogleAdsConsentInput } from "./consent"
import { resolveSetup } from "./record-conversion"
import { resolvedConversionValueSchema } from "./schema"
import { enqueueSend } from "./send-queue"
import { computeSendDelayMs } from "./timing"
import { buildTransactionId } from "./transaction-id"

/** Everything of a lead signal a Google Ads conversion is made from; all of it was frozen when the signal was made. */
export type RecordLeadConversionInput = {
  workspaceId: string
  /** The signal id: it is the conversion's `transactionId` identity (Google's order id), so one signal is one conversion. */
  signalId: string
  destination: AdsLeadSignalDestinationTarget
  clickId: string
  /** When the click was received; the lead's own time is the closest we have. */
  clickReceivedAt: Date
  occurredAt: Date
  value: string | null
  currency: string | null
  /** The consent the workspace configured, resolved for this lead by the caller (never guessed here). */
  consent: GoogleAdsConsentInput
}

export type RecordLeadConversionResult =
  | {
      status: "recorded"
      event: GoogleAdsConversionEventModel
      /** Queues the upload; call it after the transaction committed. */
      enqueue: () => Promise<void>
    }
  /** No ready Google Ads account. */
  | { status: "noAccount" }
  /** The connected account is not the one the signal was judged against. */
  | { status: "accountChanged" }
  | { status: "actionUnavailable" }
  | { status: "invalidValue" }

/**
 * Records the Google Ads conversion of a lead signal, in the caller's transaction, through the
 * same event table, delivery job, status polling and expiry guards as every other Google Ads
 * conversion. The transaction id comes from the signal id and the frozen account and action, so
 * recording the same signal again finds the same event instead of making a second conversion.
 */
export const recordGoogleAdsLeadConversion = async (
  input: RecordLeadConversionInput,
  tx: DatabaseClient,
): Promise<RecordLeadConversionResult> => {
  const value = resolvedConversionValueSchema.safeParse({
    value: input.value ?? undefined,
    currency: input.currency ?? undefined,
  })
  if (!value.success) {
    return { status: "invalidValue" }
  }
  const account = await resolveSetup({
    workspaceId: input.workspaceId,
    conversionActionId: input.destination.conversionActionId,
  })
  if (!account.ok) {
    return account.refusal.status === "noAccount"
      ? { status: "noAccount" }
      : { status: "actionUnavailable" }
  }
  const { setup, conversionCustomerId, action } = account.value
  if (
    setup.integration.customerId !== input.destination.customerId ||
    conversionCustomerId !== input.destination.conversionCustomerId
  ) {
    return { status: "accountChanged" }
  }
  const transactionId = await buildTransactionId({
    workspaceId: input.workspaceId,
    conversionCustomerId,
    conversionActionId: action.id,
    mode: "id",
    dedupId: input.signalId,
  })
  const options: GoogleAdsEventOptions = {
    version: 1,
    identity: {
      version: 1,
      configuredPolicy: "id",
      effectivePolicy: "id",
      keySource: "explicit",
      id: input.signalId,
    },
    timeSource: "provided",
    consent: input.consent,
  }
  const inserted =
    await googleAdsConversionEventRepository.insertIgnoreDuplicate(
      {
        workspaceId: input.workspaceId,
        integrationGoogleAdsId: setup.integration.id,
        contactInboxId: null,
        referralEventId: null,
        customerId: setup.integration.customerId,
        loginCustomerId: setup.integration.loginCustomerId,
        conversionCustomerId,
        conversionActionId: action.id,
        conversionActionName: action.name,
        conversionActionCategory: action.category,
        lookbackWindowDays: action.clickThroughLookbackWindowDays,
        // Not a messaging channel: the column only says which channel recorded a conversion.
        channel: "api",
        source: "lead",
        scopeId: input.signalId,
        clickIdType: "gclid",
        clickId: input.clickId,
        googleClickReceivedAt: input.clickReceivedAt,
        occurredAt: input.occurredAt,
        value: value.data.value ?? null,
        currency: value.data.currency ?? null,
        transactionId,
        options,
        uploadMethod: uploadMethodOf(
          setup.integration.auth as GoogleAdsAuthValue,
        ),
        status: "pending",
        attempt: 0,
        processingAttempts: 0,
      },
      tx,
    )
  const event =
    inserted ??
    (await googleAdsConversionEventRepository.findByTransactionId(
      { workspaceId: input.workspaceId, transactionId },
      tx,
    ))
  if (!event) {
    throw new Error("The Google Ads conversion of a lead signal was not stored")
  }
  return {
    status: "recorded",
    event,
    enqueue: async () => {
      if (inserted) {
        await enqueueSend(
          event,
          0,
          computeSendDelayMs(input.clickReceivedAt, new Date()),
        )
      }
    },
  }
}
