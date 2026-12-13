import type { DatabaseClient } from "@chatbotx.io/database/client"
import {
  type CheckoutPaymentMethod,
  ECOMMERCE_SETTINGS_DEFAULTS,
  type EcommerceCheckoutSettings,
  type EcommerceGeneralSettings,
  type EcommercePaymentSettings,
  type EcommerceProFeature,
  type EcommerceSettings,
  type EcommerceShippingSettings,
  type ExternalStoreSource,
  ecommerceProFeatures,
  ecommerceSettingsSchema,
  isExternalStoreSource,
  isOnlinePaymentMethod,
  type OrderAdSignals,
  type OrderMessageTemplates,
  type StoreSource,
} from "@chatbotx.io/database/partials"
import {
  type EcommerceSettingsValues,
  ecommerceSettingsRepository,
  paymentProviderRepository,
} from "@chatbotx.io/database/repositories"
import type { EcommerceSettingsModel } from "@chatbotx.io/database/types"
import { isPaypalCurrency } from "@chatbotx.io/payments"
import { withCache } from "@chatbotx.io/redis"
import { BaseService } from "../base.service"
import { ecommerceOpenHoursService } from "../ecommerce-open-hours/service"
import { ChatbotXException, validationException } from "../errors"
import { flowService } from "../flow/service"
import { logger } from "../logger"
import {
  paymentCurrencyUnsupportedException,
  paymentProviderNotConnectedException,
} from "../payment-provider/errors"
import { shopifyIntegrationService } from "../shopify/integration.service"
import {
  assertReferencable,
  assertResourceEditable,
  changedKeysOf,
} from "../template/installed-resource.service"
import { withTemplateLockedTransaction } from "../template/template-resource-locks"
import { wooCommerceIntegrationService } from "../woocommerce/integration.service"
import {
  assertExternalStoreConnected,
  currencySymbolFor,
  ecommerceSettingsCacheTag,
  resolveStoreSource,
} from "./store-source"

export type EcommerceSettingsPatch = {
  general?: Partial<EcommerceGeneralSettings>
  payments?: Partial<EcommercePaymentSettings>
  shipping?: Partial<EcommerceShippingSettings>
  checkout?: Partial<EcommerceCheckoutSettings>
}

export type EcommerceProFeatureAccess = Record<EcommerceProFeature, boolean>

const toSettings = (row: EcommerceSettingsModel): EcommerceSettings => ({
  general: {
    storeSource: row.storeSource,
    orderingAvailable: row.orderingAvailable,
    webshopProductView: row.webshopProductView,
    openHoursId: row.openHoursId,
    searchProducts: row.searchProducts,
    facebookPixelId: row.facebookPixelId,
    abandonedCartDelayMinutes: row.abandonedCartDelayMinutes,
    abandonedCartFlowId: row.abandonedCartFlowId,
    productButtons: row.productButtons,
    productImageSize: row.productImageSize,
    allowRateOrders: row.allowRateOrders,
    notifyOnCartStatusChange: row.notifyOnCartStatusChange,
  },
  payments: {
    paymentMethods: row.paymentMethods,
    currency: row.currency,
    currencyPosition: row.currencyPosition,
    currencySymbol: row.currencySymbol,
    serviceFeePercent: row.serviceFeePercent,
  },
  shipping: {
    shippingType: row.shippingType,
    storeAddress: row.storeAddress,
    shippingCountries: row.shippingCountries,
    defaultShippingCountry: row.defaultShippingCountry,
    deliveryCost: row.deliveryCost,
  },
  checkout: {
    checkoutMode: row.checkoutMode,
    checkoutLink: row.checkoutLink,
    checkoutFlowId: row.checkoutFlowId,
    minimumOrderValue: row.minimumOrderValue,
    orderConfirmationMode: row.orderConfirmationMode,
    orderConfirmationFlowId: row.orderConfirmationFlowId,
    requireName: row.requireName,
    requireEmail: row.requireEmail,
    requirePhone: row.requirePhone,
    requireState: row.requireState,
    requireZip: row.requireZip,
    externalCheckoutMethod: row.externalCheckoutMethod,
    externalAutoApplyDiscounts: row.externalAutoApplyDiscounts,
  },
})

