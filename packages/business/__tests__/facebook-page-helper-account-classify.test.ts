import { ChannelError, ChannelErrorCategory } from "@chatbotx.io/sdk"
import { describe, expect, test } from "vitest"
import { classifyHelperFailure } from "../src/facebook-page-helper-account/classify"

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

  test("the category alone never retires it (code 100 OAuthException)", () => {
    expect(
      classifyHelperFailure(
        channelError(ChannelErrorCategory.AUTH_FAILED, 100),
      ),
    ).toBeNull()
    expect(
      classifyHelperFailure(channelError(ChannelErrorCategory.AUTH_FAILED)),
    ).toBeNull()
  })

  test("a user rate limit or a temporary block rests it", () => {
    expect(
      classifyHelperFailure(
        channelError(ChannelErrorCategory.RATE_LIMITED, 17),
      ),
    ).toBe("cooling")
    expect(
      classifyHelperFailure(
        channelError(ChannelErrorCategory.PERMISSION_DENIED, 368),
      ),
    ).toBe("cooling")
  })

  test("app-wide and page-wide limits are not the account's fault", () => {
    for (const code of [4, 32, 80_001, 341]) {
      expect(
        classifyHelperFailure(
          channelError(ChannelErrorCategory.RATE_LIMITED, code),
        ),
      ).toBeNull()
    }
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
