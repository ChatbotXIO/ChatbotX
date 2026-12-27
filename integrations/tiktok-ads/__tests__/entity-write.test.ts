import { server } from "@chatbotx.io/vitest-config/msw"
import { HttpResponse, http } from "msw"
import { describe, expect, test } from "vitest"
import {
  checkTiktokCampaignCopyTask,
  createTiktokCampaignCopyTask,
  readTiktokBudgetObject,
  updateTiktokAdGroupBudget,
  updateTiktokCampaignBudget,
} from "../src"

// A fake TikTok Business API (v1.3) answering as its docs show (docs only,
// not checked on a real account; the fields to check are listed in
// src/apis/entity-write.ts).

const BASE = "https://business-api.tiktok.com/open_api/v1.3"
const TOKEN = "tok-1"

const ok = (data: unknown) =>
  HttpResponse.json({ code: 0, message: "OK", request_id: "r", data })

const capturePost = (path: string, data: unknown = {}) => {
  const seen: { body: Record<string, unknown>; token: string | null }[] = []
  server.use(
    http.post(`${BASE}/${path}/`, async ({ request }) => {
      seen.push({
        body: (await request.json()) as Record<string, unknown>,
        token: request.headers.get("Access-Token"),
      })
      return ok(data)
    }),
  )
  return seen
}

describe("budget writes", () => {
  test("a campaign budget is the campaign id and the budget only", async () => {
    const seen = capturePost("campaign/update")
    await updateTiktokCampaignBudget(TOKEN, {
      advertiserId: "700",
      campaignId: "11",
      budget: 150.5,
    })
    expect(seen).toEqual([
      {
        token: TOKEN,
        body: { advertiser_id: "700", campaign_id: "11", budget: 150.5 },
      },
    ])
  })

  test("a lifetime ad group budget goes in budget[], a daily one in scheduled_budget[]", async () => {
    const seen = capturePost("adgroup/budget/update")
    await updateTiktokAdGroupBudget(TOKEN, {
      advertiserId: "700",
      adGroupId: "21",
      period: "lifetime",
      budget: 1200,
    })
    await updateTiktokAdGroupBudget(TOKEN, {
      advertiserId: "700",
      adGroupId: "21",
      period: "daily",
      budget: 90,
    })
    expect(seen.map((call) => call.body)).toEqual([
      { advertiser_id: "700", budget: [{ adgroup_id: "21", budget: 1200 }] },
      {
        advertiser_id: "700",
        scheduled_budget: [{ adgroup_id: "21", scheduled_budget: 90 }],
      },
    ])
  })

  test("an object is read by id with deleted ones included, null when TikTok does not list it", async () => {
    const queries: URLSearchParams[] = []
    server.use(
      http.get(`${BASE}/campaign/get/`, ({ request }) => {
        queries.push(new URL(request.url).searchParams)
        return ok({
          list: [
            {
              campaign_id: "11",
              campaign_name: "Spring",
              operation_status: "ENABLE",
              budget_mode: "BUDGET_MODE_DAY",
              budget: 100,
              campaign_automation_type: "MANUAL",
              objective_type: "TRAFFIC",
            },
          ],
        })
      }),
    )
    const found = await readTiktokBudgetObject(TOKEN, {
      advertiserId: "700",
      level: "campaign",
      id: "11",
    })
    expect(found).toEqual({
      id: "11",
      name: "Spring",
      operationStatus: "ENABLE",
      budgetMode: "BUDGET_MODE_DAY",
      budget: 100,
      automationType: "MANUAL",
      objectiveType: "TRAFFIC",
    })
    expect(JSON.parse(queries[0]?.get("filtering") ?? "{}")).toEqual({
      campaign_ids: ["11"],
      primary_status: "STATUS_ALL",
    })
    expect(
      await readTiktokBudgetObject(TOKEN, {
        advertiserId: "700",
        level: "campaign",
        id: "99",
      }),
    ).toBeNull()
  })
})

describe("campaign copy task", () => {
  test("the task is created paused with our request id for one campaign", async () => {
    const seen = capturePost("campaign/copy/task/create", { task_id: 77 })
    const task = await createTiktokCampaignCopyTask(TOKEN, {
      advertiserId: "700",
      campaignId: "11",
      requestId: "4611686018427387904",
    })
    expect(task).toEqual({ state: "task", taskId: "77" })
    expect(seen[0]?.body).toEqual({
      advertiser_id: "700",
      request_id: "4611686018427387904",
      campaign_id: "11",
      operation_status: "DISABLE",
    })
  })

  test("an empty task id with an ad group error list is a refusal: nothing was created", async () => {
    capturePost("campaign/copy/task/create", {
      task_id: "",
      adgroup_error_list: [{ adgroup_id: "5", error_message: "x" }],
    })
    expect(
      await createTiktokCampaignCopyTask(TOKEN, {
        advertiserId: "700",
        campaignId: "11",
        requestId: "1",
      }),
    ).toEqual({ state: "refused" })
  })

  test("an empty task id with no reason is unknown, never a refusal", async () => {
    capturePost("campaign/copy/task/create", { task_id: "" })
    expect(
      await createTiktokCampaignCopyTask(TOKEN, {
        advertiserId: "700",
        campaignId: "11",
        requestId: "1",
      }),
    ).toEqual({ state: "unknown" })
  })

  test.each([
    [
      { task_status: "SUCCESS", task_result: { campaign_id: "5551" } },
      { state: "succeeded", campaignId: "5551" },
    ],
    [
      { task_status: "SUCCESS", task_result: { campaign_id: null } },
      { state: "failed" },
    ],
    [
      { task_status: "SUCCESS", task_result: { campaign_id: "0" } },
      { state: "failed" },
    ],
    [{ task_status: "FAILURE" }, { state: "failed" }],
    [{ task_status: "RUNNING" }, { state: "running" }],
    [{ task_status: "SOMETHING_NEW" }, { state: "running" }],
  ])("the check answer %j", async (answer, expected) => {
    server.use(http.get(`${BASE}/campaign/copy/task/check/`, () => ok(answer)))
    expect(
      await checkTiktokCampaignCopyTask(TOKEN, {
        advertiserId: "700",
        taskId: "77",
      }),
    ).toEqual(expected)
  })
})
