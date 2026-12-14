import {
  getMetaOrderEvents,
  type MetaOrderEvent,
  type MetaOrderEventView,
  setMetaOrderEvents,
} from "../ads-conversion/order-event-rules"
import type { RuleEditor } from "../ads-conversion/rule-values"
import { conversionsService } from "../conversions/service"
import { ecommerceSettingsService } from "../ecommerce-settings/service"
import { validationException } from "../errors"
import {
  type GoogleAdsOrderPurchaseView,
  getGoogleAdsOrderPurchase,
  updateGoogleAdsOrderPurchase,
} from "../google-ads/order-purchase"
import {
  type TiktokConnectionStatus,
  tiktokEventsService,
} from "../tiktok-events/service"

/**
 * Every ad platform a member's confirmed, paid Inbox order can be reported
 * to, side by side: the store's "Report orders to ads" page and
 * `ecommerceSettings.getAdSignals`. Each switch is stored where the platform
 * keeps its own settings; this only reads and writes them together.
 */
export type OrderAdSignalsView = {
  meta: {
    enabled: boolean
    /** How many Meta destinations (a dataset on a channel) are connected. */
    connectedDestinations: number
    /**
     * The order milestones sent on their own (Auto send rules), only for
     * customers who came from a Meta ad.
     */
    orderEvents: MetaOrderEventView[]
  }
  googleAds: GoogleAdsOrderPurchaseView
  tiktok: {
    enabled: boolean
    sendAllOrders: boolean
    connected: boolean
    status: TiktokConnectionStatus
  }
}

export type OrderAdSignalsPatch = {
  meta?: {
    enabled?: boolean
    orderEvents?: Partial<Record<MetaOrderEvent, boolean>>
  }
  googleAds?: { enabled: boolean; conversionActionId: string | null }
  tiktok?: { enabled?: boolean; sendAllOrders?: boolean }
}

export const getOrderAdSignals = async (
  workspaceId: string,
): Promise<OrderAdSignalsView> => {
  const [adSignals, connectedDestinations, orderEvents, googleAds, tiktok] =
    await Promise.all([
      ecommerceSettingsService.getAdSignals(workspaceId),
      conversionsService.countConnectedMetaDestinations(workspaceId),
      getMetaOrderEvents(workspaceId),
      getGoogleAdsOrderPurchase(workspaceId),
      tiktokEventsService.getConnection(workspaceId),
    ])
  return {
    meta: { enabled: adSignals.meta, connectedDestinations, orderEvents },
    googleAds,
    tiktok: {
      enabled: tiktok.orderPurchaseEnabled,
      sendAllOrders: tiktok.sendAllOrders,
      connected: tiktok.connected,
      status: tiktok.status,
    },
  }
}

/**
 * Changes only the platforms given. Google Ads needs a conversion action that
 * can receive conversions to be turned on; TikTok needs a connection. Checked
 * before anything is saved, so a refusal changes nothing.
 */
export const updateOrderAdSignals = async (
  workspaceId: string,
  patch: OrderAdSignalsPatch,
  editor: RuleEditor,
): Promise<OrderAdSignalsView> => {
  if (patch.tiktok) {
    const connection = await tiktokEventsService.getConnection(workspaceId)
    if (!connection.connected) {
      throw validationException(
        "tiktok",
        "TikTok Events is not connected. Connect it with tiktokEvents.connect first.",
      )
    }
  }
  if (
    patch.meta?.orderEvents &&
    Object.values(patch.meta.orderEvents).includes(true) &&
    (await conversionsService.countConnectedMetaDestinations(workspaceId)) === 0
  ) {
    throw validationException(
      "meta",
      "No Meta destination is connected. Connect one in Conversions → Destinations first.",
    )
  }
  if (patch.googleAds) {
    await updateGoogleAdsOrderPurchase(workspaceId, patch.googleAds)
  }
  if (patch.meta?.enabled !== undefined) {
    await ecommerceSettingsService.setAdSignals(workspaceId, {
      meta: patch.meta.enabled,
    })
  }
  if (patch.meta?.orderEvents) {
    await setMetaOrderEvents({
      workspaceId,
      events: patch.meta.orderEvents,
      editor,
    })
  }
  if (patch.tiktok) {
    await tiktokEventsService.update({
      workspaceId,
      orderPurchaseEnabled: patch.tiktok.enabled,
      sendAllOrders: patch.tiktok.sendAllOrders,
    })
  }
  return await getOrderAdSignals(workspaceId)
}
