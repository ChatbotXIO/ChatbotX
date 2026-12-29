// @vitest-environment node
import {
  connectLinkBundleLimitReachedException,
  connectLinkBundleStaleException,
  connectLinkNoChannelAvailableException,
  connectLinkProviderNotConnectableException,
  connectLinkUnavailableException,
} from "@chatbotx.io/business/errors"
import { describe, expect, test } from "vitest"
import {
  possibleErrorsOnCreatingConnectLinkBundle,
  possibleErrorsOnEditingConnectLinkBundle,
  possibleErrorsOnRevokingConnectLinkBundle,
} from "../src/lib/orpc/orpc-error-helper"

/** oRPC matches a thrown error to its declaration by code and status; a drift silently drops it from the spec. */
describe("standing connect link errors are declared as the services throw them", () => {
  test.each([
    ["update/rotate stale revision", connectLinkBundleStaleException()],
    [
      "update with a channel that is not connectable now",
      connectLinkProviderNotConnectableException(["tiktok"]),
    ],
    [
      "update/rotate on an off or expired link",
      connectLinkUnavailableException(),
    ],
  ])("%s", (_name, error) => {
    expect(possibleErrorsOnEditingConnectLinkBundle).toHaveProperty(
      [error.code, "status"],
      error.httpStatusCode,
    )
  })

  test("turning off an expired link is declared as the 410 the service throws", () => {
    const error = connectLinkUnavailableException()
    expect(possibleErrorsOnRevokingConnectLinkBundle).toHaveProperty(
      [error.code, "status"],
      error.httpStatusCode,
    )
  })
})

test.each([
  ["the workspace cap", connectLinkBundleLimitReachedException()],
  ["no connectable channel", connectLinkNoChannelAvailableException()],
])("%s is declared as the 409 create throws (never a retryable 429)", (_name, error) => {
  expect(error.httpStatusCode).toBe(409)
  expect(possibleErrorsOnCreatingConnectLinkBundle).toHaveProperty(
    [error.code, "status"],
    409,
  )
})

test("a channel that is not connectable is declared as the 422 create throws", () => {
  const error = connectLinkProviderNotConnectableException(["tiktok"])
  expect(possibleErrorsOnCreatingConnectLinkBundle).toHaveProperty(
    [error.code, "status"],
    422,
  )
})
