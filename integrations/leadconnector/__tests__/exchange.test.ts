import {
  ConnectionProviderRejectedError,
  type SdkException,
} from "@chatbotx.io/sdk"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import {
  exchangeLeadConnectorCode,
  uninstallLeadConnectorLocation,
} from "../src/exchange"
import {
  ALL_SCOPES,
  CALLBACK_URL,
  CREDENTIAL,
  companyToken,
  installedAt,
  installedPage,
  json,
  locationToken,
  makeAuth,
  mockHttp,
  STARTED_AT,
  tokenBody,
} from "./helpers"

/** Sets the clock to this long after the sign-in started. */
const setClock = (offsetMs: number) =>
  vi.setSystemTime(STARTED_AT.getTime() + offsetMs)

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] })
  setClock(1000)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

const TOKEN = "POST /oauth/token"
const INSTALLED = "GET /oauth/installed-locations"
const LOCATION_TOKEN = "POST /oauth/location-token"
const LOCATION = "GET /locations/loc1"
const UNINSTALL = "DELETE /marketplace/app/app123/installations"

const nameResponse = () => json({ location: { name: "Main account" } })

const exchange = (startedAt: Date | undefined = STARTED_AT) =>
  exchangeLeadConnectorCode({
    code: "code-1",
    callbackUrl: CALLBACK_URL,
    credential: CREDENTIAL,
    startedAt,
  })

const rejectionCause = async (promise: Promise<unknown>) => {
  const error = await promise.then(
    () => {
      throw new Error("expected a rejection")
    },
    (err: unknown) => err,
  )
  expect(error).toBeInstanceOf(ConnectionProviderRejectedError)
  return (error as ConnectionProviderRejectedError).failureCause
}

const companyRoutes = (items: { _id: string; installedAt: string }[]) => ({
  [TOKEN]: [() => json(companyToken())],
  [INSTALLED]: [() => installedPage(items)],
  [LOCATION_TOKEN]: [() => json(locationToken(), 201)],
  [LOCATION]: [nameResponse],
})

describe("exchangeLeadConnectorCode: sub-account token", () => {
  test("uses it directly, with no location-token exchange", async () => {
    const http = mockHttp({
      [TOKEN]: [() => json(locationToken())],
      [LOCATION]: [nameResponse],
    })

    const auth = await exchange(undefined)

    expect(http.paths()).toEqual([TOKEN, LOCATION])
    expect(auth.tokens.accessToken).toBe("sub-access")
    expect(auth.tokens.refreshToken).toBe("sub-refresh")
    expect(auth.metadata).toEqual({
      scope: ALL_SCOPES,
      locationId: "loc1",
      companyId: "comp1",
      locationName: "Main account",
    })
    expect(auth.clientId).toBe(CREDENTIAL.clientId)
    expect(auth.redirectUrl).toBe(CALLBACK_URL)
    expect(Date.parse(auth.tokens.expiresAt ?? "")).toBeGreaterThan(Date.now())

    const [tokenCall, locationCall] = http.calls
    expect(tokenCall?.headers.get("Version")).toBe("v4")
    expect(Object.fromEntries(new URLSearchParams(tokenCall?.body))).toEqual({
      client_id: CREDENTIAL.clientId,
      client_secret: CREDENTIAL.clientSecret,
      grant_type: "authorization_code",
      code: "code-1",
      redirect_uri: CALLBACK_URL,
    })
    expect(locationCall?.headers.get("Version")).toBe("v4")
    expect(locationCall?.headers.get("Authorization")).toBe("Bearer sub-access")
  })

  test("never follows a redirect, which would repeat the client secret", async () => {
    const redirects: string[] = []
    vi.stubGlobal("fetch", (input: Request) => {
      redirects.push(input.redirect)
      return Promise.resolve(Response.redirect("https://elsewhere.test/", 307))
    })

    await expect(exchange()).rejects.toThrow()

    expect(redirects).toEqual(["manual"])
  })

  test("without a sub-account id is refused", async () => {
    mockHttp({
      [TOKEN]: [() => json(locationToken({ locationId: undefined }))],
    })

    expect(await rejectionCause(exchange())).toBe("no_account")
  })

  test("still connects when the name lookup fails", async () => {
    mockHttp({
      [TOKEN]: [() => json(locationToken())],
      [LOCATION]: [() => json({}, 500)],
    })

    const auth = await exchange()

    expect(auth.metadata.locationName).toBeUndefined()
  })

  test("keeps a transient failure's status so the code can be retried", async () => {
    mockHttp({ [TOKEN]: [() => json({}, 503)] })

    await expect(exchange()).rejects.toMatchObject({ httpStatusCode: 503 })
  })

  test("reports a network failure as 503 without the request body", async () => {
    mockHttp({
      [TOKEN]: [
        () => {
          throw new TypeError(`fetch failed ${CREDENTIAL.clientSecret}`)
        },
      ],
    })

    const error = (await exchange().catch((err) => err)) as SdkException

    expect(error.httpStatusCode).toBe(503)
    expect(`${error.message}${JSON.stringify(error)}`).not.toContain(
      CREDENTIAL.clientSecret,
    )
  })
})

