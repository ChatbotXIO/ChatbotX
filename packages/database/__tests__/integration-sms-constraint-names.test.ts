import { getTableConfig } from "drizzle-orm/pg-core"
import { describe, expect, test } from "vitest"
import { integrationSmsModel } from "../src/schema"

describe("IntegrationSms constraint names", () => {
  // packages/business/src/inbox/connect-channel.ts matches this name to turn a
  // duplicate phone number into the `duplicated` connect reason.
  test("pins the unique phone number index name", () => {
    const unique = getTableConfig(integrationSmsModel).indexes.find(
      (entry) => entry.config.name === "IntegrationSms_phoneNumber_key",
    )

    expect(unique?.config.unique).toBe(true)
  })
})
