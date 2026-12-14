import { describe, expect, test } from "vitest"
import { ChannelError } from "../src/lib/channel-error"
import { ChannelErrorCategory } from "../src/lib/channel-error-codes"
import {
  ChannelDeliveryError,
  DeliveryAcceptance,
  deliveryAcceptanceOf,
  rejectedBeforeSend,
  toDeliveryError,
} from "../src/lib/delivery-error"
import { isGraphApiRejection } from "../src/lib/shared/meta-messaging"

const graphError = (code: number | string, httpStatusCode: number) =>
  new ChannelError("boom", ChannelErrorCategory.UNKNOWN, {
    code,
    httpStatusCode,
  })

describe("isGraphApiRejection", () => {
  test.each([
    [100, 400, true],
    [10, 403, true],
    [190, 401, true],
    [613, 429, true],
    [1, 400, false],
    [2, 400, false],
    [100, 500, false],
    [100, 503, false],
    ["messengerError", 400, false],
    [-1, 400, false],
  ])("code %s with HTTP %s -> %s", (code, status, expected) => {
    expect(isGraphApiRejection(graphError(code, status))).toBe(expected)
  })
})

describe("toDeliveryError", () => {
  test("nothing accepted and a provider rejection is none", () => {
    const error = toDeliveryError(graphError(100, 400), {
      acceptedCount: 0,
      providerRejected: true,
    })
    expect(error.acceptance).toBe(DeliveryAcceptance.none)
    expect(error.acceptedCount).toBe(0)
  })

  test("nothing accepted without a rejection verdict is unknown", () => {
    const error = toDeliveryError(graphError("messengerError", 400), {
      acceptedCount: 0,
      providerRejected: false,
    })
    expect(error.acceptance).toBe(DeliveryAcceptance.unknown)
  })

  test("an accepted part makes it partial even when the failing call was rejected", () => {
    const error = toDeliveryError(graphError(100, 400), {
      acceptedCount: 1,
      providerRejected: true,
    })
    expect(error.acceptance).toBe(DeliveryAcceptance.partial)
    expect(error.acceptedCount).toBe(1)
  })

  test("keeps category, code, status and origin error", () => {
    const origin = new Error("raw")
    const source = new ChannelError("boom", ChannelErrorCategory.USER_BLOCKED, {
      code: 551,
      httpStatusCode: 403,
    }).setOriginError(origin)
    const error = toDeliveryError(source, {
      acceptedCount: 0,
      providerRejected: true,
    })
    expect(error).toBeInstanceOf(ChannelError)
    expect(error.category).toBe(ChannelErrorCategory.USER_BLOCKED)
    expect(error.code).toBe(551)
    expect(error.httpStatusCode).toBe(403)
    expect(error.getOriginError()).toBe(origin)
  })

  test("an earlier none becomes partial once a part was accepted", () => {
    const none = rejectedBeforeSend("x", ChannelErrorCategory.PAYLOAD_INVALID)
    const error = toDeliveryError(none, {
      acceptedCount: 2,
      providerRejected: false,
    })
    expect(error.acceptance).toBe(DeliveryAcceptance.partial)
    expect(error.acceptedCount).toBe(2)
  })

  test("an error that is already typed is returned unchanged", () => {
    const typed = rejectedBeforeSend("x", ChannelErrorCategory.PAYLOAD_INVALID)
    expect(
      toDeliveryError(typed, { acceptedCount: 0, providerRejected: false }),
    ).toBe(typed)
  })
})

describe("deliveryAcceptanceOf", () => {
  test("reads the typed acceptance and treats anything else as unknown", () => {
    expect(
      deliveryAcceptanceOf(
        rejectedBeforeSend("x", ChannelErrorCategory.PAYLOAD_INVALID),
      ),
    ).toBe(DeliveryAcceptance.none)
    expect(deliveryAcceptanceOf(graphError(100, 400))).toBe(
      DeliveryAcceptance.unknown,
    )
    expect(deliveryAcceptanceOf(new Error("x"))).toBe(
      DeliveryAcceptance.unknown,
    )
    expect(deliveryAcceptanceOf(undefined)).toBe(DeliveryAcceptance.unknown)
    expect(
      new ChannelDeliveryError("m", ChannelErrorCategory.UNKNOWN, {
        acceptance: "partial",
        acceptedCount: 2,
      }).acceptance,
    ).toBe("partial")
  })
})
