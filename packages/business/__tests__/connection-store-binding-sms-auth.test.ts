// @vitest-environment node

import type { DatabaseClient } from "@chatbotx.io/database/client"
import {
  integrationSmsModel,
  integrationSmsServiceModel,
} from "@chatbotx.io/database/schema"
import { describe, expect, test } from "vitest"
import { CONNECTION_STORE_BINDINGS } from "../src/connection/store-bindings"

/**
 * An SMS number row's `auth` is a pointer to its service row; `connections.verify`
 * loads it through the binding, so the binding must merge the service's Twilio
 * credentials in or every verify fails on "no Twilio credentials".
 */
const fakeTx = (rows: {
  number: Record<string, unknown> | undefined
  service: Record<string, unknown> | undefined
}) =>
  ({
    select: () => ({
      from: (table: unknown) => ({
        where: () => ({
          limit: () => {
            if (table === integrationSmsModel) {
              return Promise.resolve(rows.number ? [{ auth: rows.number }] : [])
            }
            if (table === integrationSmsServiceModel) {
              return Promise.resolve(
                rows.service ? [{ auth: rows.service }] : [],
              )
            }
            return Promise.reject(new Error("unexpected table"))
          },
        }),
      }),
    }),
  }) as unknown as DatabaseClient

const pointer = { authType: "custom", provider: "twilio", serviceId: "svc-1" }
const serviceAuth = {
  authType: "custom",
  provider: "twilio",
  accountSid: "AC1",
  authTokenEncrypted: '{"iv":"x"}',
}

describe("CONNECTION_STORE_BINDINGS.sms loadAuthByForeignKey", () => {
  const binding = CONNECTION_STORE_BINDINGS.sms
  if (!binding) {
    throw new Error("No sms store binding")
  }

  test("merges the service row's Twilio credentials into the number's pointer", async () => {
    const auth = await binding.loadAuthByForeignKey(
      "inbox-1",
      "ws-1",
      fakeTx({ number: pointer, service: serviceAuth }),
    )
    expect(auth).toMatchObject({
      serviceId: "svc-1",
      accountSid: "AC1",
      authTokenEncrypted: '{"iv":"x"}',
    })
  })

  test("returns the pointer unchanged when the service row is gone", async () => {
    const auth = await binding.loadAuthByForeignKey(
      "inbox-1",
      "ws-1",
      fakeTx({ number: pointer, service: undefined }),
    )
    expect(auth).toMatchObject({ serviceId: "svc-1" })
    expect(auth).not.toHaveProperty("accountSid")
  })
})
