import { createHmac } from "node:crypto"
import { type HandleRequestProps, SdkException } from "@chatbotx.io/sdk"
import { describe, expect, it, vi } from "vitest"
import { webhookHandler } from "../src/handlers/webhook"
import type { MessengerConfig } from "../src/schema"

const CLIENT_SECRET = "test-client-secret"
const config = {
  clientSecret: CLIENT_SECRET,
  verifyToken: "verify-token",
} as unknown as MessengerConfig

const leadgen = (leadgenId: string) => ({
  field: "leadgen",
  value: {
    leadgen_id: leadgenId,
    form_id: "2001",
    page_id: "page-1",
    created_time: 1_700_000_000,
  },
})

const deliver = (
  add: ReturnType<typeof vi.fn>,
  ...leadgenIds: string[]
): Promise<unknown> => {
  const body = JSON.stringify({
    object: "page",
    entry: [
      {
        id: "page-1",
        time: 1_700_000_000,
        changes: leadgenIds.map(leadgen),
      },
    ],
  })
  const signature = `sha256=${createHmac("sha256", CLIENT_SECRET).update(body).digest("hex")}`
  return webhookHandler({
    config,
    req: new Request("https://example.com/webhook", {
      method: "POST",
      headers: { "x-hub-signature-256": signature },
      body,
    }),
    queue: { add } as never,
  } as HandleRequestProps<MessengerConfig>)
}

describe("a lead delivery whose receipt could not be stored", () => {
  it("reaches the vendor as the queue's 5xx, not a 400, so it redelivers", async () => {
    const add = vi
      .fn()
      .mockRejectedValue(new SdkException("storage down", "storageDown", 503))

    await expect(deliver(add, "1001")).rejects.toMatchObject({
      httpStatusCode: 503,
    })
  })

  it("fails the whole batch when a later lead fails, after the earlier one was stored", async () => {
    const add = vi
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(
        new SdkException("storage down", "storageDown", 503),
      )

    await expect(deliver(add, "1001", "1002")).rejects.toMatchObject({
      httpStatusCode: 503,
    })
    expect(add).toHaveBeenCalledTimes(2)
  })

  it("keeps any other failure a 400 that the vendor does not retry", async () => {
    const add = vi.fn().mockRejectedValue(new Error("bad payload"))

    await expect(deliver(add, "1001")).rejects.toMatchObject({
      httpStatusCode: 400,
    })
  })
})
