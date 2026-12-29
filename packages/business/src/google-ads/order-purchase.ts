import type { GoogleAdsOrderPurchase } from "@chatbotx.io/database/partials"
import { contactInboxRepository } from "@chatbotx.io/database/repositories"
import type { OrderModel } from "@chatbotx.io/database/types"
import { isSendableConversionAction } from "@chatbotx.io/utils/google-click"
import { contactInboxService } from "../contact-inbox/service"
import { validationException } from "../errors"
import { googleAdsSettingsService } from "../google-ads-settings/service"
import { integrationGoogleAdsService } from "../integration-google-ads/service"
import { logger } from "../logger"
import { toConsentInput } from "./consent"
import { recordGoogleAdsConversion } from "./record-conversion"

/** Google's category name for a purchase action. */
const PURCHASE_CATEGORY = "PURCHASE"

export type GoogleAdsOrderConversionAction = {
  id: string
  name: string
  category: string | null
}

export type GoogleAdsOrderPurchaseView = GoogleAdsOrderPurchase & {
  /** Actions that can receive conversions (enabled, not externally attributed). */
  conversionActions: GoogleAdsOrderConversionAction[]
  /** The first sendable `PURCHASE` action: a suggestion only, never sent to on its own. */
  suggestedConversionActionId: string | null
  /** Whether the workspace has a Google Ads account ready to receive conversions. */
  accountReady: boolean
}

export const sendableActionsOf = async (
  workspaceId: string,
): Promise<{
  accountReady: boolean
  actions: GoogleAdsOrderConversionAction[]
}> => {
  const setup = await integrationGoogleAdsService.getSetup(workspaceId)
  const accountReady = setup?.readiness === "ready"
  const actions = (setup?.integration.conversionActions ?? [])
    .filter((action) => isSendableConversionAction(action))
    .map((action) => ({
      id: action.id,
      name: action.name,
      category: action.category ?? null,
    }))
  return { accountReady, actions }
}

/** The order setting with the actions it may point at, for the settings card and the API. */
export const getGoogleAdsOrderPurchase = async (
  workspaceId: string,
): Promise<GoogleAdsOrderPurchaseView> => {
  const [setting, { accountReady, actions }] = await Promise.all([
    googleAdsSettingsService.getOrderPurchase(workspaceId),
    sendableActionsOf(workspaceId),
  ])
  return {
    ...setting,
    conversionActions: actions,
    suggestedConversionActionId:
      actions.find((action) => action.category === PURCHASE_CATEGORY)?.id ??
      null,
    accountReady,
  }
}

/**
 * Saves the order setting. Turning it on needs an action of the connected
 * account that can receive conversions; turning it off keeps the chosen one.
 */
export const updateGoogleAdsOrderPurchase = async (
  workspaceId: string,
  input: GoogleAdsOrderPurchase,
): Promise<GoogleAdsOrderPurchaseView> => {
  if (input.enabled) {
    const { actions } = await sendableActionsOf(workspaceId)
    if (!actions.some((action) => action.id === input.conversionActionId)) {
      throw validationException(
        "conversionActionId",
        "This conversion action cannot receive conversions. Pick one from googleAds.getOrderSettings.",
      )
    }
  }
  await googleAdsSettingsService.updateOrderPurchase(workspaceId, input)
  return await getGoogleAdsOrderPurchase(workspaceId)
}

/** What became of an order's Google Ads conversion. */
export type OrderGoogleAdsSignal =
  | { status: "submitted"; eventId: string }
  | { status: "skipped"; reason: string }

/** The inbox that holds the Google click: the order's own, else the customer's latest clicked one. */
const resolveClickInboxId = async (
  order: Pick<OrderModel, "workspaceId" | "contactId" | "contactInboxId">,
): Promise<string | null> => {
  if (order.contactInboxId) {
    const own = await contactInboxRepository.findGoogleClickAttribution({
      workspaceId: order.workspaceId,
      contactInboxId: order.contactInboxId,
    })
    if (own) {
      return order.contactInboxId
    }
  }
  if (!order.contactId) {
    return order.contactInboxId
  }
  const latest = await contactInboxService.findLatestGoogleClickInboxByContact({
    workspaceId: order.workspaceId,
    contactId: order.contactId,
  })
  return latest?.id ?? order.contactInboxId
}

/**
 * Reports a confirmed, paid order to the Google Ads conversion action the
 * workspace chose (`googleAds.updateOrderSettings`), with the order's value
 * and currency. Only customers who came from a Google ad (a gclid or gbraid on
 * their conversation) can be reported; the others are `noClick`.
 *
 * Once per order: `id` mode with the order id gives one transaction id per
 * order and action, so asking again recovers the first event. Best effort: a
 * refusal is answered `skipped`, an error is logged, nothing is thrown.
 */
export const sendOrderGoogleAdsConversion = async (
  order: OrderModel,
): Promise<OrderGoogleAdsSignal> => {
  try {
    const setting = await googleAdsSettingsService.getOrderPurchase(
      order.workspaceId,
    )
    if (!(setting.enabled && setting.conversionActionId)) {
      return { status: "skipped", reason: "notConfigured" }
    }
    const contactInboxId = await resolveClickInboxId(order)
    if (!contactInboxId) {
      return { status: "skipped", reason: "noClick" }
    }
    const stored = await googleAdsSettingsService.getConsent(order.workspaceId)
    if (stored.status === "invalid") {
      return { status: "skipped", reason: "consentInvalid" }
    }
    // No contact template is resolved here: a consent read from a variable is
    // omitted, exactly as an empty contact field would be.
    const consent = toConsentInput(stored.consent, {})
    if (!consent.ok) {
      return { status: "skipped", reason: "consentInvalid" }
    }
    const result = await recordGoogleAdsConversion({
      workspaceId: order.workspaceId,
      contactInboxId,
      source: "order",
      scopeId: order.id,
      conversionActionId: setting.conversionActionId,
      value: String(order.total),
      currency: order.currency,
      recordedAt: new Date(),
      dedupMode: "id",
      dedupId: order.id,
      consent: consent.consent,
    })
    if (result.status === "queued") {
      return { status: "submitted", eventId: result.event.id }
    }
    return { status: "skipped", reason: result.status }
  } catch (err) {
    logger.warn(
      { err, orderId: order.id },
      "[order] could not send the conversion to Google Ads",
    )
    return { status: "skipped", reason: "error" }
  }
}
