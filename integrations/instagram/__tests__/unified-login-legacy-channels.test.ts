import { describe, expect, test, vi } from "vitest"
import { resolveInstagramReconnectApp } from "../src/apis/auth"
import { webhookHandler } from "../src/handlers/webhook"
import { hmacSha256Hex } from "../src/lib/webhook"

const META_APP = {
  clientId: "meta-app-id",
  clientSecret: "meta-app-secret",
  unifiedLoginConfigId: "config-1",
}

const OLD_APP = { clientId: "ig-app-old", clientSecret: "ig-secret-old" }

const dispatchSignedWith = async (
  signingSecret: string,
  config: { clientSecret: string; legacyClientSecret?: string },
) => {
  const body = JSON.stringify({
    object: "instagram",
    entry: [
      {
        id: "ig-account-id",
        time: 1_783_674_105,
        messaging: [
          {
            sender: { id: "customer-id" },
            recipient: { id: "ig-account-id" },
            timestamp: 1_783_674_105,
            message: { mid: "mid-1", text: "hi" },
          },
        ],
      },
    ],
  })
  const signature = await hmacSha256Hex(signingSecret, body)
  const add = vi.fn()
  const run = webhookHandler({
    config,
    req: new Request("https://example.test/webhook", {
      method: "POST",
      body,
      headers: { "x-hub-signature-256": `sha256=${signature}` },
    }),
    queue: { add },
  } as never)
  return { add, run }
}

describe("Unified Login credential: webhooks of channels on the old Instagram app", () => {
  test("a webhook signed by the old Instagram app is accepted with legacyClientSecret", async () => {
    const { add, run } = await dispatchSignedWith(OLD_APP.clientSecret, {
      clientSecret: META_APP.clientSecret,
      legacyClientSecret: OLD_APP.clientSecret,
    })
    await run
    expect(add).toHaveBeenCalledWith("incomingMessage", expect.anything())
  })

  test("a webhook signed by the Meta app is still accepted", async () => {
    const { add, run } = await dispatchSignedWith(META_APP.clientSecret, {
      clientSecret: META_APP.clientSecret,
      legacyClientSecret: OLD_APP.clientSecret,
    })
    await run
    expect(add).toHaveBeenCalledWith("incomingMessage", expect.anything())
  })

  test("a webhook signed by any other secret is rejected", async () => {
    const { add, run } = await dispatchSignedWith("attacker-secret", {
      clientSecret: META_APP.clientSecret,
      legacyClientSecret: OLD_APP.clientSecret,
    })
    await expect(run).rejects.toThrow("Invalid webhook signature")
    expect(add).not.toHaveBeenCalled()
  })

  test("without legacyClientSecret, an old-app signature is rejected", async () => {
    const { run } = await dispatchSignedWith(OLD_APP.clientSecret, {
      clientSecret: META_APP.clientSecret,
    })
    await expect(run).rejects.toThrow("Invalid webhook signature")
  })
})

describe("resolveInstagramReconnectApp", () => {
  test("a credential without Unified Login reconnects directly with the credential", () => {
    expect(
      resolveInstagramReconnectApp({
        credential: { clientId: "ig-app", clientSecret: "ig-secret" },
        auth: { ...OLD_APP, metadata: { loginType: "direct" } },
      }),
    ).toEqual({
      loginType: "direct",
      clientId: "ig-app",
      clientSecret: "ig-secret",
    })
  })

  test("a Unified Login channel reconnects through Unified Login", () => {
    expect(
      resolveInstagramReconnectApp({
        credential: META_APP,
        auth: { ...META_APP, metadata: { loginType: "unified" } },
      }),
    ).toEqual({ loginType: "unified", ...META_APP })
  })

  test.each([
    ["direct", { loginType: "direct" as const }],
    ["pre-Unified (no loginType)", {}],
  ])("a %s channel keeps its own Instagram app", (_label, metadata) => {
    expect(
      resolveInstagramReconnectApp({
        credential: META_APP,
        auth: { ...OLD_APP, metadata },
      }),
    ).toEqual({ loginType: "direct", ...OLD_APP })
  })

  test("a direct channel without a stored app falls back to Unified Login", () => {
    expect(
      resolveInstagramReconnectApp({
        credential: META_APP,
        auth: { metadata: { loginType: "direct" } },
      }),
    ).toEqual({ loginType: "unified", ...META_APP })
  })

  test("a channel whose stored app is the Meta app reconnects through Unified Login", () => {
    expect(
      resolveInstagramReconnectApp({
        credential: META_APP,
        auth: { ...META_APP, metadata: {} },
      }),
    ).toEqual({ loginType: "unified", ...META_APP })
  })
})