describe("exchangeLeadConnectorCode: agency token", () => {
  test("picks the account installed during this sign-in and drops the agency tokens", async () => {
    const http = mockHttp(
      companyRoutes([
        { _id: "other", installedAt: installedAt(-3_600_000) },
        { _id: "loc1", installedAt: installedAt(200) },
      ]),
    )

    const auth = await exchange()

    expect(auth.metadata.locationId).toBe("loc1")
    expect(auth.tokens.accessToken).toBe("sub-access")
    expect(JSON.stringify(auth)).not.toContain("agency-")

    const [list] = http.find(INSTALLED)
    expect(Object.fromEntries(list?.url.searchParams ?? [])).toEqual({
      companyId: "comp1",
      appId: "app123",
      isInstalled: "true",
      pageSize: "100",
    })
    expect(list?.headers.get("Version")).toBe("v4")
    expect(list?.headers.get("Authorization")).toBe("Bearer agency-access")
    const [exchangeCall] = http.find(LOCATION_TOKEN)
    expect(exchangeCall?.headers.get("Version")).toBe("v4")
    expect(Object.fromEntries(new URLSearchParams(exchangeCall?.body))).toEqual(
      {
        companyId: "comp1",
        locationId: "loc1",
      },
    )
  })

  test("ignores approvedLocations", async () => {
    mockHttp({
      ...companyRoutes([{ _id: "loc1", installedAt: installedAt(0) }]),
      [TOKEN]: [() => json(companyToken({ approvedLocations: ["other"] }))],
    })

    await expect(exchange()).resolves.toMatchObject({
      metadata: { locationId: "loc1" },
    })
  })

  test("allows five seconds of clock difference", async () => {
    mockHttp(companyRoutes([{ _id: "loc1", installedAt: installedAt(-5000) }]))

    await expect(exchange()).resolves.toMatchObject({
      metadata: { locationId: "loc1" },
    })
  })

  test("never falls back to the only installed account", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout"] })
    setClock(1000)
    const http = mockHttp(
      companyRoutes([{ _id: "loc1", installedAt: installedAt(-5001) }]),
    )

    const cause = rejectionCause(exchange())
    await vi.advanceTimersByTimeAsync(2000)

    expect(await cause).toBe("no_account")
    expect(http.find(INSTALLED)).toHaveLength(2)
    expect(http.find(LOCATION_TOKEN)).toHaveLength(0)
  })

  test("retries the listing once when the install is not listed yet", async () => {
    const http = mockHttp({
      ...companyRoutes([]),
      [INSTALLED]: [
        () => installedPage([]),
        () => installedPage([{ _id: "loc1", installedAt: installedAt(100) }]),
      ],
    })

    const auth = await exchange()

    expect(auth.metadata.locationId).toBe("loc1")
    expect(http.find(INSTALLED)).toHaveLength(2)
  })

  test("ignores an account the app was removed from", async () => {
    mockHttp({
      ...companyRoutes([]),
      [INSTALLED]: [
        () =>
          json({
            items: [
              {
                _id: "removed",
                installedAt: installedAt(100),
                isInstalled: false,
              },
              {
                _id: "loc1",
                installedAt: installedAt(200),
                isInstalled: true,
              },
            ],
            pagination: { hasNextPage: false },
          }),
      ],
    })

    await expect(exchange()).resolves.toMatchObject({
      metadata: { locationId: "loc1" },
    })
  })

  test.each([
    [
      "a timeout",
      () => {
        throw new DOMException("timed out", "TimeoutError")
      },
    ],
    ["a 429", () => json({}, 429)],
    ["a 503", () => json({}, 503)],
  ])("retries the listing and the token exchange once after %s", async (_label, fail) => {
    const items = [{ _id: "loc1", installedAt: installedAt(100) }]
    const http = mockHttp({
      ...companyRoutes(items),
      [INSTALLED]: [fail, () => installedPage(items)],
      [LOCATION_TOKEN]: [fail, () => json(locationToken(), 201)],
    })

    const auth = await exchange()

    expect(auth.tokens.accessToken).toBe("sub-access")
    expect(http.find(INSTALLED)).toHaveLength(2)
    expect(http.find(LOCATION_TOKEN)).toHaveLength(2)
    // The code is single use: it is never sent twice.
    expect(http.find(TOKEN)).toHaveLength(1)
  })

  test("gives up after one retry and does not retry a refusal", async () => {
    const outage = mockHttp({
      ...companyRoutes([]),
      [INSTALLED]: [() => json({}, 503)],
    })
    await expect(exchange()).rejects.toMatchObject({ httpStatusCode: 503 })
    expect(outage.find(INSTALLED)).toHaveLength(2)

    const refusal = mockHttp({
      ...companyRoutes([{ _id: "loc1", installedAt: installedAt(100) }]),
      [LOCATION_TOKEN]: [() => json({}, 403)],
    })
    await expect(exchange()).rejects.toMatchObject({ httpStatusCode: 403 })
    expect(refusal.find(LOCATION_TOKEN)).toHaveLength(1)
  })

  test("refuses two accounts installed during this sign-in", async () => {
    const http = mockHttp(
      companyRoutes([
        { _id: "loc1", installedAt: installedAt(100) },
        { _id: "loc2", installedAt: installedAt(200) },
      ]),
    )

    expect(await rejectionCause(exchange())).toBe("multiple_accounts")
    expect(http.find(LOCATION_TOKEN)).toHaveLength(0)
  })

  test("finds the match on a second page", async () => {
    const http = mockHttp({
      ...companyRoutes([]),
      [INSTALLED]: [
        () =>
          installedPage(
            [{ _id: "other", installedAt: installedAt(-60_000) }],
            "page-2",
          ),
        () => installedPage([{ _id: "loc1", installedAt: installedAt(100) }]),
      ],
    })

    const auth = await exchange()

    expect(auth.metadata.locationId).toBe("loc1")
    expect(http.find(INSTALLED)[1]?.url.searchParams.get("pageToken")).toBe(
      "page-2",
    )
  })

  test("refuses rather than guesses when there are too many pages", async () => {
    const http = mockHttp({
      ...companyRoutes([]),
      [INSTALLED]: [
        () =>
          installedPage(
            [{ _id: "loc1", installedAt: installedAt(100) }],
            "more",
          ),
      ],
    })

    await expect(exchange()).rejects.toThrow()
    expect(http.find(INSTALLED)).toHaveLength(50)
    expect(http.find(LOCATION_TOKEN)).toHaveLength(0)
  })

  test("is refused without the sign-in start time", async () => {
    const http = mockHttp(
      companyRoutes([{ _id: "loc1", installedAt: installedAt(100) }]),
    )

    const promise = exchangeLeadConnectorCode({
      code: "code-1",
      callbackUrl: CALLBACK_URL,
      credential: CREDENTIAL,
    })

    expect(await rejectionCause(promise)).toBe("no_account")
    expect(http.paths()).toEqual([TOKEN])
  })
})

