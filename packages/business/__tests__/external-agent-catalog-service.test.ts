import { ECOMMERCE_SETTINGS_DEFAULTS } from "@chatbotx.io/database/partials"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  listProducts: vi.fn(),
  getProduct: vi.fn(),
  getStorefront: vi.fn(),
  getSettings: vi.fn(),
  findSchedules: vi.fn(),
  findWorkspace: vi.fn(),
  freezeReason: vi.fn(),
}))

vi.mock("../src/webshop/service", () => ({
  webshopService: {
    listProducts: mocks.listProducts,
    getProduct: mocks.getProduct,
    getStorefront: mocks.getStorefront,
  },
}))
vi.mock("../src/ecommerce-settings/service", () => ({
  ecommerceSettingsService: { get: mocks.getSettings },
}))
vi.mock("../src/workspace/service", () => ({
  workspaceService: { findById: mocks.findWorkspace },
}))
vi.mock("../src/workspace-lifecycle/with-blocked-owner-guard", () => ({
  resolveWorkspaceFreezeReasonById: mocks.freezeReason,
}))
vi.mock("@chatbotx.io/database/repositories", () => ({
  ecommerceOpenHoursRepository: { findByIds: mocks.findSchedules },
}))

const { externalAgentCatalogService } = await import(
  "../src/external-agent-catalog/service"
)

const WORKSPACE_ID = "ws-1"
const connector = (dataScopes: "catalog"[] = ["catalog"]) => ({
  workspaceId: WORKSPACE_ID,
  dataScopes,
})

const settings = (
  overrides: {
    openHoursId?: string | null
    storeSource?: "platform" | "shopify"
    storeAddress?: string | null
  } = {},
) => ({
  ...ECOMMERCE_SETTINGS_DEFAULTS,
  general: {
    ...ECOMMERCE_SETTINGS_DEFAULTS.general,
    openHoursId: overrides.openHoursId ?? null,
    storeSource: overrides.storeSource ?? "platform",
  },
  payments: {
    ...ECOMMERCE_SETTINGS_DEFAULTS.payments,
    currency: "USD",
    paymentMethods: ["cod", "stripe"],
  },
  shipping: {
    ...ECOMMERCE_SETTINGS_DEFAULTS.shipping,
    shippingType: "delivery",
    deliveryCost: 3,
    storeAddress: overrides.storeAddress ?? "1 Main St",
  },
})

const productRow = (overrides: Record<string, unknown> = {}) => ({
  id: "p1",
  name: "Shirt",
  shortDescription: "Cotton",
  price: 100,
  discount: 20,
  images: [{ url: "https://cdn.example/shirt.png" }],
  categoryId: "cat-secret",
  productUrl: "https://shop.example/shirt",
  inventoryPolicy: "dont_track",
  inventoryQuantity: 0,
  allowOutOfStockPurchase: false,
  vendor: "Acme",
  vendorDiscountPercent: 0,
  hasVariants: false,
  variantInventoryQuantities: [],
  ...overrides,
})

beforeEach(() => {
  vi.resetAllMocks()
  mocks.freezeReason.mockResolvedValue({ freezeReason: null })
  mocks.getSettings.mockResolvedValue(settings())
})

afterEach(() => {
  vi.useRealTimers()
})

describe("access checks", () => {
  test.each([
    [
      "listProducts",
      () =>
        externalAgentCatalogService.listProducts({ connector: connector([]) }),
    ],
    [
      "getProduct",
      () =>
        externalAgentCatalogService.getProduct({
          connector: connector([]),
          productId: "p1",
        }),
    ],
    [
      "getStore",
      () => externalAgentCatalogService.getStore({ connector: connector([]) }),
    ],
  ])("%s refuses a connector without the catalog scope and reads nothing", async (_name, run) => {
    await expect(run()).rejects.toMatchObject({
      code: "externalAgentScopeMissing",
      httpStatusCode: 403,
    })
    expect(mocks.freezeReason).not.toHaveBeenCalled()
    expect(mocks.listProducts).not.toHaveBeenCalled()
    expect(mocks.getProduct).not.toHaveBeenCalled()
    expect(mocks.getStorefront).not.toHaveBeenCalled()
  })

  test.each([
    [
      "listProducts",
      () =>
        externalAgentCatalogService.listProducts({ connector: connector() }),
    ],
    [
      "getProduct",
      () =>
        externalAgentCatalogService.getProduct({
          connector: connector(),
          productId: "p1",
        }),
    ],
    [
      "getStore",
      () => externalAgentCatalogService.getStore({ connector: connector() }),
    ],
  ])("%s serves nothing for a frozen workspace", async (_name, run) => {
    mocks.freezeReason.mockResolvedValue({ freezeReason: "ownerBlocked" })

    await expect(run()).rejects.toMatchObject({
      code: "externalAgentWorkspaceFrozen",
      httpStatusCode: 403,
    })
    expect(mocks.freezeReason).toHaveBeenCalledWith(WORKSPACE_ID)
    expect(mocks.listProducts).not.toHaveBeenCalled()
    expect(mocks.getProduct).not.toHaveBeenCalled()
    expect(mocks.getStorefront).not.toHaveBeenCalled()
  })
})