/** Every column, so an insert never leans on a default the table lacks. */
/** The keys of a partial update that were actually sent. */
const definedOnly = <Group extends object>(group: Group | undefined) =>
  Object.fromEntries(
    Object.entries(group ?? {}).filter(([, value]) => value !== undefined),
  ) as Partial<Group>

const toValues = (settings: EcommerceSettings): EcommerceSettingsValues => ({
  ...settings.general,
  ...settings.payments,
  ...settings.shipping,
  ...settings.checkout,
})

/** Whether a patch turns a Pro feature on (turning one off is always allowed). */
const enabledProFeatures = (
  patch: EcommerceSettingsPatch,
): EcommerceProFeature[] => {
  const general = patch.general ?? {}
  const enabled: EcommerceProFeature[] = []
  if (general.openHoursId) {
    enabled.push("openHours")
  }
  if (general.searchProducts) {
    enabled.push("searchProducts")
  }
  if (general.facebookPixelId) {
    enabled.push("facebookPixel")
  }
  if (general.abandonedCartDelayMinutes) {
    enabled.push("abandonedCart")
  }
  return enabled
}

class EcommerceSettingsService extends BaseService {
  /** The workspace's settings, or the defaults when it never saved any. */
  async get(workspaceId: string): Promise<EcommerceSettings> {
    return await withCache(
      this.cacheTag(workspaceId),
      async () => {
        const row = await ecommerceSettingsRepository.find(workspaceId)
        return row ? toSettings(row) : ECOMMERCE_SETTINGS_DEFAULTS
      },
      { tags: [this.cacheTag(workspaceId)] },
    )
  }

  /**
   * Where the store's catalog and orders come from. Every list of products,
   * categories, vendors, discount codes and orders shows only this source.
   */
  storeSource(workspaceId: string): Promise<StoreSource> {
    return resolveStoreSource(workspaceId)
  }

  /** Read inside a transaction, past the cache. */
  async getFresh(
    workspaceId: string,
    tx?: DatabaseClient,
  ): Promise<EcommerceSettings> {
    const row = await ecommerceSettingsRepository.find(workspaceId, tx)
    return row ? toSettings(row) : ECOMMERCE_SETTINGS_DEFAULTS
  }

  /**
   * Which "Pro" settings the workspace may turn on. Every plan may for now;
   * this is the one place a plan check goes once Pro is defined.
   */
  resolveProFeatures(_workspaceId: string): Promise<EcommerceProFeatureAccess> {
    return Promise.resolve(
      Object.fromEntries(
        ecommerceProFeatures.options.map((feature) => [feature, true]),
      ) as EcommerceProFeatureAccess,
    )
  }

  /** Products priced in a currency other than the store's. */
  async countProductsInOtherCurrency(input: {
    workspaceId: string
    currency: string
  }): Promise<number> {
    return await ecommerceSettingsRepository.countProductsInOtherCurrency(input)
  }

  /** The cache drop an install leaves for after its commit (the settings and the store source). */
  async invalidateWorkspaceCache(workspaceId: string): Promise<void> {
    await this.invalidateCacheTags(this.cacheTag(workspaceId))
  }

  /**
   * The row values a template install writes: the defaults with the shipped
   * groups on top, parsed by the settings schema and checked for the Pro
   * features. The existence of a flow or schedule is not re-read here: the
   * install resolved them to copies it has just created in its own transaction,
   * which a read on another connection could not see.
   */
  async prepareTemplateValues(
    workspaceId: string,
    shipped: EcommerceSettingsPatch,
  ): Promise<EcommerceSettingsValues> {
    await this.assertProFeaturesAllowed(workspaceId, shipped)
    return toValues(
      ecommerceSettingsSchema.parse({
        general: {
          ...ECOMMERCE_SETTINGS_DEFAULTS.general,
          ...definedOnly(shipped.general),
        },
        payments: {
          ...ECOMMERCE_SETTINGS_DEFAULTS.payments,
          ...definedOnly(shipped.payments),
        },
        shipping: {
          ...ECOMMERCE_SETTINGS_DEFAULTS.shipping,
          ...definedOnly(shipped.shipping),
        },
        checkout: {
          ...ECOMMERCE_SETTINGS_DEFAULTS.checkout,
          ...definedOnly(shipped.checkout),
        },
      }),
    )
  }

