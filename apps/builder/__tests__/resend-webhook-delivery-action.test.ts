// @vitest-environment node

import { ChatbotXException } from "@chatbotx.io/business/errors"
import { webhookErrors } from "@chatbotx.io/business/webhook/error-table"
import { beforeEach, describe, expect, test, vi } from "vitest"

const { assertSuperAdmin, resend } = vi.hoisted(() => ({
  assertSuperAdmin: vi.fn(),
  resend: vi.fn(),
}))

vi.mock("@/lib/safe-action", () => {
  const chain: Record<string, unknown> = {}
  chain.bindArgsSchemas = () => chain
  chain.inputSchema = () => chain
  chain.action = (fn: unknown) => fn
  return { webhooksActionClient: chain }
})
vi.mock("@/lib/auth/assert-workspace-super-admin", () => ({
  assertSuperAdminPermission: assertSuperAdmin,
}))
vi.mock("next-intl/server", () => ({
  getTranslations: async () => (key: string) => key,
}))
vi.mock("@/features/webhooks/lib/webhook-deliveries", () => ({
  resendWebhookDelivery: resend,
}))

const { resendWebhookDeliveryAction } = await import(
  "@/features/webhooks/actions/resend-webhook-delivery-action"
)

type Handler = (args: {
  bindArgsParsedInputs: [string, string]
  ctx: { workspaceMemberPermissions: Record<string, boolean> }
  parsedInput: { deliveryId: { id: string; createdAt: Date } }
}) => Promise<unknown>

const MEMBER_PERMISSIONS = { webhooks: true }

const run = () =>
  (resendWebhookDeliveryAction as unknown as Handler)({
    bindArgsParsedInputs: ["ws", "wh"],
    ctx: { workspaceMemberPermissions: MEMBER_PERMISSIONS },
    parsedInput: { deliveryId: { id: "9", createdAt: new Date(1) } },
  })

beforeEach(() => vi.clearAllMocks())

describe("resendWebhookDeliveryAction", () => {
  test("a member without workspace admin rights is refused before anything is sent", async () => {
    const refusal = new Error("superAdminRequired")
    assertSuperAdmin.mockRejectedValueOnce(refusal)

    await expect(run()).rejects.toBe(refusal)
    expect(assertSuperAdmin).toHaveBeenCalledWith(MEMBER_PERMISSIONS)
    expect(resend).not.toHaveBeenCalled()
  })

  test("a resend goes through for the workspace and webhook it was bound to", async () => {
    resend.mockResolvedValueOnce({ id: "10.2" })

    await expect(run()).resolves.toEqual({ id: "10.2" })
    expect(resend).toHaveBeenCalledWith({
      workspaceId: "ws",
      webhookId: "wh",
      delivery: { id: "9", createdAt: new Date(1) },
    })
  })

  test.each([
    [
      webhookErrors.deliveryInProgress,
      "webhooks.history.resendErrors.webhookDeliveryInProgress",
    ],
    [
      webhookErrors.webhookUnavailable,
      "webhooks.history.resendErrors.webhookUnavailable",
    ],
    [
      webhookErrors.deliveryAlreadyQueued,
      "webhooks.history.resendErrors.webhookDeliveryAlreadyQueued",
    ],
  ])("refusal %j is shown in the member's language", async (entry, key) => {
    resend.mockRejectedValueOnce(
      new ChatbotXException(entry.message, entry.code, entry.status),
    )

    await expect(run()).rejects.toMatchObject({
      message: key,
      code: entry.code,
      httpStatusCode: 409,
    })
  })

  test("a missing delivery is shown in the member's language", async () => {
    resend.mockRejectedValueOnce(
      new ChatbotXException("Delivery not found", "notFound", 404),
    )

    await expect(run()).rejects.toMatchObject({
      message: "webhooks.history.resendErrors.notFound",
    })
  })

  test("anything else passes through unchanged", async () => {
    const failure = new Error("redis down")
    resend.mockRejectedValueOnce(failure)

    await expect(run()).rejects.toBe(failure)
  })
})