describe("listProducts", () => {
  test("projects exactly the agent-facing fields, with the discounted price final", async () => {
    mocks.listProducts.mockResolvedValue({ data: [productRow()] })

    const result = await externalAgentCatalogService.listProducts({
      connector: connector(),
      keyword: "shirt",
    })

    expect(result).toEqual({
      products: [
        {
          id: "p1",
          name: "Shirt",
          price: 80,
          originalPrice: 100,
          currency: "USD",
          inStock: true,
          imageUrl: "https://cdn.example/shirt.png",
          url: "https://shop.example/shirt",
        },
      ],
    })
    expect(mocks.listProducts).toHaveBeenCalledWith({
      workspaceId: WORKSPACE_ID,
      keyword: "shirt",
      page: 1,
      perPage: 5,
    })
  })

  test("stacks the vendor's discount on the product's, as the cart charges it", async () => {
    mocks.listProducts.mockResolvedValue({
      data: [productRow({ discount: 10, vendorDiscountPercent: 10 })],
    })

    const [product] = (
      await externalAgentCatalogService.listProducts({ connector: connector() })
    ).products

    expect(product?.price).toBe(81)
    expect(product?.originalPrice).toBe(100)
  })

  test("price equals originalPrice without a discount", async () => {
    mocks.listProducts.mockResolvedValue({
      data: [productRow({ discount: 0 })],
    })

    const [product] = (
      await externalAgentCatalogService.listProducts({ connector: connector() })
    ).products

    expect(product?.price).toBe(100)
  })

  test("rounds the final price to the currency's smallest unit", async () => {
    mocks.listProducts.mockResolvedValue({
      data: [productRow({ price: 9.99, discount: 33 })],
    })

    const [product] = (
      await externalAgentCatalogService.listProducts({ connector: connector() })
    ).products

    expect(product?.price).toBe(6.69)
  })

  test("reports a tracked product with no stock as out of stock", async () => {
    mocks.listProducts.mockResolvedValue({
      data: [productRow({ inventoryPolicy: "track", inventoryQuantity: 0 })],
    })

    const [product] = (
      await externalAgentCatalogService.listProducts({ connector: connector() })
    ).products

    expect(product?.inStock).toBe(false)
  })

  test("drops an unsafe product link and keeps no image when there is none", async () => {
    mocks.listProducts.mockResolvedValue({
      data: [productRow({ productUrl: "javascript:alert(1)", images: [] })],
    })

    const [product] = (
      await externalAgentCatalogService.listProducts({ connector: connector() })
    ).products

    expect(product?.url).toBeNull()
    expect(product?.imageUrl).toBeNull()
  })

  test("never exposes the category, vendor or any other id", async () => {
    mocks.listProducts.mockResolvedValue({ data: [productRow()] })

    const [product] = (
      await externalAgentCatalogService.listProducts({ connector: connector() })
    ).products

    expect(Object.keys(product ?? {}).sort()).toEqual([
      "currency",
      "id",
      "imageUrl",
      "inStock",
      "name",
      "originalPrice",
      "price",
      "url",
    ])
  })

  test("a product the shop hides never reaches the result (the shop query is the only source)", async () => {
    mocks.listProducts.mockResolvedValue({ data: [] })

    const result = await externalAgentCatalogService.listProducts({
      connector: connector(),
      keyword: "hidden",
    })

    expect(result.products).toEqual([])
  })

  test.each([
    [undefined, 5],
    [0, 1],
    [-3, 1],
    [3.9, 3],
    [10, 10],
    [500, 10],
  ])("limit %s is sent as perPage %s", async (limit, perPage) => {
    mocks.listProducts.mockResolvedValue({ data: [] })

    await externalAgentCatalogService.listProducts({
      connector: connector(),
      limit,
    })

    expect(mocks.listProducts.mock.calls[0]?.[0].perPage).toBe(perPage)
  })

  test("reads the catalog once, with no per-product lookups", async () => {
    mocks.listProducts.mockResolvedValue({
      data: [productRow({ id: "a" }), productRow({ id: "b" })],
    })

    await externalAgentCatalogService.listProducts({ connector: connector() })

    expect(mocks.listProducts).toHaveBeenCalledTimes(1)
    expect(mocks.getProduct).not.toHaveBeenCalled()
  })
})

