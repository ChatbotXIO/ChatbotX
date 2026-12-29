import { HttpResponse, http, server } from "@chatbotx.io/vitest-config/msw"
import { describe, expect, test } from "vitest"
import { getAccountActivities } from "../src/apis/activities"
import { DEFAULT_API_VERSION } from "../src/constants"

const BASE = `https://graph.facebook.com/${DEFAULT_API_VERSION}`
const window = {
  since: new Date("2026-12-20T00:00:00.000Z"),
  until: new Date("2026-12-27T00:00:00.000Z"),
}
const item = (id: number, overrides: Record<string, unknown> = {}) => ({
  event_time: "2026-12-26T10:00:00+0000",
  event_type: "update_ad_set_run_status",
  object_id: String(id),
  object_name: `Set ${id}`,
  object_type: "AD_SET",
  actor_id: "9",
  actor_name: "Linh Tran",
  application_name: "Ads Manager",
  extra_data: '{"old_value":"ACTIVE","new_value":"PAUSED"}',
  ...overrides,
})

describe("getAccountActivities", () => {
  test("asks for the window and the object in seconds, and reads the documented fields", async () => {
    const seen: { params: URLSearchParams | null } = { params: null }
    server.use(
      http.get(`${BASE}/act_9/activities`, ({ request }) => {
        seen.params = new URL(request.url).searchParams
        return HttpResponse.json({ data: [item(555)] })
      }),
    )

    const { data, truncated } = await getAccountActivities({
      accessToken: "T",
      adAccountId: "act_9",
      ...window,
      objectId: "555",
      maxRows: 300,
    })

    expect(seen.params?.get("since")).toBe(
      String(window.since.getTime() / 1000),
    )
    expect(seen.params?.get("until")).toBe(
      String(window.until.getTime() / 1000),
    )
    expect(seen.params?.get("oid")).toBe("555")
    expect(seen.params?.get("limit")).toBe("100")
    expect(truncated).toBe(false)
    expect(data).toEqual([
      {
        eventTime: "2026-12-26T10:00:00+0000",
        eventType: "update_ad_set_run_status",
        objectId: "555",
        objectName: "Set 555",
        objectType: "AD_SET",
        actorId: "9",
        actorName: "Linh Tran",
        applicationName: "Ads Manager",
        rawExtraData: '{"old_value":"ACTIVE","new_value":"PAUSED"}',
      },
    ])
  })

  test("drops a row it cannot read, never the whole read", async () => {
    server.use(
      http.get(`${BASE}/act_9/activities`, () =>
        HttpResponse.json({
          data: [item(1), { nothing: true }, "text", item(2)],
        }),
      ),
    )
    const { data } = await getAccountActivities({
      accessToken: "T",
      adAccountId: "act_9",
      ...window,
      maxRows: 300,
    })
    expect(data.map((row) => row.objectId)).toEqual(["1", "2"])
  })

  test("follows the after cursor to the end", async () => {
    server.use(
      http.get(`${BASE}/act_9/activities`, ({ request }) => {
        const after = new URL(request.url).searchParams.get("after")
        return after
          ? HttpResponse.json({ data: [item(2)] })
          : HttpResponse.json({
              data: [item(1)],
              paging: { cursors: { after: "c1" }, next: "https://x/next" },
            })
      }),
    )
    const { data, truncated } = await getAccountActivities({
      accessToken: "T",
      adAccountId: "act_9",
      ...window,
      maxRows: 300,
    })
    expect(data.map((row) => row.objectId)).toEqual(["1", "2"])
    expect(truncated).toBe(false)
  })

  test("a next link it cannot follow (no cursor) is a CUT list, never a finished one", async () => {
    server.use(
      http.get(`${BASE}/act_9/activities`, () =>
        HttpResponse.json({
          data: [item(1)],
          paging: { next: "https://graph.facebook.com/next?until=123" },
        }),
      ),
    )
    const { data, truncated } = await getAccountActivities({
      accessToken: "T",
      adAccountId: "act_9",
      ...window,
      maxRows: 300,
    })
    expect(data).toHaveLength(1)
    expect(truncated).toBe(true)
  })

  test("more rows than the bound is a cut list; the rows read past the bound are kept for the caller", async () => {
    server.use(
      http.get(`${BASE}/act_9/activities`, () =>
        HttpResponse.json({ data: [item(1), item(2), item(3)] }),
      ),
    )
    const { data, truncated } = await getAccountActivities({
      accessToken: "T",
      adAccountId: "act_9",
      ...window,
      maxRows: 2,
    })
    expect(data).toHaveLength(3)
    expect(truncated).toBe(true)
  })

  test("an attempt the caller refuses stops the read before anything is sent", async () => {
    let sent = 0
    server.use(
      http.get(`${BASE}/act_9/activities`, () => {
        sent += 1
        return HttpResponse.json({ data: [] })
      }),
    )
    await expect(
      getAccountActivities({
        accessToken: "T",
        adAccountId: "act_9",
        ...window,
        maxRows: 300,
        attempts: {
          onAttempt: () => Promise.reject(new Error("refused")),
        },
      }),
    ).rejects.toThrow()
    expect(sent).toBe(0)
  })
})
