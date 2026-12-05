// @vitest-environment node
import { describe, expect, test } from "vitest"
import { redactOneTimeSecret } from "../src/lib/idempotency/api-idempotency"

describe("redactOneTimeSecret", () => {
  test("drops the connect link url and callback secret from a stored replay", () => {
    expect(
      redactOneTimeSecret({
        id: "l1",
        status: "pending",
        url: "https://app.example/connect-link/cbx_cl_secret",
        callbackSecret: "hmac-key",
      }),
    ).toEqual({ id: "l1", status: "pending", url: null, callbackSecret: null })
  })

  test("still redacts a channel secret and leaves other outputs alone", () => {
    expect(
      redactOneTimeSecret({ connection: {}, secret: { token: "t" } }),
    ).toEqual({ connection: {}, secret: null })
    expect(redactOneTimeSecret({ id: "w1", url: "https://x" })).toEqual({
      id: "w1",
      url: "https://x",
    })
    expect(redactOneTimeSecret(undefined)).toBeUndefined()
  })
})