describe("getProduct", () => {
  const detail = (overrides: Record<string, unknown> = {}) => ({
    ...productRow(),
    longDescription: "A long text",
    sku: "SKU-1",
    variantOptions: [{ name: "Size", values: ["S", "M"], position: 0 }],
    variants: [
      {
        id: "v1",
        combination: { Size: "S" },
        price: 50,
        sku: null,
        inventoryQuantity: 2,
      },
      {
        id: "v2",
        combination: { Size: "M" },
        price: 60,
        sku: "SKU-M",
        inventoryQuantity: 0,
      },
    ],
    ...overrides,
  })

  test("returns the product with each variant's final price and own stock", async () => {
    mocks.getProduct.mockResolvedValue(detail())

    const result = await externalAgentCatalogService.getProduct({
      connector: connector(),
      productId: "p1",
    })

    expect(result).toMatchObject({
      id: "p1",
      price: 80,
      originalPrice: 100,
      description: "A long text",
      sku: "SKU-1",
      variantOptions: [{ name: "Size", values: ["S", "M"] }],
    })
    expect(result.variants).toEqual([
      {
        id: "v1",
        combination: { Size: "S" },
        price: 40,
        originalPrice: 50,
        inStock: true,
        sku: "SKU-1",
      },
      {
        id: "v2",
        combination: { Size: "M" },
        price: 48,
        originalPrice: 60,
        inStock: false,
        sku: "SKU-M",
      },
    ])
    expect(result.inStock).toBe(true)
  })

  test("a variant without stock of its own follows the product's stock", async () => {
    mocks.getProduct.mockResolvedValue(
      detail({
        inventoryPolicy: "track",
        inventoryQuantity: 0,
        variants: [
          {
            id: "v1",
            combination: {},
            price: 50,
            sku: null,
            inventoryQuantity: null,
          },
        ],
      }),
    )

    const result = await externalAgentCatalogService.getProduct({
      connector: connector(),
      productId: "p1",
    })

    expect(result.variants[0]?.inStock).toBe(false)
  })

  test("asks the shop for the connector's own workspace; a foreign id is not found", async () => {
    mocks.getProduct.mockRejectedValue(
      Object.assign(new Error("Product not found"), { code: "notFound" }),
    )

    await expect(
      externalAgentCatalogService.getProduct({
        connector: connector(),
        productId: "other-workspace-product",
      }),
    ).rejects.toMatchObject({ code: "notFound" })
    expect(mocks.getProduct).toHaveBeenCalledWith({
      workspaceId: WORKSPACE_ID,
      productId: "other-workspace-product",
    })
  })
})

