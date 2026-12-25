// @vitest-environment node

import { hasAdsReadAccess } from "@chatbotx.io/business/workspace-member/permissions"
import { describe, expect, test, vi } from "vitest"

// The builder twin of `ads.exportReport`: its gates are read back from a
// faked oRPC builder (the gates' own behavior is covered by
// `workspace-permission-middleware.test.ts`), and its handler calls the same
// business function as the public procedure, with the member as the actor.
type Gate = { kind: string }
type Procedure = {
  method?: string
  path?: string
  gates: Gate[]
  handler?: (args: {
    input: Record<string, unknown>
    context: Record<string, unknown>
  }) => Promise<unknown>
}

const { procedure, exportAdsReport } = vi.hoisted(() => ({
  procedure: { gates: [] } as Procedure,
  exportAdsReport: vi.fn(),
}))

vi.mock("@/middlewares/auth", () => ({
  workspaceAuthorizedMidddleware: { kind: "authorized" },
  workspaceAdsReadMiddleware: { kind: "adsRead" },
}))
vi.mock("@/orpc", () => ({
  authorizedAPI: {
    route: (config: { method: string; path: string }) => {
      Object.assign(procedure, config)
      const chain = {
        input: () => chain,
        output: () => chain,
        errors: () => chain,
        use: (gate: Gate) => {
          procedure.gates.push(gate)
          return chain
        },
        handler: (handler: Procedure["handler"]) => {
          procedure.handler = handler
          return chain
        },
      }
      return chain
    },
  },
}))
vi.mock("@chatbotx.io/business/ads-export", () => ({ exportAdsReport }))

await import("@/features/ads/api/export")

describe("adsAPI.exportReport", () => {
  test("is a GET read gated by membership then `ads` or `analytics`", () => {
    expect(procedure.method).toBe("GET")
    expect(procedure.path).toBe("/workspaces/{workspaceId}/ads/reports/export")
    expect(procedure.gates).toEqual([
      { kind: "authorized" },
      { kind: "adsRead" },
    ])
  })

  test("a member with only `analytics` passes the read gate; neither permission does not", () => {
    expect(hasAdsReadAccess({ analytics: true })).toBe(true)
    expect(
      hasAdsReadAccess({ inbox: true, ads: false, analytics: false }),
    ).toBe(false)
  })

  test("calls the public procedure's function with the same input and the member as the actor", async () => {
    const input = {
      workspaceId: "ws-1",
      tab: "time",
      from: "2026-12-01T00:00:00+07:00",
      to: "2026-12-08T00:00:00+07:00",
      bucket: "day",
      columns: ["phones"],
    }
    exportAdsReport.mockResolvedValue({
      state: "tooLarge",
      reason: "fileTooLarge",
    })

    await procedure.handler?.({ input, context: { user: { id: "u-7" } } })

    expect(exportAdsReport).toHaveBeenCalledWith(input, { userId: "u-7" })
  })
})
