import { describe, expect, test } from "vitest"
import { connectSeedanceSchema } from "../src/features/integration-seedance/schema/request"

describe("connecting a Seedance key", () => {
  test("the vendor must be chosen: a key is never sent to a guessed one", () => {
    expect(connectSeedanceSchema.safeParse({ apiKey: "k" }).success).toBe(false)
    expect(
      connectSeedanceSchema.safeParse({ apiKey: "k", vendor: "evolink" })
        .success,
    ).toBe(true)
  })
})
