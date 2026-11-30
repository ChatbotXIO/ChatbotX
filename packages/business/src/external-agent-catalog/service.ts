import type {
  ExternalAgentDataScope,
  OpenHoursRange,
  PaymentMethod,
  ShippingMode,
} from "@chatbotx.io/database/partials"
import { ecommerceOpenHoursRepository } from "@chatbotx.io/database/repositories"
import type { ExternalAgentConnectorModel } from "@chatbotx.io/database/types"
import { roundMoney } from "@chatbotx.io/utils/money"
import { isWithinOpenHours } from "../ecommerce-open-hours/is-open"
import { ecommerceSettingsService } from "../ecommerce-settings/service"
import {
  discountedPrice,
  isVariantInStock,
  resolveShopPaymentMethods,
  type ShopProduct,
  toShopProduct,
  toShopProductDetail,
} from "../webshop/product-view"
import { webshopService } from "../webshop/service"
import { workspaceService } from "../workspace/service"
import { resolveWorkspaceFreezeReasonById } from "../workspace-lifecycle/with-blocked-owner-guard"
import {
  externalAgentScopeMissingException,
  externalAgentWorkspaceFrozenException,
} from "./errors"

/** Products a search returns at most; the agent reads them in one prompt. */
export const EXTERNAL_AGENT_PRODUCT_LIMIT = 10
const DEFAULT_PRODUCT_LIMIT = 5

const CATALOG_SCOPE: ExternalAgentDataScope = "catalog"

const WEEKDAY_NAMES = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
] as const
type WeekdayName = (typeof WEEKDAY_NAMES)[number]

/** The connector fields the catalog needs: whose data, and what it may read. */
export type ExternalAgentCatalogConnector = Pick<
  ExternalAgentConnectorModel,
  "workspaceId" | "dataScopes"
>

export type ExternalAgentProductSummary = {
  id: string
  name: string
  /** Final price after every discount, in `currency`. */
  price: number
  /** Price before discount. */
  originalPrice: number
  currency: string
  inStock: boolean
  imageUrl: string | null
  /** The merchant's own page for the product, `null` unless a safe http(s) link. */
  url: string | null
}

export type ExternalAgentProductVariant = {
  id: string
  combination: Record<string, string>
  price: number
  originalPrice: number
  inStock: boolean
  sku: string | null
}

export type ExternalAgentProductDetail = ExternalAgentProductSummary & {
  shortDescription: string | null
  description: string | null
  sku: string | null
  variantOptions: Array<{ name: string; values: string[] }>
  variants: ExternalAgentProductVariant[]
}

export type ExternalAgentOpeningHours = {
  day: WeekdayName
  from: string
  to: string
}

export type ExternalAgentStore = {
  name: string
  timezone: string
  /** Empty when the store has no schedule (always open). */
  openingHours: ExternalAgentOpeningHours[]
  isOpenNow: boolean
  address: string | null
  paymentMethods: PaymentMethod[]
  delivery: { mode: ShippingMode; cost: number; currency: string }
}

type ProductListInput = {
  connector: ExternalAgentCatalogConnector
  keyword?: string | null
  limit?: number
}

type ProductInput = {
  connector: ExternalAgentCatalogConnector
  productId: string
}

type StoreInput = { connector: ExternalAgentCatalogConnector }

const toSummary = (
  product: ShopProduct,
  currency: string,
): ExternalAgentProductSummary => ({
  id: product.id,
  name: product.name,
  price: roundMoney(discountedPrice(product, product.price), currency),
  originalPrice: product.price,
  currency,
  inStock: product.inStock,
  imageUrl: product.imageUrl,
  url: product.productUrl,
})

const toOpeningHours = (
  ranges: OpenHoursRange[],
): ExternalAgentOpeningHours[] =>
  ranges.map(({ day, from, to }) => ({ day: WEEKDAY_NAMES[day], from, to }))

