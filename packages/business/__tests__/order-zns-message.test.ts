import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  isEnabled: vi.fn(),
  findIntegration: vi.fn(),
  getZnsTemplate: vi.fn(),
  listZnsTemplates: vi.fn(),
}))

vi.mock("../src/enterprise/tenant/service", () => ({
  tenantService: { isPlatformFeatureEnabled: mocks.isEnabled },
}))
vi.mock("../src/integration-zalo/service", () => ({
  zaloIntegrationService: { findByInboxIdForWorkspace: mocks.findIntegration },
}))
vi.mock("@chatbotx.io/integration-zalo/zns", () => ({
  getZnsTemplate: mocks.getZnsTemplate,
  listZnsTemplates: mocks.listZnsTemplates,
}))

import type { OrderModel } from "@chatbotx.io/database/types"
import {
  assertZnsEntry,
  buildZnsOrderAttributes,
  toZnsPhone,
} from "../src/order/zns-order-message"

const template = {
  templateId: 12_345,
  templateName: "Order confirmed",
  status: "ENABLE",
  listParams: [
    { name: "customer_name", require: true, type: "STRING", maxLength: 5 },
    { name: "order_code", require: true, type: "STRING", maxLength: 30 },
    { name: "price", require: false, type: "CURRENCY", maxLength: 20 },
  ],
}

const order = {
  id: "order-1",
  workspaceId: "ws-1",
  inboxId: "inbox-1",
  number: 1042,
  total: 250_000.4,
  customerPhone: "0912 345 678",
} as unknown as OrderModel

const values = {
  orderNumber: "#1042",
  customerName: "Nguyen Van A",
  customerPhone: "0912 345 678",
  total: "250.000 ₫",
  itemCount: "2",
  itemsSummary: "Shirt x2",
  paymentMethod: "Bank transfer",
  paymentStatus: "Paid",
  shippingAddress: "Hanoi",
  orderDate: "11/12/2026",
}

const templates = {
  zaloZns: {
    "inbox-1": {
      templateId: "12345",
      params: {
        customer_name: { field: "customerName" as const },
        order_code: { field: "orderNumber" as const },
        price: { field: "total" as const },
      },
    },
  },
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.isEnabled.mockResolvedValue(true)
  mocks.findIntegration.mockResolvedValue({ auth: { accessToken: "t" } })
  mocks.getZnsTemplate.mockResolvedValue(template)
})

describe("toZnsPhone", () => {
  test("turns a local or international Vietnamese mobile into 84…", () => {
    expect(toZnsPhone("0912 345 678")).toBe("84912345678")
    expect(toZnsPhone("+84 912-345-678")).toBe("84912345678")
  })

  test("refuses a missing or non-Vietnamese number", () => {
    expect(toZnsPhone(null)).toBeNull()
    expect(toZnsPhone("+1 415 555 0100")).toBeNull()
    expect(toZnsPhone("0212345678")).toBeNull()
  })
})

describe("buildZnsOrderAttributes", () => {
  test("fills the template with numbers for number types and cut text", async () => {
    const result = await buildZnsOrderAttributes({ order, templates, values })
    expect(result).toEqual({
      znsTemplate: {
        phone: "84912345678",
        templateId: "12345",
        templateData: {
          customer_name: "Nguye",
          order_code: "#1042",
          price: "250000",
        },
        trackingId: "order-1",
      },
    })
  })

  test("is null when the platform switch is off", async () => {
    mocks.isEnabled.mockResolvedValue(false)
    expect(
      await buildZnsOrderAttributes({ order, templates, values }),
    ).toBeNull()
  })

  test("is null without a template for the inbox or a usable phone", async () => {
    expect(
      await buildZnsOrderAttributes({ order, templates: {}, values }),
    ).toBeNull()
    expect(
      await buildZnsOrderAttributes({
        order: { ...order, customerPhone: "+1 415 555 0100" },
        templates,
        values,
      }),
    ).toBeNull()
    expect(mocks.getZnsTemplate).not.toHaveBeenCalled()
  })

  test("is null when Zalo cannot return the template", async () => {
    mocks.getZnsTemplate.mockRejectedValue(new Error("boom"))
    expect(
      await buildZnsOrderAttributes({ order, templates, values }),
    ).toBeNull()
  })
})

describe("assertZnsEntry", () => {
  test("accepts an approved template with its required variables", async () => {
    await expect(
      assertZnsEntry("ws-1", "inbox-1", templates.zaloZns["inbox-1"]),
    ).resolves.toBeUndefined()
  })

  test("refuses when the platform switch is off", async () => {
    mocks.isEnabled.mockResolvedValue(false)
    await expect(
      assertZnsEntry("ws-1", "inbox-1", templates.zaloZns["inbox-1"]),
    ).rejects.toMatchObject({ code: "featureDisabled" })
  })

  test("refuses a template that is not approved", async () => {
    mocks.getZnsTemplate.mockResolvedValue({ ...template, status: "REJECT" })
    await expect(
      assertZnsEntry("ws-1", "inbox-1", templates.zaloZns["inbox-1"]),
    ).rejects.toThrow("not approved")
  })

  test("names unknown and missing variables", async () => {
    await expect(
      assertZnsEntry("ws-1", "inbox-1", {
        templateId: "12345",
        params: { other: { text: "x" }, order_code: { text: "y" } },
      }),
    ).rejects.toThrow("unknown: other; missing: customer_name")
  })
})
