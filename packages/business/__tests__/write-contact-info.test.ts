import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  record: vi.fn(),
  enqueue: vi.fn(),
}))

const dbHandle = vi.hoisted(() => ({ transaction: vi.fn() }))
vi.mock("@chatbotx.io/database/client", () => ({ db: dbHandle }))
vi.mock("../src/ads-conversion/service", () => ({
  adsConversionService: {
    recordContactInfoOccurrences: mocks.record,
    enqueuePendingConversionEvents: mocks.enqueue,
  },
}))

const { writeContactInfo } = await import("../src/contact/write-contact-info")

const COMMITTED = "committed"
const callLog: string[] = []
const txClient = { __tx: true } as never
const callerTx = { __callerTx: true } as never

const empty = { phoneNumber: null, email: null }
const withPhone = { phoneNumber: "+84912345678", email: null }

const run = (
  overrides: Partial<Parameters<typeof writeContactInfo>[0]> = {},
) => {
  const write = vi.fn((client: unknown) => {
    callLog.push("write")
    return Promise.resolve({ ...withPhone, client })
  })
  return {
    write,
    result: writeContactInfo({
      workspaceId: "1",
      contactId: "9",
      before: empty,
      intended: withPhone,
      provenance: "customerProvided",
      tx: dbHandle as never,
      write,
      ...overrides,
    }),
  }
}

beforeEach(() => {
  vi.resetAllMocks()
  callLog.length = 0
  dbHandle.transaction.mockImplementation(
    async (work: (tx: unknown) => Promise<unknown>) => {
      const result = await work(txClient)
      callLog.push(COMMITTED)
      return result
    },
  )
  mocks.record.mockImplementation(() => {
    callLog.push("record")
    return Promise.resolve([{ id: "e1", workspaceId: "1" }])
  })
  mocks.enqueue.mockImplementation(() => {
    callLog.push("enqueue")
    return Promise.resolve()
  })
})

describe("writes that are not occurrences", () => {
  test.each([
    "providerSynced",
    "erased",
  ] as const)("a %s value is a plain write: no transaction, no occurrence", async (provenance) => {
    const { write, result } = run({ provenance })
    await result

    expect(write).toHaveBeenCalledWith(dbHandle)
    expect(dbHandle.transaction).not.toHaveBeenCalled()
    expect(mocks.record).not.toHaveBeenCalled()
  })

  test("a write that sets no provenance is a plain write", async () => {
    await run({ provenance: null }).result

    expect(dbHandle.transaction).not.toHaveBeenCalled()
    expect(mocks.record).not.toHaveBeenCalled()
  })

  test("a write that leaves the phone and email as they were is a plain write", async () => {
    await run({ before: withPhone, intended: withPhone }).result

    expect(dbHandle.transaction).not.toHaveBeenCalled()
    expect(mocks.record).not.toHaveBeenCalled()
  })

  test("clearing a value is not a candidate", async () => {
    await run({ before: withPhone, intended: empty }).result

    expect(dbHandle.transaction).not.toHaveBeenCalled()
    expect(mocks.record).not.toHaveBeenCalled()
  })
})

describe("qualifying writes", () => {
  test.each([
    "customerProvided",
    "operatorEntered",
  ] as const)("%s: the write and its occurrences share one transaction, then the rows are enqueued after the commit", async (provenance) => {
    const { write, result } = run({ provenance })
    await result

    expect(write).toHaveBeenCalledWith(txClient)
    expect(mocks.record).toHaveBeenCalledWith(txClient, {
      workspaceId: "1",
      contactId: "9",
      changes: [
        { infoType: "phone", oldValue: null, newValue: "+84912345678" },
      ],
      provenance,
    })
    expect(callLog).toEqual(["write", "record", COMMITTED, "enqueue"])
    expect(mocks.enqueue).toHaveBeenCalledWith([{ id: "e1", workspaceId: "1" }])
  })

  test("a failing occurrence fails the write and nothing is enqueued", async () => {
    const failure = new Error("insert failed")
    mocks.record.mockRejectedValue(failure)

    await expect(run().result).rejects.toBe(failure)
    expect(mocks.enqueue).not.toHaveBeenCalled()
  })

  test("a write that matched no row records nothing", async () => {
    const write = vi.fn().mockResolvedValue(undefined)

    await expect(run({ write }).result).resolves.toBeUndefined()
    expect(mocks.record).not.toHaveBeenCalled()
    expect(mocks.enqueue).toHaveBeenCalledWith([])
  })

  test("the occurrences use the changes the stored row ended with, not the intended ones", async () => {
    const write = vi.fn().mockResolvedValue({
      phoneNumber: "+84900000001",
      email: "jane@acme.com",
    })

    await run({ write }).result

    expect(mocks.record).toHaveBeenCalledWith(
      txClient,
      expect.objectContaining({
        changes: [
          { infoType: "phone", oldValue: null, newValue: "+84900000001" },
          { infoType: "email", oldValue: null, newValue: "jane@acme.com" },
        ],
      }),
    )
  })
})

describe("a caller's transaction with an afterCommit", () => {
  test("hands over the enqueue instead of running it, so it runs only once the caller commits", async () => {
    const callbacks: Array<() => Promise<void>> = []

    await run({
      tx: callerTx,
      afterCommit: (callback) => callbacks.push(callback),
    }).result

    expect(callbacks).toHaveLength(1)
    expect(mocks.enqueue).not.toHaveBeenCalled()

    await callbacks[0]?.()
    expect(mocks.enqueue).toHaveBeenCalledExactlyOnceWith([
      { id: "e1", workspaceId: "1" },
    ])
  })

  test("a rolled-back caller never runs it", async () => {
    const callbacks: Array<() => Promise<void>> = []
    mocks.record.mockRejectedValue(new Error("insert failed"))

    await expect(
      run({
        tx: callerTx,
        afterCommit: (callback) => callbacks.push(callback),
      }).result,
    ).rejects.toThrow("insert failed")
    expect(callbacks).toHaveLength(0)
  })
})

describe("a caller's transaction", () => {
  test("the occurrences join it; nothing is committed or enqueued here", async () => {
    const { write, result } = run({ tx: callerTx })
    await result

    expect(write).toHaveBeenCalledWith(callerTx)
    expect(mocks.record).toHaveBeenCalledWith(
      callerTx,
      expect.objectContaining({ provenance: "customerProvided" }),
    )
    expect(dbHandle.transaction).not.toHaveBeenCalled()
    expect(mocks.enqueue).not.toHaveBeenCalled()
  })
})
