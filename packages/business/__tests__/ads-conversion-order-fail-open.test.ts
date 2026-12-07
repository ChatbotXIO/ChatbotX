import { beforeEach, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  record: vi.fn(),
  warn: vi.fn(),
}))

vi.mock("../src/ads-conversion/order-status-evaluator", () => ({
  recordOrderOccurrences: mocks.record,
}))
vi.mock("../src/logger", () => ({
  logger: { warn: mocks.warn },
}))

const { adsConversionService } = await import("../src/ads-conversion/service")

beforeEach(() => vi.clearAllMocks())

test("order writes fail open when conversion evaluation rejects", async () => {
  const failure = new Error("conversion store unavailable")
  mocks.record.mockRejectedValue(failure)
  const transaction = vi.fn((work: (tx: object) => unknown) =>
    work({ savepoint: true }),
  )

  await expect(
    adsConversionService.recordOrderOccurrences({ transaction } as never, {
      order: { id: "order-1" } as never,
      events: ["newOrder"],
    }),
  ).resolves.toEqual([])
  expect(transaction).toHaveBeenCalledOnce()
  expect(mocks.record).toHaveBeenCalledWith(
    { savepoint: true },
    { order: { id: "order-1" }, events: ["newOrder"] },
  )
  expect(mocks.warn).toHaveBeenCalledWith(
    { err: failure, orderId: "order-1" },
    "order conversion evaluation failed; preserving the order write",
  )
})
