// @vitest-environment node

import { describe, expect, test, vi } from "vitest"

const { authorizedGate, captured, permissionGate } = vi.hoisted(() => {
  const captured: { path: string; use: { middleware: unknown }[] }[] = []
  const authorizedGate = { kind: "authorized" }
  const permissionGate = (key: string) => ({ kind: "permission", key })
  return { authorizedGate, captured, permissionGate }
})

vi.mock("@chatbotx.io/business", () => ({
  webhookDeliveryService: {},
  webhookService: {},
}))
vi.mock("@/middlewares/auth", () => ({
  workspaceAuthorizedMidddleware: authorizedGate,
  workspacePermissionMiddleware: permissionGate,
}))
vi.mock("@/orpc", () => {
  const makeProcedure = (path: string) => {
    const uses: { middleware: unknown }[] = []
    captured.push({ path, use: uses })
    const chain = {
      errors: vi.fn(() => chain),
      handler: vi.fn(() => ({ uses })),
      input: vi.fn(() => chain),
      output: vi.fn(() => chain),
      use: vi.fn((middleware: unknown) => {
        uses.push({ middleware })
        return chain
      }),
    }
    return chain
  }
  return {
    authorizedAPI: {
      route: (config: { path: string }) => makeProcedure(config.path),
    },
  }
})

await import("@/features/webhooks/api/private")

const requiredPermission = (path: string): unknown =>
  captured
    .find((procedure) => procedure.path === path)
    ?.use.find((entry) => entry.middleware !== authorizedGate)?.middleware

const LIST_PATH = "/workspaces/{workspaceId}/webhooks/{id}/deliveries"

describe("webhook delivery private procedures", () => {
  test("the history list needs the webhooks permission", () => {
    expect(requiredPermission(LIST_PATH)).toEqual({
      kind: "permission",
      key: "webhooks",
    })
  })

  test("one delivery, which carries the message content it sent, needs workspace admin rights", () => {
    expect(requiredPermission(`${LIST_PATH}/{deliveryId}`)).toEqual({
      kind: "permission",
      key: "superAdmin",
    })
  })
})
