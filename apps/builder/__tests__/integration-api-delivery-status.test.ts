// @vitest-environment node
import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  enqueueIntegrationJob: vi.fn(),
  inputs: {} as Record<string, unknown>,
  path: "",
}))

vi.mock("@/orpc", () => {
  const chain: Record<string, unknown> = {}
  chain.route = vi.fn((config: { path: string }) => {
    mocks.path = config.path
    return chain
  })
  chain.input = vi.fn((schema: unknown) => {
    mocks.inputs[mocks.path] = schema
    return chain
  })
  chain.output = vi.fn(() => chain)
  chain.errors = vi.fn(() => chain)
  chain.handler = vi.fn((fn: unknown) => ({ handler: fn }))
  return { channelApiTokenAPI: chain }
})
vi.mock("@chatbotx.io/worker-config", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  enqueueIntegrationJob: mocks.enqueueIntegrationJob,
}))
vi.mock("@/lib/rate-limit/api-rate-limit", () => ({
  assertApiNotRateLimited: vi.fn(async () => undefined),
}))
vi.mock("@/lib/log", () => ({ logger: { debug: vi.fn() } }))

const { channelsPublicRouter } = await import(
  "@/features/integration-api/api/public"
)

type Handler = (args: { context: unknown; input: unknown }) => Promise<void>
const deliveryStatus = (
  channelsPublicRouter.deliveryStatus as unknown as { handler: Handler }
).handler

describe("channels.deliveryStatus", () => {
  beforeEach(() => vi.clearAllMocks())

  test("enqueues the status with the recipient so the worker can find the conversation", async () => {
    const input = {
      messageId: "m_1",
      contact: { sourceId: "source-1" },
      status: "read",
      timestamp: "2026-01-01T00:00:00.000Z",
    }

    await deliveryStatus({ context: { inbox: { id: "inbox-1" } }, input })

    expect(mocks.enqueueIntegrationJob).toHaveBeenCalledWith({
      type: "messageStatus",
      data: {
        integrationType: "api",
        integrationIdentifier: "inbox-1",
        payload: { ...input, timestamp: Date.parse(input.timestamp) },
      },
    })
  })

  test("enqueues the epoch of an ISO timestamp that carries an offset", async () => {
    const input = {
      messageId: "m_1",
      contact: { sourceId: "source-1" },
      status: "delivered",
      timestamp: "2026-01-01T07:00:00+07:00",
    }

    await deliveryStatus({ context: { inbox: { id: "inbox-1" } }, input })

    expect(mocks.enqueueIntegrationJob).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          payload: expect.objectContaining({ timestamp: 1_767_225_600_000 }),
        }),
      }),
    )
  })

  test("rejects a timestamp that is not an ISO 8601 datetime with offset", () => {
    const schema = mocks.inputs["/v1/channels/api/delivery-status"] as {
      safeParse: (v: unknown) => { success: boolean }
    }
    const base = {
      messageId: "m_1",
      contact: { sourceId: "source-1" },
      status: "read",
    }
    for (const timestamp of [
      "1767225600",
      "yesterday",
      "2026-01-01T00:00:00",
    ]) {
      expect(schema.safeParse({ ...base, timestamp }).success).toBe(false)
    }
    expect(mocks.enqueueIntegrationJob).not.toHaveBeenCalled()
  })

  test("rejects a request without a contact at the API boundary", () => {
    const schema = mocks.inputs["/v1/channels/api/delivery-status"] as {
      safeParse: (v: unknown) => { success: boolean }
    }
    const base = {
      messageId: "m_1",
      status: "failed",
      timestamp: "2026-01-01T00:00:00.000Z",
    }
    expect(schema.safeParse(base).success).toBe(false)
    expect(
      schema.safeParse({ ...base, contact: { sourceId: "" } }).success,
    ).toBe(false)
    expect(mocks.enqueueIntegrationJob).not.toHaveBeenCalled()
  })
})