  /**
   * Merges a partial update into the saved settings (or the defaults) and
   * saves the whole row. Each group may be sent alone.
   */
  async update(input: {
    workspaceId: string
    patch: EcommerceSettingsPatch
  }): Promise<EcommerceSettings> {
    const { workspaceId, patch } = input
    await this.assertProFeaturesAllowed(workspaceId, patch)

    // The row's id, to hold its template lock before the row itself is locked.
    const existing = await ecommerceSettingsRepository.find(workspaceId)
    const { merged, previousSource } = await withTemplateLockedTransaction(
      async (tx) => {
        // The flows being written: their tpl-res locks are held until the
        // reference commits, so an uninstall that tombstoned one is seen (the
        // save is refused) or sees this reference. First step of the transaction.
        const flowIds = [
          patch.general?.abandonedCartFlowId,
          patch.checkout?.checkoutFlowId,
          patch.checkout?.orderConfirmationFlowId,
        ].filter((id): id is string => typeof id === "string")
        await assertReferencable({
          workspaceId,
          parents: [...new Set(flowIds)].map((resourceId) => ({
            kind: "flow" as const,
            resourceId,
          })),
          tx,
        })
        // Create the row if missing, then lock it so two saves of different
        // groups queue up instead of overwriting each other's merge.
        await ecommerceSettingsRepository.insertOrFind(
          { workspaceId, values: toValues(ECOMMERCE_SETTINGS_DEFAULTS) },
          tx,
        )
        const row = await ecommerceSettingsRepository.findForUpdate(
          workspaceId,
          tx,
        )
        const current = row ? toSettings(row) : ECOMMERCE_SETTINGS_DEFAULTS
        // A key sent as `undefined` keeps the saved value rather than erasing it.
        const parsed = ecommerceSettingsSchema.parse({
          general: { ...current.general, ...definedOnly(patch.general) },
          payments: { ...current.payments, ...definedOnly(patch.payments) },
          shipping: { ...current.shipping, ...definedOnly(patch.shipping) },
          checkout: { ...current.checkout, ...definedOnly(patch.checkout) },
        })
        const next = await this.withExternalStoreCurrency(
          workspaceId,
          current,
          parsed,
          patch,
        )
        await this.assertCoherent(workspaceId, next, patch)
        if (Object.keys(definedOnly(patch.payments)).length > 0) {
          await this.assertPaymentMethodsUsable(workspaceId, next, tx)
        }
        if (row) {
          await assertResourceEditable({
            workspaceId,
            resourceKind: "storeSettings",
            resourceIds: [row.id],
            changedKeys: changedKeysOf(toValues(current), toValues(next)),
            tx,
          })
        }
        await ecommerceSettingsRepository.upsert(
          { workspaceId, values: toValues(next) },
          tx,
        )
        return { merged: next, previousSource: current.general.storeSource }
      },
      {
        workspaceId,
        initialKeys: existing
          ? [{ kind: "storeSettings", resourceId: existing.id }]
          : [],
      },
    )

    await this.invalidateCacheTags(this.cacheTag(workspaceId))
    await this.audit("update", "updated ecommerce settings")
    const source = merged.general.storeSource
    if (isExternalStoreSource(source) && source !== previousSource) {
      await this.syncSwitchedStore(workspaceId, source)
    }
    if (
      "storeSource" in definedOnly(patch.general) &&
      merged.general.storeSource === "woocommerce"
    ) {
      // The store's own symbol and its position, read from WooCommerce.
      try {
        await wooCommerceIntegrationService.refreshStoreCurrency(workspaceId)
        return await this.getFresh(workspaceId)
      } catch (err) {
        logger.warn(
          { err, workspaceId },
          "[ecommerce-settings] could not read the WooCommerce store's currency",
        )
      }
    }
    return merged
  }

  /**
   * The store now sells from an external store: a full sync is queued, so
   * its catalog, codes and recent orders are current from the start (they
   * may have changed while the store sold from elsewhere). A sync already
   * running covers it; failing to queue one does not undo the switch — the
   * merchant can still press Sync Now.
   */
  private async syncSwitchedStore(
    workspaceId: string,
    source: ExternalStoreSource,
  ): Promise<void> {
    try {
      if (source === "shopify") {
        await shopifyIntegrationService.requestSync({
          workspaceId,
          scope: "all",
        })
      } else {
        await wooCommerceIntegrationService.requestSync({
          workspaceId,
          scope: "all",
        })
      }
    } catch (err) {
      if (
        err instanceof ChatbotXException &&
        (err.code === "shopifySyncInProgress" ||
          err.code === "woocommerceSyncInProgress")
      ) {
        return
      }
      logger.warn(
        { err, workspaceId, source },
        "[ecommerce-settings] could not queue the store's sync after switching to it",
      )
    }
  }

