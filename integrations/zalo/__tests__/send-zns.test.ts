import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({ sendZnsMessage: vi.fn() }))

vi.mock("../src/api/zns", () => ({ sendZnsMessage: mocks.sendZnsMessage }))

import {
  readZnsTemplate,
  trySendZns,
} from "../src/handlers/message/outgoing-message/send-zns"
import type { ZaloAuthValue } from "../src/schema/definition"

const zns = {
  phone: "84912345678",
  templateId: "12345",
  templateData: { order_code: "#1042" },
  trackingId: "order-1",
}
const auth = { accessToken: "token" } as unknown as ZaloAuthValue

beforeEach(() => {
  vi.clearAllMocks()
})

describe("readZnsTemplate", () => {
  test("reads a well-formed ZNS template", () => {
    expect(
      readZnsTemplate({ contentAttributes: { znsTemplate: zns } }),
    ).toEqual(zns)
  })

  test("ignores a message without one or with a malformed one", () => {
    expect(readZnsTemplate({ contentAttributes: null })).toBeNull()
    expect(readZnsTemplate({ contentAttributes: {} })).toBeNull()
    expect(
      readZnsTemplate({
        contentAttributes: { znsTemplate: { ...zns, phone: "+84 912" } },
      }),
    ).toBeNull()
  })
})

describe("trySendZns", () => {
  test("returns Zalo's message id", async () => {
    mocks.sendZnsMessage.mockResolvedValue({ msgId: "m-1" })
    expect(await trySendZns(auth, zns)).toEqual({ msgId: "m-1" })
  })

  test("returns null when Zalo refuses, so the text is sent instead", async () => {
    mocks.sendZnsMessage.mockRejectedValue(new Error("no ZNS permission"))
    expect(await trySendZns(auth, zns)).toBeNull()
  })
})
