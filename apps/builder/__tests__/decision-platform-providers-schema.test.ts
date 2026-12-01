// @vitest-environment node
import { describe, expect, test } from "vitest"
import { publicDecisionPlatformProviderSchema } from "../src/features/decision-connections/schema/public"

describe("publicDecisionPlatformProviderSchema", () => {
  test("declares the enabled TypeSafe models (the schema is strict)", () => {
    expect(
      publicDecisionPlatformProviderSchema.parse({
        provider: "typesafe",
        available: true,
        models: [
          {
            model: "ts-router-1",
            capability: "routerEvaluation",
            deductionMessages: 1,
          },
        ],
        usesPlatformKey: false,
      }).models,
    ).toHaveLength(1)
  })

  test("refuses an undeclared field such as a key", () => {
    expect(() =>
      publicDecisionPlatformProviderSchema.parse({
        provider: "typesafe",
        available: true,
        models: [],
        usesPlatformKey: false,
        apiKey: "sk",
      }),
    ).toThrow()
  })
})
