import { describe, expect, test } from "vitest"
import {
  ChannelError,
  isVoiceCallEndedError,
  ThreadControlTakeRefusedError,
  VoiceCallEndedError,
} from "../src/lib/channel-error"
import { ChannelErrorCategory } from "../src/lib/channel-error-codes"

describe("ChannelError.getErrorData", () => {
  test("USER_BLOCKED surfaces category, isPermanent, isRetryable", async () => {
    const err = new ChannelError("blocked", ChannelErrorCategory.USER_BLOCKED, {
      code: 551,
      httpStatusCode: 400,
    })
    const data = await err.getErrorData()
    expect(data.category).toBe("user_blocked")
    expect(data.isPermanent).toBe(true)
    expect(data.isRetryable).toBe(false)
    expect(data.code).toBe(551)
    expect(data.statusCode).toBe(400)
  })

  test("RATE_LIMITED is retryable, not permanent", async () => {
    const err = new ChannelError(
      "slow down",
      ChannelErrorCategory.RATE_LIMITED,
      { code: 429, httpStatusCode: 429 },
    )
    const data = await err.getErrorData()
    expect(data.category).toBe("rate_limited")
    expect(data.isRetryable).toBe(true)
    expect(data.isPermanent).toBe(false)
  })

  test("INVALID_RECIPIENT is permanent, not retryable", async () => {
    const err = new ChannelError(
      "no such user",
      ChannelErrorCategory.INVALID_RECIPIENT,
      { code: 100, httpStatusCode: 400 },
    )
    const data = await err.getErrorData()
    expect(data.category).toBe("invalid_recipient")
    expect(data.isPermanent).toBe(true)
    expect(data.isRetryable).toBe(false)
  })

  test("AUTH_FAILED is permanent, not retryable", async () => {
    const err = new ChannelError(
      "missing auth",
      ChannelErrorCategory.AUTH_FAILED,
      { code: "integration_auth_missing", httpStatusCode: 400 },
    )
    const data = await err.getErrorData()
    expect(data.category).toBe("auth_failed")
    expect(data.isPermanent).toBe(true)
    expect(data.isRetryable).toBe(false)
  })

  test("PAYLOAD_INVALID is permanent, not retryable", async () => {
    const err = new ChannelError(
      "invalid payload",
      ChannelErrorCategory.PAYLOAD_INVALID,
      { code: "bad_payload", httpStatusCode: 400 },
    )
    const data = await err.getErrorData()
    expect(data.category).toBe("payload_invalid")
    expect(data.isPermanent).toBe(true)
    expect(data.isRetryable).toBe(false)
  })

  test("subCode propagates to subcode field", async () => {
    const err = new ChannelError(
      "opted out",
      ChannelErrorCategory.USER_BLOCKED,
      {
        code: 200,
        subCode: 1_545_041,
        httpStatusCode: 403,
      },
    )
    const data = await err.getErrorData()
    expect(data.subcode).toBe(1_545_041)
    expect(data.category).toBe("user_blocked")
  })
})

describe("ThreadControlTakeRefusedError.fromChannelError", () => {
  test("keeps the origin error so the Meta fbtrace_id survives the wrapper", () => {
    const origin = { fbtraceId: "trace-1" }
    const refused = new ChannelError(
      "not escalation",
      ChannelErrorCategory.PERMISSION_DENIED,
      { code: 2_494_191, httpStatusCode: 400 },
    ).setOriginError(origin)

    const wrapped = ThreadControlTakeRefusedError.fromChannelError(refused)

    expect(wrapped.getOriginError()).toBe(origin)
    expect(wrapped.code).toBe(2_494_191)
  })
})

describe("VoiceCallEndedError", () => {
  test("is a non-retryable ChannelError recognised by its guard", () => {
    const err = new VoiceCallEndedError()
    expect(err).toBeInstanceOf(ChannelError)
    expect(err.isRetryable).toBe(false)
    expect(isVoiceCallEndedError(err)).toBe(true)
    expect(isVoiceCallEndedError(new Error("x"))).toBe(false)
  })
})
