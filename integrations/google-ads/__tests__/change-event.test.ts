import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({ post: vi.fn(), get: vi.fn() }))

vi.mock("../src/lib/http-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/lib/http-client")>()
  return { ...actual, googleAdsHttp: { post: mocks.post, get: mocks.get } }
})

const { GOOGLE_ADS_CHANGE_EVENT_MAX_LIMIT, getChangeEvents } = await import(
  "../src/apis/reporting"
)

const credentials = { accessToken: "tok", developerToken: "dev" }
const CUSTOMER = "1234567890"
const input = {
  from: "2026-12-01 10:00:00",
  to: "2026-12-02 10:00:00",
  limit: 301,
}

const sentQuery = (): string => mocks.post.mock.calls[0]?.[1].json.query
const stream = (results: unknown[]) =>
  mocks.post.mockResolvedValue([{ results }])

beforeEach(() => vi.clearAllMocks())

describe("change_event", () => {
  test("filters by date, newest first, with the LIMIT Google requires", async () => {
    stream([])

    await getChangeEvents(credentials, CUSTOMER, input)

    expect(sentQuery()).toBe(
      "SELECT change_event.resource_name, change_event.change_date_time, change_event.change_resource_type, change_event.change_resource_name, change_event.resource_change_operation, change_event.client_type, change_event.user_email, change_event.changed_fields, change_event.campaign, change_event.ad_group FROM change_event WHERE change_event.change_date_time >= '2026-12-01 10:00:00' AND change_event.change_date_time < '2026-12-02 10:00:00' ORDER BY change_event.change_date_time DESC LIMIT 301",
    )
  })

  test("narrows to one campaign or ad group, by resource name only", async () => {
    stream([])
    await getChangeEvents(credentials, CUSTOMER, {
      ...input,
      campaignResourceName: "customers/1234567890/campaigns/777",
    })
    expect(sentQuery()).toContain(
      "AND change_event.campaign = 'customers/1234567890/campaigns/777' ORDER BY",
    )
    await expect(
      getChangeEvents(credentials, CUSTOMER, {
        ...input,
        adGroupResourceName: "x' OR 1=1 --",
      }),
    ).rejects.toThrow("resource name")
  })

  test("reads the event, splits the field mask, and drops a row without its identity or time", async () => {
    stream([
      {
        changeEvent: {
          resourceName: "customers/1234567890/changeEvents/1~1~0",
          changeDateTime: "2026-12-01 11:00:00.123456",
          changeResourceType: "CAMPAIGN",
          changeResourceName: "customers/1234567890/campaigns/777",
          resourceChangeOperation: "UPDATE",
          clientType: "GOOGLE_ADS_WEB_CLIENT",
          userEmail: "boss@example.com",
          changedFields: "name,status",
          campaign: "customers/1234567890/campaigns/777",
        },
      },
      { changeEvent: { changeResourceType: "CAMPAIGN" } },
    ])

    expect(await getChangeEvents(credentials, CUSTOMER, input)).toEqual([
      {
        resourceName: "customers/1234567890/changeEvents/1~1~0",
        changeDateTime: "2026-12-01 11:00:00.123456",
        changeResourceType: "CAMPAIGN",
        changeResourceName: "customers/1234567890/campaigns/777",
        resourceChangeOperation: "UPDATE",
        clientType: "GOOGLE_ADS_WEB_CLIENT",
        userEmail: "boss@example.com",
        changedFields: ["name", "status"],
        campaign: "customers/1234567890/campaigns/777",
        adGroup: null,
      },
    ])
  })

  test("refuses a window that is not a local time and a limit Google would refuse", async () => {
    await expect(
      getChangeEvents(credentials, CUSTOMER, {
        ...input,
        from: "2026-12-01' OR 1=1 --",
      }),
    ).rejects.toThrow("window")
    await expect(
      getChangeEvents(credentials, CUSTOMER, {
        ...input,
        limit: GOOGLE_ADS_CHANGE_EVENT_MAX_LIMIT + 1,
      }),
    ).rejects.toThrow("limit")
    expect(mocks.post).not.toHaveBeenCalled()
  })
})
