import { ChannelError, ChannelErrorCategory } from "@chatbotx.io/sdk"
import { describe, expect, test } from "vitest"
import { classifyHelperFailure } from "../src/facebook-page-helper-account/service"

const channelError = (category: ChannelErrorCategory, code?: number) =>
  new ChannelError("x", category, { code })

describe("classifyHelperFailure", () => {
  test("a refused token retires the account", () => {
    expect(
      classifyHelperFailure(
        channelError(ChannelErrorCategory.AUTH_FAILED, 190),
      ),
    ).toBe("revoked")
  })

  test("a rate limit or a temporary block rests it", () => {
    expect(
      classifyHelperFailure(
        channelError(ChannelErrorCategory.RATE_LIMITED, 32),
      ),
    ).toBe("cooling")
    expect(
      classifyHelperFailure(
        channelError(ChannelErrorCategory.PERMISSION_DENIED, 368),
      ),
    ).toBe("cooling")
  })

  test("a lost page role marks it broken", () => {
    expect(
      classifyHelperFailure(
        channelError(ChannelErrorCategory.PERMISSION_DENIED, 10),
      ),
    ).toBe("error")
  })

  test("a failure about the request is not the account's fault", () => {
    for (const category of [
      ChannelErrorCategory.PAYLOAD_INVALID,
      ChannelErrorCategory.NETWORK_ERROR,
      ChannelErrorCategory.NOT_FOUND,
      ChannelErrorCategory.UNKNOWN,
    ]) {
      expect(classifyHelperFailure(channelError(category, 100))).toBeNull()
    }
  })
})
