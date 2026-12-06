import { describe, expect, test, vi } from "vitest"
import {
  resolveSendError,
  retryFencedWrite,
  settleStaleLease,
} from "../src/meta-conversions/send-error-policy"

vi.mock("../src/logger", () => ({ logger: { warn: vi.fn() } }))

const base = {
  error: new Error("x"),
  sendStarted: true,
  finalAttempt: false,
  allowRetry: true,
}

describe("resolveSendError", () => {
  test("no answer after the request started is never retried, whatever the mode or attempt", () => {
    for (const allowRetry of [true, false]) {
      for (const finalAttempt of [true, false]) {
        expect(
          resolveSendError({
            ...base,
            allowRetry,
            finalAttempt,
            classify: () => "unknown",
          }),
        ).toBe("outcomeUnknown")
      }
    }
  })

  test("no answer before the request started is an ordinary failure of a read", () => {
    expect(
      resolveSendError({
        ...base,
        sendStarted: false,
        classify: () => "unknown",
      }),
    ).toBe("fail")
  })

  test("a failure before any request was sent is retried; on the last attempt it is handed back to pending; in a manual send it fails", () => {
    const notSent = { ...base, classify: () => "notSent" as const }
    expect(resolveSendError(notSent)).toBe("retry")
    expect(resolveSendError({ ...notSent, finalAttempt: true })).toBe("release")
    expect(resolveSendError({ ...notSent, allowRetry: false })).toBe("fail")
  })

  test("an error of our own code is retried only when thrown before the request started", () => {
    const local = { ...base, classify: () => "local" as const }
    expect(resolveSendError({ ...local, sendStarted: false })).toBe("retry")
    expect(resolveSendError(local)).toBe("fail")
    expect(
      resolveSendError({ ...local, sendStarted: false, finalAttempt: true }),
    ).toBe("release")
    expect(
      resolveSendError({ ...local, sendStarted: false, allowRetry: false }),
    ).toBe("release")
  })

  test("an answered error is retried only when flagged retryable, and never on the last attempt", () => {
    const flagged = Object.assign(new Error("busy"), { retryable: true })
    const answered = { ...base, classify: () => "answered" as const }
    expect(resolveSendError({ ...answered, error: flagged })).toBe("retry")
    expect(
      resolveSendError({ ...answered, error: flagged, finalAttempt: true }),
    ).toBe("fail")
    expect(resolveSendError(answered)).toBe("fail")
  })
})

describe("retryFencedWrite", () => {
  test("absorbs a transient error and returns the result", async () => {
    const write = vi
      .fn()
      .mockRejectedValueOnce(new Error("blip"))
      .mockResolvedValue("done")

    await expect(retryFencedWrite(write, 1)).resolves.toBe("done")
    expect(write).toHaveBeenCalledTimes(2)
  })

  test("gives up after three attempts with the last error", async () => {
    const write = vi.fn().mockRejectedValue(new Error("down"))

    await expect(retryFencedWrite(write, 1)).rejects.toThrow("down")
    expect(write).toHaveBeenCalledTimes(3)
  })
})

describe("settleStaleLease", () => {
  const steps = () => ({
    releaseUnstarted: vi.fn().mockResolvedValue({ id: "1" }),
    requeue: vi.fn().mockResolvedValue(undefined),
    endUnknown: vi.fn().mockResolvedValue({ id: "1" }),
  })

  test("a lease whose request never started is released and requeued, never ended", async () => {
    const lease = steps()
    expect(await settleStaleLease({ requestStarted: false, ...lease })).toBe(
      "released",
    )
    expect(lease.requeue).toHaveBeenCalledWith({ id: "1" })
    expect(lease.endUnknown).not.toHaveBeenCalled()
  })

  test("a lease whose request had started ends as outcomeUnknown and is never released", async () => {
    const lease = steps()
    expect(await settleStaleLease({ requestStarted: true, ...lease })).toBe(
      "endedUnknown",
    )
    expect(lease.releaseUnstarted).not.toHaveBeenCalled()
    expect(lease.requeue).not.toHaveBeenCalled()
  })

  test("a lease that moved on meanwhile is skipped", async () => {
    const lease = steps()
    lease.releaseUnstarted.mockResolvedValue(null)
    lease.endUnknown.mockResolvedValue(null)
    expect(await settleStaleLease({ requestStarted: false, ...lease })).toBe(
      "skipped",
    )
    expect(await settleStaleLease({ requestStarted: true, ...lease })).toBe(
      "skipped",
    )
    expect(lease.requeue).not.toHaveBeenCalled()
  })
})