describe("exchangeLeadConnectorCode: sign-ins that overlap", () => {
  const SECOND = 1000
  const MINUTE = 60 * SECOND
  const install = (locationId: string, offsetMs: number) => ({
    _id: locationId,
    installedAt: installedAt(offsetMs),
  })
  /** One agency, whose listing answers with each of `pages` in turn. */
  const agency = (...pages: ReturnType<typeof install>[][]) =>
    mockHttp({
      ...companyRoutes([]),
      [INSTALLED]: pages.map((items) => () => installedPage(items)),
      "GET /locations/loc2": [nameResponse],
    })

  test("each gets its own account when the approvals are over a minute apart", async () => {
    const first = install("loc1", 100 * SECOND)
    const second = install("loc2", 170 * SECOND)

    setClock(100 * SECOND + 200)
    agency([first])
    const firstAuth = await exchange()

    setClock(170 * SECOND + 200)
    agency([first, second])
    const secondAuth = await exchange(
      new Date(STARTED_AT.getTime() + 30 * SECOND),
    )

    expect(firstAuth.metadata.locationId).toBe("loc1")
    expect(secondAuth.metadata.locationId).toBe("loc2")
  })

  test("an earlier install is not taken while the new one is not listed yet", async () => {
    const earlier = install("loc1", MINUTE)
    setClock(3 * MINUTE)
    const http = agency([earlier], [earlier, install("loc2", 3 * MINUTE - 200)])

    const auth = await exchange()

    expect(auth.metadata.locationId).toBe("loc2")
    expect(http.find(INSTALLED)).toHaveLength(2)
  })

  test("an earlier install is not taken when the new one is never listed", async () => {
    setClock(3 * MINUTE)
    const http = agency([install("loc1", MINUTE)])

    expect(await rejectionCause(exchange())).toBe("no_account")
    expect(http.find(INSTALLED)).toHaveLength(2)
    expect(http.find(LOCATION_TOKEN)).toHaveLength(0)
  })

  test("two approvals within a minute are refused, not guessed", async () => {
    setClock(5 * MINUTE)
    const http = agency([
      install("loc1", 5 * MINUTE - 50 * SECOND),
      install("loc2", 5 * MINUTE - 200),
    ])

    expect(await rejectionCause(exchange())).toBe("multiple_accounts")
    expect(http.find(LOCATION_TOKEN)).toHaveLength(0)
  })

  test("a long session with a recent approval still connects", async () => {
    setClock(9.5 * MINUTE)
    agency([install("loc1", 9.5 * MINUTE - 300)])

    await expect(exchange()).resolves.toMatchObject({
      metadata: { locationId: "loc1" },
    })
  })

  test("the minute counts back from the callback, however slow the requests are", async () => {
    const start = 5 * MINUTE
    const items = [
      install("loc2", start - MINUTE - 1),
      install("loc1", start - MINUTE),
    ]
    setClock(start)
    const http = mockHttp({
      ...companyRoutes(items),
      [TOKEN]: [
        () => {
          setClock(start + 10 * SECOND)
          return json(companyToken())
        },
      ],
      [INSTALLED]: [
        () => {
          setClock(start + 20 * SECOND)
          return installedPage([])
        },
        () => installedPage(items),
      ],
    })

    const auth = await exchange()

    expect(auth.metadata.locationId).toBe("loc1")
    expect(http.find(INSTALLED)).toHaveLength(2)
  })
})

