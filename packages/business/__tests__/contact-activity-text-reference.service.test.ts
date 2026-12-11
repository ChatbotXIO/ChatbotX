import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  countUpTo: vi.fn(),
  findByValues: vi.fn(),
  getNumber: vi.fn(),
  incrementCounter: vi.fn(),
  insertIgnoringConflicts: vi.fn(),
  setNumberIfNotExists: vi.fn(),
  warn: vi.fn(),
}))

vi.mock("@chatbotx.io/database/repositories/contact-activity", () => ({
  contactActivityTextReferenceRepository: {
    countUpTo: mocks.countUpTo,
    findByValues: mocks.findByValues,
    insertIgnoringConflicts: mocks.insertIgnoringConflicts,
  },
}))
vi.mock("@chatbotx.io/redis", () => ({
  distributedStore: {
    getNumber: mocks.getNumber,
    incrementCounter: mocks.incrementCounter,
    setNumberIfNotExists: mocks.setNumberIfNotExists,
  },
}))
vi.mock("../src/logger", () => ({
  logger: { warn: mocks.warn, error: vi.fn(), info: vi.fn() },
}))

const {
  CONTACT_ACTIVITY_TEXT_REFERENCE_COUNT_TTL_SECONDS,
  CONTACT_ACTIVITY_TEXT_REFERENCE_MAX_PER_WORKSPACE: CAP,
  contactActivityTextReferenceService,
} = await import("../src/contact-activity/text-reference")

const WORKSPACE = "11"
const page = { referenceType: "webPage" as const, value: "https://a.test/" }
const param = { referenceType: "webParam" as const, value: "utm_source=x" }
const row = (value: typeof page | typeof param, id: string) => ({
  ...value,
  id,
})

const resolve = (...values: (typeof page | typeof param)[]) =>
  contactActivityTextReferenceService.resolve({
    values,
    workspaceId: WORKSPACE,
  })