describe("getStore", () => {
  // Tue 2026-12-01 23:00 in Asia/Ho_Chi_Minh (UTC+7).
  const TUESDAY_23_HCM = new Date("2026-12-01T16:00:00Z")

  const storefront = (storeSettings = settings()) => ({
    storeName: "Banana Shop",
    brandColor: "#fff",
    language: "en",
    settings: storeSettings,
    ordering: { open: true },
    categories: [{ id: "cat-secret" }],
    vendors: [{ id: "vendor-secret" }],
  })

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(TUESDAY_23_HCM)
    mocks.findWorkspace.mockResolvedValue({ timezone: "Asia/Ho_Chi_Minh" })
  })

  test("a store without a schedule is always open and lists no hours", async () => {
    mocks.getStorefront.mockResolvedValue(storefront())

    const result = await externalAgentCatalogService.getStore({
      connector: connector(),
    })

    expect(result).toEqual({
      name: "Banana Shop",
      timezone: "Asia/Ho_Chi_Minh",
      openingHours: [],
      isOpenNow: true,
      address: "1 Main St",
      paymentMethods: ["cod", "stripe"],
      delivery: { mode: "delivery", cost: 3, currency: "USD" },
    })
    expect(mocks.findSchedules).not.toHaveBeenCalled()
  })

  test("reads the schedule once, scoped to the workspace, and names the weekdays", async () => {
    mocks.getStorefront.mockResolvedValue(
      storefront(settings({ openHoursId: "oh-1" })),
    )
    mocks.findSchedules.mockResolvedValue([
      { id: "oh-1", ranges: [{ day: 2, from: "09:00", to: "17:00" }] },
    ])

    const result = await externalAgentCatalogService.getStore({
      connector: connector(),
    })

    expect(mocks.findSchedules).toHaveBeenCalledTimes(1)
    expect(mocks.findSchedules).toHaveBeenCalledWith({
      workspaceId: WORKSPACE_ID,
      ids: ["oh-1"],
    })
    expect(result.openingHours).toEqual([
      { day: "Tuesday", from: "09:00", to: "17:00" },
    ])
  })

  test("judges open now in the workspace timezone, not the server's", async () => {
    mocks.getStorefront.mockResolvedValue(
      storefront(settings({ openHoursId: "oh-1" })),
    )
    // Open Tuesday 20:00-23:30 local; the same instant is Tuesday 16:00 UTC.
    mocks.findSchedules.mockResolvedValue([
      { id: "oh-1", ranges: [{ day: 2, from: "20:00", to: "23:30" }] },
    ])
    expect(
      (await externalAgentCatalogService.getStore({ connector: connector() }))
        .isOpenNow,
    ).toBe(true)

    // Open Tuesday 09:00-17:00 UTC-ish wall clock: closed at 23:00 local.
    mocks.findSchedules.mockResolvedValue([
      { id: "oh-1", ranges: [{ day: 2, from: "09:00", to: "17:00" }] },
    ])
    expect(
      (await externalAgentCatalogService.getStore({ connector: connector() }))
        .isOpenNow,
    ).toBe(false)
  })

  test("an overnight range is open before midnight and after it", async () => {
    mocks.getStorefront.mockResolvedValue(
      storefront(settings({ openHoursId: "oh-1" })),
    )
    mocks.findSchedules.mockResolvedValue([
      { id: "oh-1", ranges: [{ day: 2, from: "22:00", to: "02:00" }] },
    ])

    // Tuesday 23:00 local.
    expect(
      (await externalAgentCatalogService.getStore({ connector: connector() }))
        .isOpenNow,
    ).toBe(true)

    // Wednesday 01:00 local: still inside Tuesday's overnight range.
    vi.setSystemTime(new Date("2026-12-01T18:00:00Z"))
    expect(
      (await externalAgentCatalogService.getStore({ connector: connector() }))
        .isOpenNow,
    ).toBe(true)

    // Wednesday 03:00 local: past it.
    vi.setSystemTime(new Date("2026-12-01T20:00:00Z"))
    expect(
      (await externalAgentCatalogService.getStore({ connector: connector() }))
        .isOpenNow,
    ).toBe(false)
  })

  test("a deleted schedule leaves the store always open", async () => {
    mocks.getStorefront.mockResolvedValue(
      storefront(settings({ openHoursId: "gone" })),
    )
    mocks.findSchedules.mockResolvedValue([])

    const result = await externalAgentCatalogService.getStore({
      connector: connector(),
    })

    expect(result.isOpenNow).toBe(true)
    expect(result.openingHours).toEqual([])
  })

  test("an external store takes cash on delivery only", async () => {
    mocks.getStorefront.mockResolvedValue(
      storefront(settings({ storeSource: "shopify" })),
    )

    const result = await externalAgentCatalogService.getStore({
      connector: connector(),
    })

    expect(result.paymentMethods).toEqual(["cod"])
  })

  test("exposes no category, vendor or other resource id", async () => {
    mocks.getStorefront.mockResolvedValue(storefront())

    const result = await externalAgentCatalogService.getStore({
      connector: connector(),
    })

    expect(Object.keys(result).sort()).toEqual([
      "address",
      "delivery",
      "isOpenNow",
      "name",
      "openingHours",
      "paymentMethods",
      "timezone",
    ])
    expect(JSON.stringify(result)).not.toContain("secret")
  })

  test("reads the settings through the storefront only, with no extra settings read", async () => {
    mocks.getStorefront.mockResolvedValue(storefront())

    await externalAgentCatalogService.getStore({ connector: connector() })

    expect(mocks.getSettings).not.toHaveBeenCalled()
    expect(mocks.getStorefront).toHaveBeenCalledTimes(1)
  })
})
