import { PgDialect } from "drizzle-orm/pg-core"
import { describe, expect, expectTypeOf, test, vi } from "vitest"
import {
  type StatementTimeout,
  setLocalStatementTimeout,
  setLocalTransactionTimeout,
  withLocalStatementTimeout,
} from "../src/statement-timeout"

const render = (execute: ReturnType<typeof vi.fn>) =>
  new PgDialect().sqlToQuery(execute.mock.calls[0][0])

describe("setLocalStatementTimeout", () => {
  test.each<StatementTimeout>([
    "10s",
    "250ms",
  ])("issues SET LOCAL statement_timeout with the %s literal inline", async (timeout) => {
    const execute = vi.fn().mockResolvedValue(undefined)

    await setLocalStatementTimeout({ execute }, timeout)

    expect(execute).toHaveBeenCalledOnce()
    const { sql, params } = render(execute)
    // `SET` rejects bind parameters, so the literal must be spliced inline
    // and nothing may be sent as a parameter.
    expect(sql).toBe(`SET LOCAL statement_timeout = '${timeout}'`)
    expect(params).toEqual([])
  })

  test.each([
    "10s; DROP TABLE x",
    "10",
    "1.5s",
    "-1s",
    "10 s",
    "",
  ])("refuses %j at runtime before any SQL is built", async (invalid) => {
    const execute = vi.fn().mockResolvedValue(undefined)

    await expect(
      // The cast stands in for a JavaScript caller or an unsafe cast in TS —
      // exactly the boundary the runtime guard exists for.
      setLocalStatementTimeout({ execute }, invalid as StatementTimeout),
    ).rejects.toBeInstanceOf(RangeError)

    expect(execute).not.toHaveBeenCalled()
  })

  test("accepts only numeric duration literals at the type level", () => {
    expectTypeOf<"10s">().toExtend<StatementTimeout>()
    expectTypeOf<"250ms">().toExtend<StatementTimeout>()
    expectTypeOf<"10s; DROP TABLE x">().not.toExtend<StatementTimeout>()
    expectTypeOf<10>().not.toExtend<StatementTimeout>()
  })
})

describe("setLocalTransactionTimeout", () => {
  test("issues SET LOCAL transaction_timeout with the literal inline and no parameter", async () => {
    const execute = vi.fn().mockResolvedValue(undefined)

    await setLocalTransactionTimeout({ execute }, "10s")

    const { sql, params } = render(execute)
    expect(sql).toBe("SET LOCAL transaction_timeout = '10s'")
    expect(params).toEqual([])
  })

  test("refuses a value that is not a whole duration before any SQL is built", async () => {
    const execute = vi.fn().mockResolvedValue(undefined)

    await expect(
      setLocalTransactionTimeout(
        { execute },
        "10s; DROP TABLE x" as StatementTimeout,
      ),
    ).rejects.toBeInstanceOf(RangeError)
    expect(execute).not.toHaveBeenCalled()
  })
})

describe("withLocalStatementTimeout", () => {
  const statements = (execute: ReturnType<typeof vi.fn>) =>
    execute.mock.calls.map(([query]) => new PgDialect().sqlToQuery(query))

  test("puts back the timeout the transaction had, not the server default", async () => {
    const execute = vi
      .fn()
      .mockResolvedValueOnce({ rows: [{ value: "3s" }] })
      .mockResolvedValue({ rows: [] })

    const result = await withLocalStatementTimeout(
      { execute } as never,
      "10s",
      async () => "read",
    )

    expect(result).toBe("read")
    const [read, set, restore] = statements(execute)
    expect(read?.sql).toContain("current_setting('statement_timeout')")
    expect(set?.sql).toBe("SET LOCAL statement_timeout = '10s'")
    expect(restore?.sql).toContain("set_config('statement_timeout'")
    expect(restore?.params).toEqual(["3s"])
  })
})
