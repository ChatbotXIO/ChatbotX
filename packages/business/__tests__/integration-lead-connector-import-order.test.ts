// @vitest-environment node
import { expect, test } from "vitest"

/**
 * The codec sits on an import cycle with the store bindings (through the
 * workspace services). Loading it first must still give a binding that
 * encrypts: one built before the codec existed would store the tokens in clear.
 */
test("the binding encrypts even when the codec module is the first one loaded", async () => {
  await import("../src/integration-lead-connector/auth-codec")
  const { CONNECTION_STORE_BINDINGS } = await import(
    "../src/connection/store-bindings"
  )
  const written: Record<string, unknown>[] = []
  const tx = {
    update: () => ({
      set: (values: Record<string, unknown>) => ({
        where: () => ({
          returning: () => {
            written.push(values)
            return Promise.resolve([{ id: "row-1" }])
          },
        }),
      }),
    }),
  }

  await CONNECTION_STORE_BINDINGS.leadConnector?.saveAuthByForeignKey(
    "integration-1",
    "ws-1",
    { authType: "secretText", secretText: "plain-secret" },
    undefined,
    tx as never,
  )

  expect(written).toHaveLength(1)
  expect(JSON.stringify(written[0])).not.toContain("plain-secret")
})
