import { describe, expect, test } from "vitest"
import { disableBotStepDefaultFn, disableBotStepSchema } from "../src"

describe("disable bot step schema", () => {
  test("a step saved before the duration existed still parses", () => {
    expect(
      disableBotStepSchema.safeParse(disableBotStepDefaultFn()).success,
    ).toBe(true)
  })

  test("the default step carries no duration", () => {
    expect(disableBotStepDefaultFn()).not.toHaveProperty("botPauseDuration")
  })

  test("accepts a valid duration", () => {
    const result = disableBotStepSchema.safeParse({
      ...disableBotStepDefaultFn(),
      botPauseDuration: { unit: "days", amount: 3 },
    })

    expect(result.success).toBe(true)
  })

  test.each([
    { unit: "hours" },
    { unit: "days", amount: 0 },
    { unit: "days", amount: 366 },
    { unit: "weeks", amount: 1 },
  ])("rejects the invalid duration %j", (botPauseDuration) => {
    expect(
      disableBotStepSchema.safeParse({
        ...disableBotStepDefaultFn(),
        botPauseDuration,
      }).success,
    ).toBe(false)
  })
})
