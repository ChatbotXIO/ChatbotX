import { DrizzleQueryError } from "drizzle-orm"
import { describe, expect, test } from "vitest"
import { withShardRetry } from "../src/sharding/shared"

const drizzleError = (code: string): DrizzleQueryError =>
  new DrizzleQueryError("insert", [], Object.assign(new Error("pg"), { code }))

const failOnceWith = async (error: Error): Promise<number> => {
  let attempts = 0
  await withShardRetry(
    () => {
      attempts += 1
      return attempts === 1 ? Promise.reject(error) : Promise.resolve()
    },
    { baseDelayMs: 1 },
  ).catch(() => undefined)
  return attempts
}

describe("withShardRetry on drizzle-wrapped errors", () => {
  test.each([
    "40P01",
    "40001",
  ])("retries %s found in the cause: the statement was rolled back", async (code) => {
    expect(await failOnceWith(drizzleError(code))).toBe(2)
  })

  test.each([
    "08006",
    "57P01",
    "ECONNRESET",
  ])("does not retry connection error %s found in the cause: the commit may have happened", async (code) => {
    expect(await failOnceWith(drizzleError(code))).toBe(1)
  })

  test("keeps retrying a top-level connection error as before", async () => {
    expect(
      await failOnceWith(Object.assign(new Error("x"), { code: "ECONNRESET" })),
    ).toBe(2)
  })
})