  /**
   * Switching to an external store (Shopify, WooCommerce) needs it connected,
   * and takes its currency: its products are priced in it, and every price
   * shown and order charged reads `payments.currency`. A WooCommerce sync
   * then brings the store's own symbol and its position.
   */
  private async withExternalStoreCurrency(
    workspaceId: string,
    current: EcommerceSettings,
    next: EcommerceSettings,
    patch: EcommerceSettingsPatch,
  ): Promise<EcommerceSettings> {
    const source = next.general.storeSource
    if (
      !(
        "storeSource" in definedOnly(patch.general) &&
        isExternalStoreSource(source)
      )
    ) {
      return next
    }
    const store = await assertExternalStoreConnected(workspaceId, source)
    if (
      current.general.storeSource === source &&
      current.payments.currency === store.currency
    ) {
      return next
    }
    return {
      ...next,
      payments: {
        ...next.payments,
        currency: store.currency,
        currencySymbol: currencySymbolFor(store.currency),
      },
    }
  }

  /**
   * Stops offering a payment method — its provider was disconnected. Cash on
   * delivery comes back when nothing else is left, since a store always takes
   * some payment. Inside the caller's transaction.
   */
  async dropPaymentMethod(
    input: { workspaceId: string; method: CheckoutPaymentMethod },
    tx: DatabaseClient,
  ): Promise<void> {
    const row = await ecommerceSettingsRepository.findForUpdate(
      input.workspaceId,
      tx,
    )
    if (!row?.paymentMethods.includes(input.method)) {
      return
    }
    const current = toSettings(row)
    const remaining = current.payments.paymentMethods.filter(
      (method) => method !== input.method,
    )
    await ecommerceSettingsRepository.upsert(
      {
        workspaceId: input.workspaceId,
        values: toValues({
          ...current,
          payments: {
            ...current.payments,
            paymentMethods: remaining.length > 0 ? remaining : ["cod"],
          },
        }),
      },
      tx,
    )
  }

  /** The templates a member's order is confirmed with (`{}` = the confirmation text). */
  async getOrderMessageTemplates(workspaceId: string) {
    return await ecommerceSettingsRepository.findOrderMessageTemplates(
      workspaceId,
    )
  }

  /** Saves the order confirmation templates; the caller validated them. */
  async setOrderMessageTemplates(
    workspaceId: string,
    templates: OrderMessageTemplates,
  ): Promise<void> {
    await ecommerceSettingsRepository.setOrderMessageTemplates({
      workspaceId,
      templates,
      defaults: toValues(ECOMMERCE_SETTINGS_DEFAULTS),
    })
    await this.invalidate(workspaceId)
  }

  /** Which ad platforms whose switch is the store's hear of a paid order. */
  async getAdSignals(workspaceId: string): Promise<OrderAdSignals> {
    return await ecommerceSettingsRepository.findAdSignals(workspaceId)
  }

  /** Saves the store's ad-signal switches. */
  async setAdSignals(
    workspaceId: string,
    adSignals: OrderAdSignals,
  ): Promise<void> {
    await ecommerceSettingsRepository.setAdSignals({
      workspaceId,
      adSignals,
      defaults: toValues(ECOMMERCE_SETTINGS_DEFAULTS),
    })
    await this.invalidate(workspaceId)
  }

  /** Drops the cached settings after a write made outside `update`. */
  async invalidate(workspaceId: string): Promise<void> {
    await this.invalidateCacheTags(this.cacheTag(workspaceId))
  }

  /**
   * Stripe and PayPal can only be offered once connected, and PayPal only in
   * a currency it takes — checked whenever the payments group is saved, so a
   * currency change cannot slip past an enabled PayPal either.
   */
  private async assertPaymentMethodsUsable(
    workspaceId: string,
    settings: EcommerceSettings,
    tx: DatabaseClient,
  ) {
    const online = settings.payments.paymentMethods.filter(
      isOnlinePaymentMethod,
    )
    if (online.length === 0) {
      return
    }
    const connected = new Set(
      (await paymentProviderRepository.listByWorkspace(workspaceId, tx)).map(
        (row) => row.provider,
      ),
    )
    const missing = online.find((provider) => !connected.has(provider))
    if (missing) {
      throw paymentProviderNotConnectedException(missing)
    }
    if (
      online.includes("paypal") &&
      !isPaypalCurrency(settings.payments.currency)
    ) {
      throw paymentCurrencyUnsupportedException(
        "paypal",
        settings.payments.currency,
      )
    }
  }