const clampLimit = (limit: number | undefined) =>
  Math.min(
    Math.max(Math.trunc(limit ?? DEFAULT_PRODUCT_LIMIT), 1),
    EXTERNAL_AGENT_PRODUCT_LIMIT,
  )

/**
 * What an outside AI may read of a workspace's store, behind the token of an
 * `ExternalAgentConnector`. A deliberately narrow projection of the web shop's
 * own data: products, their variants and the opening hours — never orders,
 * contacts or the ids of any other resource.
 */
class ExternalAgentCatalogService {
  async listProducts(
    input: ProductListInput,
  ): Promise<{ products: ExternalAgentProductSummary[] }> {
    const { workspaceId } = await this.authorize(input.connector)
    const [{ data }, settings] = await Promise.all([
      webshopService.listProducts({
        workspaceId,
        keyword: input.keyword,
        page: 1,
        perPage: clampLimit(input.limit),
      }),
      ecommerceSettingsService.get(workspaceId),
    ])
    const { currency } = settings.payments
    return {
      products: data.map((row) => toSummary(toShopProduct(row), currency)),
    }
  }

  /** One product the shop shows with its enabled variants; another workspace's id is "not found". */
  async getProduct(input: ProductInput): Promise<ExternalAgentProductDetail> {
    const { workspaceId } = await this.authorize(input.connector)
    const [product, settings] = await Promise.all([
      webshopService.getProduct({ workspaceId, productId: input.productId }),
      ecommerceSettingsService.get(workspaceId),
    ])
    const { currency } = settings.payments
    const view = toShopProductDetail(product)
    return {
      ...toSummary(view, currency),
      shortDescription: view.shortDescription,
      description: view.longDescription,
      sku: view.sku,
      variantOptions: view.variantOptions,
      variants: view.variants.map((variant) => ({
        id: variant.id,
        combination: variant.combination,
        price: roundMoney(discountedPrice(view, variant.price), currency),
        originalPrice: variant.price,
        inStock: isVariantInStock(product, variant.inventoryQuantity),
        sku: variant.sku ?? view.sku,
      })),
    }
  }

  async getStore(input: StoreInput): Promise<ExternalAgentStore> {
    const { workspaceId } = await this.authorize(input.connector)
    const [storefront, workspace] = await Promise.all([
      webshopService.getStorefront(workspaceId),
      workspaceService.findById({ id: workspaceId }),
    ])
    const { settings } = storefront
    const schedule = await this.findSchedule(
      workspaceId,
      settings.general.openHoursId,
    )
    const ranges = schedule?.ranges ?? []
    return {
      name: storefront.storeName,
      timezone: workspace.timezone,
      openingHours: toOpeningHours(ranges),
      // A deleted or unset schedule leaves the store always open.
      isOpenNow: schedule
        ? isWithinOpenHours(ranges, workspace.timezone)
        : true,
      address: settings.shipping.storeAddress,
      paymentMethods: resolveShopPaymentMethods(settings),
      delivery: {
        mode: settings.shipping.shippingType,
        cost: settings.shipping.deliveryCost,
        currency: settings.payments.currency,
      },
    }
  }

  private async findSchedule(workspaceId: string, openHoursId: string | null) {
    if (!openHoursId) {
      return
    }
    const [schedule] = await ecommerceOpenHoursRepository.findByIds({
      workspaceId,
      ids: [openHoursId],
    })
    return schedule
  }

  /** The `catalog` scope is held and the workspace is live; returns whose data this is. */
  private async authorize(
    connector: ExternalAgentCatalogConnector,
  ): Promise<{ workspaceId: string }> {
    if (!connector.dataScopes.includes(CATALOG_SCOPE)) {
      throw externalAgentScopeMissingException()
    }
    const { freezeReason } = await resolveWorkspaceFreezeReasonById(
      connector.workspaceId,
    )
    if (freezeReason) {
      throw externalAgentWorkspaceFrozenException()
    }
    return { workspaceId: connector.workspaceId }
  }
}

export const externalAgentCatalogService = new ExternalAgentCatalogService()