describe("exchangeLeadConnectorCode: missing permission", () => {
  const partialScope = ALL_SCOPES.replace("contacts.write ", "")

  test("removes the app from the installed account, then fails", async () => {
    const http = mockHttp({
      ...companyRoutes([{ _id: "loc1", installedAt: installedAt(100) }]),
      [TOKEN]: [() => json(companyToken({ scope: partialScope }))],
      [UNINSTALL]: [() => json({ success: true })],
    })

    expect(await rejectionCause(exchange())).toBe("scope_missing")
    const [removal] = http.find(UNINSTALL)
    expect(removal?.headers.get("Authorization")).toBe("Bearer sub-access")
    expect(JSON.parse(removal?.body ?? "{}").locationId).toBe("loc1")
  })

  test("a cleanup failure does not mask the error", async () => {
    mockHttp({
      [TOKEN]: [() => json(locationToken({ scope: partialScope }))],
      [UNINSTALL]: [() => json({}, 500)],
    })

    expect(await rejectionCause(exchange())).toBe("scope_missing")
  })

  test("removes nothing when the account cannot be identified", async () => {
    const http = mockHttp({
      ...companyRoutes([]),
      [TOKEN]: [() => json(companyToken({ scope: partialScope }))],
    })

    expect(await rejectionCause(exchange())).toBe("scope_missing")
    expect(http.find(UNINSTALL)).toHaveLength(0)
  })
})

