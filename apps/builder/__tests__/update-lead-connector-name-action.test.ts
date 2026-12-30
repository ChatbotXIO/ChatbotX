// @vitest-environment node

import { beforeEach, describe, expect, test, vi } from "vitest"
import type { z } from "zod"

const mocks = vi.hoisted(() => ({
  upsertByOwner: vi.fn(),
  assertEnterpriseFeatures: vi.fn(),
  client: "",
  schema: undefined as unknown,
}))

vi.mock("@chatbotx.io/business", () => ({
  assertEnterpriseFeatures: mocks.assertEnterpriseFeatures,
  tenantService: { upsertByOwner: mocks.upsertByOwner },
}))
// The clients are reduced to the handler they wrap, so the tests call the
// exact function the server action runs.
vi.mock("@/lib/safe-action", () => {
  const tagged = (client: string) => ({
    inputSchema: (schema: unknown) => ({
      action: (handler: unknown) => {
        mocks.client = client
        mocks.schema = schema
        return handler
      },
    }),
  })
  return {
    platformAdminActionClient: tagged("platformAdmin"),
    superAdminActionClient: tagged("superAdmin"),
    authActionClient: tagged("auth"),
  }
})

const { updateLeadConnectorNameAction } = (await import(
  "../src/enterprise/features/platform-branding/update-lead-connector-name.action"
)) as unknown as Record<string, (arg: unknown) => Promise<unknown>>

const schema = () => mocks.schema as z.ZodType<{ leadConnectorName: string }>

const run = (leadConnectorName: string) =>
  updateLeadConnectorNameAction({
    ctx: { user: { id: "reseller-1" } },
    parsedInput: schema().parse({ leadConnectorName }),
  })

beforeEach(() => {
  mocks.upsertByOwner.mockReset().mockResolvedValue("tenant-1")
  mocks.assertEnterpriseFeatures.mockReset().mockResolvedValue(undefined)
})

describe("updateLeadConnectorNameAction", () => {
  test("stores the trimmed name on the caller's own tenant", async () => {
    await run("  Acme CRM  ")

    expect(mocks.upsertByOwner).toHaveBeenCalledWith("reseller-1", {
      leadConnectorName: "Acme CRM",
    })
  })

  test.each(["", "   "])("stores a blank name (%j) as null", async (name) => {
    await run(name)

    expect(mocks.upsertByOwner).toHaveBeenCalledWith("reseller-1", {
      leadConnectorName: null,
    })
  })

  test("accepts 50 characters and rejects 51, measured after trimming", () => {
    const parse = (leadConnectorName: string) =>
      schema().safeParse({ leadConnectorName }).success

    expect(parse(`  ${"a".repeat(50)}  `)).toBe(true)
    expect(parse("a".repeat(51))).toBe(false)
  })

  test("ignores a tenant id sent by the client", () => {
    expect(
      schema().parse({ leadConnectorName: "Acme", tenantId: "tenant-2" }),
    ).toEqual({ leadConnectorName: "Acme" })
  })

  test("runs on the platform-admin client, which only an active reseller passes", () => {
    expect(mocks.client).toBe("platformAdmin")
  })

  test("refuses a caller who owns no tenant", async () => {
    mocks.upsertByOwner.mockResolvedValue(null)

    await expect(run("Acme")).rejects.toThrow("Tenant not found")
  })

  test("writes nothing without enterprise features", async () => {
    mocks.assertEnterpriseFeatures.mockRejectedValue(new Error("Forbidden"))

    await expect(run("Acme")).rejects.toThrow("Forbidden")
    expect(mocks.upsertByOwner).not.toHaveBeenCalled()
  })
})