describe("contactActivityTextReferenceService.resolve", () => {
  beforeEach(() => {
    vi.resetAllMocks()
    mocks.findByValues.mockResolvedValue([])
    mocks.insertIgnoringConflicts.mockImplementation(
      async ({ values }: { values: (typeof page)[] }) =>
        values.map((value, index) => row(value, `${100 + index}`)),
    )
    mocks.getNumber.mockResolvedValue(0)
    mocks.incrementCounter.mockResolvedValue(1)
    mocks.setNumberIfNotExists.mockResolvedValue(true)
    mocks.countUpTo.mockResolvedValue(0)
  })

  test("does one indexed read and nothing else when every value exists", async () => {
    mocks.findByValues.mockResolvedValue([row(page, "1"), row(param, "2")])

    expect(await resolve(page, param)).toEqual([
      row(page, "1"),
      row(param, "2"),
    ])

    expect(mocks.findByValues).toHaveBeenCalledTimes(1)
    expect(mocks.getNumber).not.toHaveBeenCalled()
    expect(mocks.insertIgnoringConflicts).not.toHaveBeenCalled()
  })

  test("reads nothing for no values and collapses duplicates", async () => {
    expect(await resolve()).toEqual([])
    expect(mocks.findByValues).not.toHaveBeenCalled()

    mocks.findByValues.mockResolvedValue([row(page, "1")])
    await resolve(page, { ...page })
    expect(mocks.findByValues).toHaveBeenCalledWith({
      values: [page],
      workspaceId: WORKSPACE,
    })
  })

  test("inserts only the missing values and advances the counter by the rows returned", async () => {
    mocks.findByValues.mockResolvedValueOnce([row(page, "1")])
    mocks.getNumber.mockResolvedValue(10)

    const resolved = await resolve(page, param)

    expect(mocks.insertIgnoringConflicts).toHaveBeenCalledWith({
      values: [param],
      workspaceId: WORKSPACE,
    })
    expect(resolved).toEqual([row(page, "1"), row(param, "100")])
    // No TTL, so the expiry set at seeding is kept and the table is re-read hourly.
    expect(mocks.incrementCounter).toHaveBeenCalledWith(
      expect.stringContaining(WORKSPACE),
      1,
    )
  })

  test("re-reads a value a concurrent request inserted first and counts only its own rows", async () => {
    mocks.insertIgnoringConflicts.mockResolvedValue([row(param, "100")])
    mocks.findByValues
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([row(page, "7")])

    const resolved = await resolve(page, param)

    expect(mocks.findByValues).toHaveBeenLastCalledWith({
      values: [page],
      workspaceId: WORKSPACE,
    })
    expect(resolved).toEqual([row(param, "100"), row(page, "7")])
    expect(mocks.incrementCounter).toHaveBeenCalledWith(expect.any(String), 1)
  })

  describe("the approximate cap", () => {
    test("seeds an absent counter from a bounded count with a TTL, then inserts", async () => {
      mocks.getNumber.mockResolvedValue(null)
      mocks.countUpTo.mockResolvedValue(42)

      await resolve(page)

      expect(mocks.countUpTo).toHaveBeenCalledWith({
        limit: CAP + 1,
        workspaceId: WORKSPACE,
      })
      expect(mocks.setNumberIfNotExists).toHaveBeenCalledWith(
        expect.stringContaining(WORKSPACE),
        42,
        CONTACT_ACTIVITY_TEXT_REFERENCE_COUNT_TTL_SECONDS,
      )
      expect(mocks.insertIgnoringConflicts).toHaveBeenCalledTimes(1)
    })

    test.each([
      ["fills the cap exactly", CAP - 2, true],
      ["goes one over the cap", CAP - 1, false],
      ["is already over the cap", CAP + 1, false],
    ])("a workspace that %s", async (_name, count, inserts) => {
      mocks.getNumber.mockResolvedValue(count)

      await resolve(page, param)

      expect(mocks.insertIgnoringConflicts).toHaveBeenCalledTimes(
        inserts ? 1 : 0,
      )
    })

    test("over the cap returns the existing values and records none of the new ones", async () => {
      mocks.findByValues.mockResolvedValue([row(page, "1")])
      mocks.getNumber.mockResolvedValue(CAP)

      expect(await resolve(page, param)).toEqual([row(page, "1")])
      expect(mocks.insertIgnoringConflicts).not.toHaveBeenCalled()
      expect(mocks.incrementCounter).not.toHaveBeenCalled()
    })

    test("warns once per workspace window, not once per call", async () => {
      mocks.getNumber.mockResolvedValue(CAP)
      mocks.setNumberIfNotExists
        .mockResolvedValueOnce(true)
        .mockResolvedValue(false)

      await resolve(param)
      await resolve(param)
      await resolve(param)

      expect(mocks.warn).toHaveBeenCalledTimes(1)
    })

    test("counts the table for the call when Redis fails, and still enforces the cap", async () => {
      mocks.getNumber.mockRejectedValue(new Error("redis down"))
      mocks.setNumberIfNotExists.mockRejectedValue(new Error("redis down"))
      mocks.countUpTo.mockResolvedValue(CAP)

      expect(await resolve(param)).toEqual([])

      expect(mocks.countUpTo).toHaveBeenCalledTimes(1)
      expect(mocks.insertIgnoringConflicts).not.toHaveBeenCalled()
    })

    test("a failed counter seed still resolves with the one count already taken", async () => {
      mocks.getNumber.mockResolvedValue(null)
      mocks.setNumberIfNotExists.mockRejectedValue(new Error("redis down"))
      mocks.countUpTo.mockResolvedValue(3)

      expect(await resolve(param)).toEqual([row(param, "100")])
      expect(mocks.countUpTo).toHaveBeenCalledTimes(1)
    })

    test("a database error while counting is raised once, not retried as a Redis failure", async () => {
      mocks.getNumber.mockResolvedValue(null)
      mocks.countUpTo.mockRejectedValue(new Error("db down"))

      await expect(resolve(param)).rejects.toThrow("db down")
      expect(mocks.countUpTo).toHaveBeenCalledTimes(1)
    })

    test("a failed counter increment never fails the resolution", async () => {
      mocks.incrementCounter.mockRejectedValue(new Error("redis down"))

      expect(await resolve(param)).toEqual([row(param, "100")])
    })
  })
})
