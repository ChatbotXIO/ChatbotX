import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  resolveTemplateParams: vi.fn(),
  resolveContactInboxForSend: vi.fn(),
  queueAdd: vi.fn(),
  findInbox: vi.fn(),
  findTemplate: vi.fn(),
  setTemplates: vi.fn(),
}))

vi.mock("@chatbotx.io/worker-config", () => ({
  ChatJobAction: { sendWhatsappTemplateToConversation: "send-template" },
  chatQueue: { add: mocks.queueAdd },
}))
vi.mock("../src/template-params/service", () => ({
  resolveTemplateParams: mocks.resolveTemplateParams,
}))
vi.mock("../src/conversation/service", () => ({
  conversationService: {
    resolveContactInboxForSend: mocks.resolveContactInboxForSend,
  },
}))
vi.mock("../src/inbox/service", () => ({
  inboxService: { findWithIntegrationWhatsappById: mocks.findInbox },
}))
vi.mock("../src/whatsapp-message-template/service", () => ({
  whatsappMessageTemplateService: {
    findApprovedByIdForIntegration: mocks.findTemplate,
  },
}))
vi.mock("../src/ecommerce-settings/service", () => ({
  ecommerceSettingsService: { setOrderMessageTemplates: mocks.setTemplates },
}))
vi.mock("../src/order/zns-order-message", () => ({
  assertZnsEntry: vi.fn(),
}))

import { buildOrderMessageValues } from "../src/order/customer-messages"
import {
  fillOrderTemplateValues,
  sendWhatsappOrderTemplate,
  updateOrderMessageTemplates,
} from "../src/order/message-templates"

const values = {
  orderNumber: "42",
  customerName: "Lan",
  customerPhone: "0901234567",
  total: "400.000 ₫",
  itemCount: "2",
  itemsSummary: "Áo thun (Đỏ / M) x2",
  paymentMethod: "Chuyển khoản",
  paymentStatus: "Đã thanh toán",
  shippingAddress: "VN, Quận 1, 12 Lê Lợi",
  orderDate: "9 tháng 12, 26",
}

const template = {
  templateId: "77",
  params: {
    "body.1": { field: "orderNumber" as const },
    "body.2": { text: "Cảm ơn bạn" },
  },
}

const order = {
  id: "900",
  workspaceId: "1",
  contactId: "50",
  inboxId: "8",
} as never

beforeEach(() => {
  vi.clearAllMocks()
  mocks.resolveTemplateParams.mockResolvedValue({ body: [] })
  mocks.resolveContactInboxForSend.mockResolvedValue({
    conversation: { id: "c" },
    contactInbox: { id: "ci" },
  })
})

describe("fillOrderTemplateValues", () => {
  test("fills each variable with its order detail or fixed text", () => {
    expect(fillOrderTemplateValues(template.params, values)).toEqual({
      "body.1": "42",
      "body.2": "Cảm ơn bạn",
    })
  })
})

describe("buildOrderMessageValues", () => {
  test("reads the order as the customer does", () => {
    const result = buildOrderMessageValues(
      {
        number: 42,
        currency: "vnd",
        total: 400_000,
        customerName: "Lan",
        customerPhone: "0901234567",
        paymentMethod: "bankTransfer",
        paymentStatus: "unpaid",
        shippingType: "delivery",
        shippingAddress: { line1: "12 Lê Lợi", city: "Quận 1", country: "VN" },
        createdAt: new Date("2026-12-09T03:00:00Z"),
        items: [{ name: "Áo thun", variantLabel: "Đỏ / M", quantity: 2 }],
      } as never,
      {
        language: "vi",
        payments: {
          currency: "VND",
          currencySymbol: "₫",
          currencyPosition: "right",
        },
        storeAddress: null,
        timeZone: "Asia/Ho_Chi_Minh",
      } as never,
    )
    expect(result).toMatchObject({
      orderNumber: "42",
      itemCount: "2",
      itemsSummary: "Áo thun (Đỏ / M) x2",
      paymentMethod: "Chuyển khoản",
      paymentStatus: "Chưa thanh toán",
      shippingAddress: "VN, Quận 1, 12 Lê Lợi",
    })
  })
})

describe("sendWhatsappOrderTemplate", () => {
  test("queues the number's template with the order's values", async () => {
    await expect(
      sendWhatsappOrderTemplate({
        order,
        templates: { whatsapp: { "8": template } },
        values,
      }),
    ).resolves.toBe(true)
    expect(mocks.resolveTemplateParams).toHaveBeenCalledWith(
      expect.objectContaining({
        templateId: "77",
        values: { "body.1": "42", "body.2": "Cảm ơn bạn" },
      }),
    )
    expect(mocks.queueAdd).toHaveBeenCalledWith(
      "send-template",
      expect.objectContaining({
        data: expect.objectContaining({ templateId: "77", sendFrom: "api" }),
      }),
    )
  })

  test("a number without a template sends the text instead", async () => {
    await expect(
      sendWhatsappOrderTemplate({ order, templates: {}, values }),
    ).resolves.toBe(false)
    expect(mocks.queueAdd).not.toHaveBeenCalled()
  })

  test("a template that no longer matches falls back to the text", async () => {
    mocks.resolveTemplateParams.mockRejectedValue(new Error("unknown key"))
    await expect(
      sendWhatsappOrderTemplate({
        order,
        templates: { whatsapp: { "8": template } },
        values,
      }),
    ).resolves.toBe(false)
    expect(mocks.queueAdd).not.toHaveBeenCalled()
  })
})

describe("updateOrderMessageTemplates", () => {
  test("refuses a template that is not approved for the number", async () => {
    mocks.findInbox.mockResolvedValue({ integrationWhatsapp: { id: "3" } })
    mocks.findTemplate.mockResolvedValue(undefined)
    await expect(
      updateOrderMessageTemplates("1", { whatsapp: { "8": template } }),
    ).rejects.toMatchObject({ code: "validation" })
    expect(mocks.setTemplates).not.toHaveBeenCalled()
  })

  test("refuses an inbox that is not a WhatsApp number", async () => {
    mocks.findInbox.mockResolvedValue({ integrationWhatsapp: null })
    await expect(
      updateOrderMessageTemplates("1", { whatsapp: { "8": template } }),
    ).rejects.toMatchObject({ code: "validation" })
  })

  test("saves a template whose variables match", async () => {
    mocks.findInbox.mockResolvedValue({ integrationWhatsapp: { id: "3" } })
    mocks.findTemplate.mockResolvedValue({ id: "77" })
    await updateOrderMessageTemplates("1", { whatsapp: { "8": template } })
    expect(mocks.resolveTemplateParams).toHaveBeenCalledWith(
      expect.objectContaining({ values: { "body.1": "1", "body.2": "1" } }),
    )
    expect(mocks.setTemplates).toHaveBeenCalledWith("1", {
      whatsapp: { "8": template },
    })
  })
})