  private async assertProFeaturesAllowed(
    workspaceId: string,
    patch: EcommerceSettingsPatch,
  ) {
    const requested = enabledProFeatures(patch)
    if (requested.length === 0) {
      return
    }
    const access = await this.resolveProFeatures(workspaceId)
    const denied = requested.find((feature) => !access[feature])
    if (denied) {
      throw new ChatbotXException(
        `The ${denied} setting needs a Pro plan.`,
        "ecommerceProFeatureRequired",
        403,
      )
    }
  }

  private async assertCoherent(
    workspaceId: string,
    settings: EcommerceSettings,
    patch: EcommerceSettingsPatch,
  ) {
    const { checkout, shipping, general } = settings
    // A field the caller did not send stays as stored, so a flow deleted since
    // the last save must not block saving an unrelated group.
    const sent = {
      general: definedOnly(patch.general),
      shipping: definedOnly(patch.shipping),
      checkout: definedOnly(patch.checkout),
    }
    const touchesCheckoutTarget =
      "checkoutMode" in sent.checkout ||
      "checkoutLink" in sent.checkout ||
      "checkoutFlowId" in sent.checkout
    const touchesConfirmation =
      "orderConfirmationMode" in sent.checkout ||
      "orderConfirmationFlowId" in sent.checkout
    const touchesShipping = Object.keys(sent.shipping).length > 0
    if ("openHoursId" in sent.general && general.openHoursId) {
      await ecommerceOpenHoursService.assertBelongsToWorkspace({
        workspaceId,
        openHoursId: general.openHoursId,
      })
    }
    if (
      touchesCheckoutTarget &&
      checkout.checkoutMode === "externalLink" &&
      !checkout.checkoutLink
    ) {
      throw validationException(
        "checkoutLink",
        "A checkout link is required for the external link mode.",
      )
    }
    if (touchesCheckoutTarget && checkout.checkoutMode === "flow") {
      if (!checkout.checkoutFlowId) {
        throw validationException(
          "checkoutFlowId",
          "A checkout flow is required for the flow mode.",
        )
      }
      const exists = await flowService.exists(
        workspaceId,
        checkout.checkoutFlowId,
      )
      if (!exists) {
        throw validationException(
          "checkoutFlowId",
          "The checkout flow does not exist.",
        )
      }
    }
    if (touchesConfirmation && checkout.orderConfirmationMode === "flow") {
      if (!checkout.orderConfirmationFlowId) {
        throw validationException(
          "orderConfirmationFlowId",
          "An order confirmation flow is required for the flow mode.",
        )
      }
      if (
        !(await flowService.exists(
          workspaceId,
          checkout.orderConfirmationFlowId,
        ))
      ) {
        throw validationException(
          "orderConfirmationFlowId",
          "The order confirmation flow does not exist.",
        )
      }
    }
    if (
      "abandonedCartFlowId" in sent.general &&
      general.abandonedCartFlowId &&
      !(await flowService.exists(workspaceId, general.abandonedCartFlowId))
    ) {
      throw validationException(
        "abandonedCartFlowId",
        "The abandoned cart flow does not exist.",
      )
    }
    if (
      touchesShipping &&
      shipping.defaultShippingCountry &&
      shipping.shippingCountries.length > 0 &&
      !shipping.shippingCountries.includes(shipping.defaultShippingCountry)
    ) {
      throw validationException(
        "defaultShippingCountry",
        "The default shipping country must be one of the shipping countries.",
      )
    }
    const offersPickup =
      shipping.shippingType === "pickup" ||
      shipping.shippingType === "deliveryAndPickup"
    if (touchesShipping && offersPickup && !shipping.storeAddress) {
      throw validationException(
        "storeAddress",
        "A store address is required for pickup.",
      )
    }
  }

  private cacheTag(workspaceId: string) {
    return ecommerceSettingsCacheTag(workspaceId)
  }
}

export const ecommerceSettingsService = new EcommerceSettingsService()
