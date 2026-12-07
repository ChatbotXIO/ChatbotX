import { describe, expect, test, vi } from "vitest"
import { runIndependentSteps } from "../src/lib/run-independent-steps"

const log = { error: vi.fn() } as unknown as Parameters<
  typeof runIndependentSteps
>[0]

describe("runIndependentSteps", () => {
  test("runs the steps in order and resolves when all succeed", async () => {
    const order: string[] = []
    await runIndependentSteps(log, "job", [
      {
        name: "a",
        run: () => {
          order.push("a")
          return Promise.resolve()
        },
      },
      {
        name: "b",
        run: () => {
          order.push("b")
          return Promise.resolve()
        },
      },
    ])
    expect(order).toEqual(["a", "b"])
  })

  test("a failing step does not skip the later ones; the run fails with every error", async () => {
    const first = new Error("first down")
    const third = new Error("third down")
    const second = vi.fn(() => Promise.resolve())

    const failure = await runIndependentSteps(log, "job", [
      { name: "a", run: () => Promise.reject(first) },
      { name: "b", run: second },
      { name: "c", run: () => Promise.reject(third) },
    ]).catch((error: unknown) => error)

    expect(failure).toBeInstanceOf(AggregateError)
    expect((failure as AggregateError).errors).toEqual([first, third])
    expect(second).toHaveBeenCalledOnce()
    expect(log.error).toHaveBeenCalledWith(
      { err: first, step: "a" },
      "job step failed",
    )
  })
})
