import { beforeEach, describe, expect, test, vi } from "vitest"
import { webhookHandler } from "../src/handlers/webhook"
import { logger } from "../src/lib/logger"
import { hmacSha256Hex } from "../src/lib/webhook"

const PAGE_ID = "page-id"
const CREATED = 1_783_674_105

const body = JSON.stringify({
  object: "page",
  entry: [
    {
      id: PAGE_ID,
      time: CREATED,
      changes: [
        {
          field: "ratings",
          value: {
            verb: "add",
            comment_id: "story_c1",
            post_id: "story",
            sender_id: "commenter-1",
            sender_name: "Commenter",
            created_time: CREATED,
            message: "hello",
            parent_id: "story",
          },
        },
      ],
    },
  ],
})

const deliver = async (
  config: { clientSecret: string; manualIntegration?: boolean },
  signature?: string,
) => {
  const add = vi.fn()
  await webhookHandler({
    config: { clientId: "app-1", ...config },
    req: new Request("https://example.test/webhook", {
      method: "POST",
      body,
      headers: signature ? { "x-hub-signature-256": signature } : {},
    }),
    queue: { add },
  } as never).catch(() => undefined)
  return add
}

beforeEach(() => {
  vi.spyOn(logger, "warn").mockImplementation(() => undefined)
})

// The policy table itself is tested in packages/sdk; these cover how the Messenger handler applies it.
describe("Messenger webhook signature policy wiring", () => {
  test("an own app saved without its secret is accepted unsigned, and logged", async () => {
    const add = await deliver({ clientSecret: "", manualIntegration: true })

    expect(add).toHaveBeenCalled()
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ reason: "own-app-without-app-secret" }),
      expect.any(String),
    )
  })

  test("a signed credential needs a valid signature", async () => {
    const config = { clientSecret: "secret" }
    const good = `sha256=${await hmacSha256Hex("secret", body)}`

    expect((await deliver(config)).mock.calls).toHaveLength(0)
    expect((await deliver(config, "sha256=deadbeef")).mock.calls).toHaveLength(
      0,
    )
    expect((await deliver(config, good)).mock.calls.length).toBeGreaterThan(0)
  })

  test("a credential without a secret is rejected whatever the signature", async () => {
    const forged = "sha256=deadbeef"

    expect((await deliver({ clientSecret: "" })).mock.calls).toHaveLength(0)
    expect(
      (await deliver({ clientSecret: "" }, forged)).mock.calls,
    ).toHaveLength(0)
  })
})
