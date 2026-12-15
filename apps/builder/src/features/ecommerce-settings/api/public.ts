import {
  ecommerceSettingsService,
  getOrderAdSignals,
  getOrderMessageTemplates,
  updateOrderAdSignals,
  updateOrderMessageTemplates,
} from "@chatbotx.io/business"
import { orderMessageTemplatesSchema } from "@chatbotx.io/database/partials"
import {
  possibleErrorsOnFindingResource,
  possibleErrorsOnMutatingResource,
  possibleErrorsOnSettingOrderMessageTemplates,
  possibleErrorsOnUpdatingEcommerceSettings,
} from "@/lib/orpc/orpc-error-helper"
import { workspaceTokenAuthAPIForScope } from "@/orpc"
import { getEcommerceSettings } from "../lib/get-ecommerce-settings"
import {
  orderAdSignalsResponse,
  updateOrderAdSignalsRequest,
} from "../schema/ad-signals"
import {
  ecommerceSettingsPublicResource,
  toEcommerceSettingsPatch,
  updateEcommerceSettingsPublicRequest,
} from "../schema/public"

const workspaceTokenAuthAPI = workspaceTokenAuthAPIForScope("ecommerce")
// What reaches the ad platforms is the `ads` scope's, as on `googleAds.*` and `tiktokEvents.*`.
const adsTokenAuthAPI = workspaceTokenAuthAPIForScope("ads")

export const ecommerceSettingsPublicRouter = {
  get: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/ecommerce/settings",
      summary: "Get store settings",
      description:
        "The store's general, payment, shipping and checkout settings. A workspace that never saved any gets the defaults.",
      tags: ["Ecommerce Settings"],
    })
    .output(ecommerceSettingsPublicResource)
    .errors(possibleErrorsOnFindingResource)
    .handler(
      async ({ context }) => await getEcommerceSettings(context.workspace.id),
    ),

  update: workspaceTokenAuthAPI
    .route({
      method: "PATCH",
      path: "/v1/ecommerce/settings",
      summary: "Update store settings",
      description:
        'Send only the groups and fields to change, e.g. `{"payments":{"currency":"VND","currencySymbol":"₫","currencyPosition":"after"}}`. `checkoutMode` `externalLink` needs `checkoutLink`; `flow` needs `checkoutFlowId` from `flows.list`. `shippingType` `pickup` needs `storeAddress`. `defaultShippingCountry` must be in `shippingCountries`.',
      tags: ["Ecommerce Settings"],
    })
    .input(updateEcommerceSettingsPublicRequest)
    .output(ecommerceSettingsPublicResource)
    .errors(possibleErrorsOnUpdatingEcommerceSettings)
    .handler(async ({ context, input }) => {
      await ecommerceSettingsService.update({
        workspaceId: context.workspace.id,
        patch: toEcommerceSettingsPatch(input),
      })
      return await getEcommerceSettings(context.workspace.id)
    }),

  getOrderMessageTemplates: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/ecommerce/order-message-templates",
      summary: "Get order confirmation templates",
      description:
        "The approved templates a member's order (created in a conversation, `orders.create` with `conversationId`) is confirmed with, keyed by inbox id (`inboxes.list`): `whatsapp` (an approved WhatsApp template, so the confirmation reaches the customer outside the 24-hour window) and `zaloZns` (a Zalo ZNS template sent to the order's phone). Each variable is filled with an order detail (`{ field }`) or a fixed text (`{ text }`). An inbox without one gets the confirmation text.",
      tags: ["Ecommerce Settings"],
    })
    .output(orderMessageTemplatesSchema)
    .errors(possibleErrorsOnFindingResource)
    .handler(({ context }) => getOrderMessageTemplates(context.workspace.id)),

  updateOrderMessageTemplates: workspaceTokenAuthAPI
    .route({
      method: "PUT",
      path: "/v1/ecommerce/order-message-templates",
      summary: "Set order confirmation templates",
      description:
        'Replaces every order confirmation template. `whatsapp.<inboxId>.templateId` is an approved template of that WhatsApp number (`whatsappTemplates.list`) and `params` maps each of its variable keys (`whatsappTemplates.get`) to an order `field` (`orderNumber`, `customerName`, `customerPhone`, `total`, `itemCount`, `itemsSummary`, `paymentMethod`, `paymentStatus`, `shippingAddress`, `orderDate`) or a fixed `text`. `zaloZns.<inboxId>` is an approved ZNS template of that Official Account (`zaloChannels.listZnsTemplates`) and `params` maps its parameter names (`zaloChannels.getZnsTemplate`); ZNS is sent to the order\'s Vietnamese phone number and charged by Zalo; an Official Account Zalo refuses ZNS for (`permission: "denied"` in `zaloChannels.listZnsTemplates`) is a 422. A template of another number or account, an unknown or missing variable is a 422 naming the entry. Send `{}` to go back to the confirmation text.',
      tags: ["Ecommerce Settings"],
    })
    .input(orderMessageTemplatesSchema)
    .output(orderMessageTemplatesSchema)
    .errors(possibleErrorsOnSettingOrderMessageTemplates)
    .handler(({ context, input }) =>
      updateOrderMessageTemplates(context.workspace.id, input),
    ),

  getAdSignals: adsTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/ecommerce/ad-signals",
      summary: "Get order ad signals",
      description:
        "Which ad platforms a confirmed, paid Inbox order (`orders.create` with `conversationId`) is reported to, each once per order: `meta` (a `Purchase` to the Meta dataset of the order's channel), `googleAds` (the conversion action, only customers who came from a Google ad) and `tiktok` (a `Purchase` to the TikTok pixel). Shows whether each platform is connected.",
      tags: ["Ecommerce Settings"],
    })
    .output(orderAdSignalsResponse)
    .errors(possibleErrorsOnFindingResource)
    .handler(({ context }) => getOrderAdSignals(context.workspace.id)),

  updateAdSignals: adsTokenAuthAPI
    .route({
      method: "PATCH",
      path: "/v1/ecommerce/ad-signals",
      summary: "Update order ad signals",
      description:
        'Send only the platforms to change, e.g. `{"meta":{"enabled":false}}`. `meta.orderEvents` turns order milestones (`orderCreated`, `orderShipped`, `orderDelivered`, `orderCanceled`, `orderReturned`) on or off as Auto send rules on every connected Meta destination; turning one on with no connected destination is 422. `googleAds` is the same as `googleAds.updateOrderSettings` (turning it on needs a `conversionActionId` from `conversionActions`). `tiktok` needs a TikTok Events connection (`tiktokEvents.connect`), else 422. Nothing is saved when one platform is refused. Applies to orders confirmed or paid from now on.',
      tags: ["Ecommerce Settings"],
    })
    .input(updateOrderAdSignalsRequest)
    .output(orderAdSignalsResponse)
    .errors(possibleErrorsOnMutatingResource)
    .handler(({ context, input }) =>
      updateOrderAdSignals(context.workspace.id, input, { kind: "api" }),
    ),
}
