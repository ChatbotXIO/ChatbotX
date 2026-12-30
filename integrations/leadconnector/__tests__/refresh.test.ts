import { AuthException, SdkException } from "@chatbotx.io/sdk"
import { afterEach, describe, expect, test, vi } from "vitest"
import { refreshLeadConnectorAuth } from "../src/exchange"
import { CREDENTIAL, json, makeAuth, mockHttp, tokenBody } from "./helpers"

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const TOKEN = "POST /oauth/token"

const failureFor = async (response: () => Response) => {
  const http = mockHttp({ [TOKEN]: [response] })
  const error = await refreshLeadConnectorAuth(makeAuth()).catch(
    (err: unknown) => err,
  )
  expect(http.calls).toHaveLength(1)
  return error as SdkException
}

const serialised = (error: SdkException) =>
  [
    error.message,
    error.stack,
    JSON.stringify(error),
    String(error.getOriginError()),
  ].join("\n")

describe("refreshLeadConnectorAuth", () => {
  test("returns the new access and refresh tokens", async () => {
    const http = mockHttp({ [TOKEN]: [() => json(tokenBody("new"))] })
    const timeout = vi.spyOn(AbortSignal, "timeout")

    const auth = await refreshLeadConnectorAuth(makeAuth())

    expect(auth.tokens.accessToken).toBe("new-access")
    expect(auth.tokens.refreshToken).toBe("new-refresh")
    expect(Date.parse(auth.tokens.expiresAt ?? "")).toBeGreaterThan(Date.now())
    expect(auth.metadata.locationId).toBe("loc1")
    expect(timeout).toHaveBeenCalledWith(2500)
    expect(http.calls[0]?.headers.get("Version")).toBe("v4")
    expect(
      Object.fromEntries(new URLSearchParams(http.calls[0]?.body)),
    ).toEqual({
      client_id: CREDENTIAL.clientId,
      client_secret: CREDENTIAL.clientSecret,
      grant_type: "refresh_token",
      refresh_token: "old-refresh-token",
      user_type: "Location",
    })
  })

  test.each([
    [401, { error_description: "Invalid refresh token" }],
    [401, { error_description: "INVALID REFRESH TOKEN" }],
    [400, { error: "invalid_grant" }],
  ])("a dead refresh token (%s %o) needs reconnecting", async (status, body) => {
    const error = await failureFor(() => json(body, status))

    expect(error).toBeInstanceOf(AuthException)
  })

  test.each([
    ["a rejected client", 401, "Invalid client credentials!"],
    ["an unknown 4xx", 400, "something else"],
    ["rate limiting", 429, "slow down"],
    ["an outage", 503, "unavailable"],
  ])("%s is not a dead token", async (_label, status, description) => {
    const error = await failureFor(() =>
      json({ error_description: description }, status),
    )

    expect(error).toBeInstanceOf(SdkException)
    expect(error).not.toBeInstanceOf(AuthException)
    expect(error.httpStatusCode).toBe(status)
  })

  test("a timeout is not a dead token", async () => {
    const error = await failureFor(() => {
      throw new DOMException("timed out", "TimeoutError")
    })

    expect(error).toBeInstanceOf(SdkException)
    expect(error).not.toBeInstanceOf(AuthException)
  })

  test("a failure says what kind it was, in fixed words only", async () => {
    const rejectedClient = await failureFor(() =>
      json({ error_description: "Invalid client credentials! abc" }, 401),
    )
    expect(rejectedClient).toMatchObject({ kind: "rejected_client" })
    expect(rejectedClient.message).toBe(
      "LeadConnector returned 401 (rejected_client)",
    )

    const timeout = await failureFor(() => {
      throw new DOMException("secret detail", "TimeoutError")
    })
    expect(timeout).toMatchObject({ kind: "unreachable" })
    expect(timeout.message).toBe(
      "LeadConnector could not be reached (TimeoutError)",
    )
  })

  test("errors never carry the refresh token or client secret", async () => {
    const echo = {
      error_description: `old-refresh-token ${CREDENTIAL.clientSecret}`,
      accessToken: "leaked-access",
      refreshToken: "old-refresh-token",
    }
    const responses = [
      () => json(echo, 401),
      () => json(echo, 500),
      () => json({ error: "invalid_grant", ...echo }, 400),
      () => json(echo, 200),
    ]

    for (const response of responses) {
      const text = serialised(await failureFor(response))
      expect(text).not.toContain("old-refresh-token")
      expect(text).not.toContain(CREDENTIAL.clientSecret)
      expect(text).not.toContain("leaked-access")
    }
  })

  test("a connection without a refresh token needs reconnecting", async () => {
    mockHttp({})

    await expect(
      refreshLeadConnectorAuth(makeAuth({ refreshToken: null })),
    ).rejects.toBeInstanceOf(AuthException)
  })
})
