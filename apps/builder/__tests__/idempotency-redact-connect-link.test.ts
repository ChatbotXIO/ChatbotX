// @vitest-environment node
import { describe, expect, test } from "vitest"
import { redactOneTimeSecret } from "../src/lib/idempotency/api-idempotency"

describe("redactOneTimeSecret", () => {
  test("drops the connect link url and callback secret from a stored replay", () => {
    expect(
      redactOneTimeSecret(
        {
          id: "l1",
          status: "pending",
          url: "https://app.example/connect-link/cbx_cl_secret",
          callbackSecret: "hmac-key",
        },
        "connectLinks.create",
      ),
    ).toEqual({ id: "l1", status: "pending", url: null, callbackSecret: null })
  })

  test("still redacts a channel secret and leaves other outputs alone", () => {
    expect(
      redactOneTimeSecret(
        { connection: {}, secret: { token: "t" } },
        "connections.create",
      ),
    ).toEqual({ connection: {}, secret: null })
    expect(
      redactOneTimeSecret({ id: "w1", url: "https://x" }, "webhooks.create"),
    ).toEqual({ id: "w1", url: "https://x" })
    expect(redactOneTimeSecret(undefined, "connections.create")).toBeUndefined()
  })

  test.each([
    "connectLinkBundles.create",
    "connectLinkBundles.rotate",
  ])("drops the standing link url from a stored %s replay and keeps the rest", (procedurePath) => {
    expect(
      redactOneTimeSecret(
        { id: "b1", revision: 2, url: "https://app.example/connect-link/x" },
        procedurePath,
      ),
    ).toEqual({ id: "b1", revision: 2, url: null })
  })

  test("a url on another procedure of the same feature is left alone", () => {
    expect(
      redactOneTimeSecret(
        { id: "b1", url: "https://x" },
        "connectLinkBundles.get",
      ),
    ).toEqual({ id: "b1", url: "https://x" })
  })
})