describe("uninstallLeadConnectorLocation", () => {
  test("sends only locationId with the sub-account token", async () => {
    const http = mockHttp({ [UNINSTALL]: [() => json({ success: true })] })

    await uninstallLeadConnectorLocation(makeAuth())

    expect(http.paths()).toEqual([UNINSTALL])
    const [removal] = http.calls
    expect(removal?.headers.get("Authorization")).toBe("Bearer old-access")
    expect(removal?.headers.get("Version")).toBe("v4")
    expect(JSON.parse(removal?.body ?? "{}")).toEqual({
      locationId: "loc1",
      reason: "Disconnected by user",
    })
  })

  test("refreshes first when the access token has expired", async () => {
    const http = mockHttp({
      [TOKEN]: [() => json(tokenBody("new"))],
      [UNINSTALL]: [() => json({ success: true })],
    })

    await uninstallLeadConnectorLocation(
      makeAuth({ expiresAt: new Date(Date.now() - 1000).toISOString() }),
    )

    expect(http.paths()).toEqual([TOKEN, UNINSTALL])
    expect(http.calls[1]?.headers.get("Authorization")).toBe(
      "Bearer new-access",
    )
  })

  test("a failed refresh falls back to a token that has not expired yet", async () => {
    const http = mockHttp({
      [TOKEN]: [() => json({}, 503)],
      [UNINSTALL]: [() => json({ success: true })],
    })

    await uninstallLeadConnectorLocation(
      makeAuth({ expiresAt: new Date(Date.now() + 30_000).toISOString() }),
    )

    expect(http.find(UNINSTALL)[0]?.headers.get("Authorization")).toBe(
      "Bearer old-access",
    )
  })

  test("a failed refresh is reported when the token has expired", async () => {
    const http = mockHttp({ [TOKEN]: [() => json({}, 503)] })

    await expect(
      uninstallLeadConnectorLocation(
        makeAuth({ expiresAt: new Date(Date.now() - 1000).toISOString() }),
      ),
    ).rejects.toMatchObject({ httpStatusCode: 503 })
    expect(http.find(UNINSTALL)).toHaveLength(0)
  })

  test("throws when HighLevel refuses the removal", async () => {
    mockHttp({ [UNINSTALL]: [() => json({}, 500)] })

    await expect(uninstallLeadConnectorLocation(makeAuth())).rejects.toThrow()
  })
})
