import { z } from "zod"
import { getJson, postJson } from "../transport"

/**
 * TikTok Marketing API v1.3 calls behind `ads.updateEntity` (budget) and
 * `ads.duplicateEntity` (campaign copy). One call is one request; the caller
 * counts it against the rate limits, never retries a write and decides what a
 * failure means.
 *
 * Verified in a browser on 2026-12-28 against the portal pages (docs only, not
 * checked on a real account):
 * - `POST /campaign/update/` is a PARTIAL update (the page's example sends only
 *   `campaign_name`); `budget` is a float and at least 105% of the current spend
 *   (TikTok enforces it; we keep no local floor):
 *   https://business-api.tiktok.com/portal/docs?id=1739320422086657
 * - `POST /adgroup/budget/update/`: `budget: [{adgroup_id, budget}]` is a
 *   lifetime budget, applied now; `scheduled_budget: [{adgroup_id,
 *   scheduled_budget}]` is a daily (or dynamic daily) budget from 00:00 the next
 *   day in the account's time zone; locked 23:55-00:00; at most 20 each; the
 *   answer's `data` is `{}`:
 *   https://business-api.tiktok.com/portal/docs?id=1739591133130817
 * - `POST /campaign/copy/task/create/`: `advertiser_id`, `campaign_id`,
 *   `request_id` (REQUIRED, "a string representation of a 64-bit integer", the
 *   same id is deduplicated for 10 seconds only), `operation_status` `DISABLE`
 *   (also the default), `deep_copy_mode` default `DEFAULT` (every undeleted ad
 *   group and ad). Allowlist only, 1 QPS / 30 QPM per app. `data.task_id`; a
 *   non-empty `data.adgroup_error_list` (code still 0) means `task_id` is "" and
 *   NOTHING was created. A copy needs at least one ad group with one ad (at most
 *   20 ad groups, 50 ads each); Smart+ is not supported:
 *   https://business-api.tiktok.com/portal/docs?id=1788434394151938
 * - `GET /campaign/copy/task/check/` (`advertiser_id`, `task_id`; 2 QPS / 60
 *   QPM per app; wait about a minute): `data.task_status` `RUNNING` | `SUCCESS` |
 *   `FAILURE`; `data.task_result.campaign_id` is null when the campaign was not
 *   created even on `SUCCESS` (`campaign_error_infos[]` says why).
 *
 * Still to check on a test account: that the answers of the two budget calls
 * are empty on success as the pages say, and what a not-allowlisted app gets
 * (until it is known such an answer is a plain refusal and nothing is
 * remembered).
 */

const idSchema = z.union([z.string(), z.number()]).transform(String)

/** `budget_mode` values (Get campaigns v1.3). */
export const TIKTOK_BUDGET_MODE = {
  daily: "BUDGET_MODE_DAY",
  lifetime: "BUDGET_MODE_TOTAL",
  unlimited: "BUDGET_MODE_INFINITE",
  dynamicDaily: "BUDGET_MODE_DYNAMIC_DAILY_BUDGET",
} as const

export type TiktokBudgetLevel = "campaign" | "adGroup"

/** What a by-id read of a campaign or ad group says about its budget and name. */
export type TiktokBudgetObject = {
  id: string
  name: string | null
  operationStatus: string | null
  budgetMode: string | null
  budget: number | null
  automationType: string | null
  /** Campaigns only: the objective, the copy check reads it. */
  objectiveType: string | null
}

const budgetRowSchema = z.object({
  campaign_id: idSchema.nullish(),
  adgroup_id: idSchema.nullish(),
  campaign_name: z.string().nullish(),
  adgroup_name: z.string().nullish(),
  operation_status: z.string().nullish(),
  budget_mode: z.string().nullish(),
  budget: z.number().nullish(),
  campaign_automation_type: z.string().nullish(),
  objective_type: z.string().nullish(),
})

/**
 * One campaign or ad group by id (`/campaign/get/`, `/adgroup/get/` with the id
 * filter and `STATUS_ALL`): null when TikTok does not list it.
 */
export async function readTiktokBudgetObject(
  accessToken: string,
  input: { advertiserId: string; level: TiktokBudgetLevel; id: string },
): Promise<TiktokBudgetObject | null> {
  const isCampaign = input.level === "campaign"
  const { data } = await getJson({
    endpoint: isCampaign ? "campaign/get" : "adgroup/get",
    accessToken,
    query: {
      advertiser_id: input.advertiserId,
      fields: isCampaign
        ? [
            "campaign_id",
            "campaign_name",
            "operation_status",
            "budget_mode",
            "budget",
            "campaign_automation_type",
            "objective_type",
          ]
        : [
            "adgroup_id",
            "adgroup_name",
            "operation_status",
            "budget_mode",
            "budget",
            "campaign_automation_type",
          ],
      filtering: {
        ...(isCampaign
          ? { campaign_ids: [input.id] }
          : { adgroup_ids: [input.id] }),
        primary_status: "STATUS_ALL",
      },
      page_size: 1,
    },
    dataSchema: z.object({ list: z.array(budgetRowSchema).default([]) }),
  })
  const row = data.list.find(
    (entry) => (isCampaign ? entry.campaign_id : entry.adgroup_id) === input.id,
  )
  return row
    ? {
        id: input.id,
        name: (isCampaign ? row.campaign_name : row.adgroup_name) ?? null,
        operationStatus: row.operation_status ?? null,
        budgetMode: row.budget_mode ?? null,
        budget: row.budget ?? null,
        automationType: row.campaign_automation_type ?? null,
        objectiveType: row.objective_type ?? null,
      }
    : null
}

const emptyAnswer = z.object({}).loose()

/** `POST /campaign/update/` with the budget only. Throws like every write: the caller classifies. */
export async function updateTiktokCampaignBudget(
  accessToken: string,
  input: { advertiserId: string; campaignId: string; budget: number },
): Promise<void> {
  await postJson({
    endpoint: "campaign/update",
    accessToken,
    body: {
      advertiser_id: input.advertiserId,
      campaign_id: input.campaignId,
      budget: input.budget,
    },
    dataSchema: emptyAnswer,
  })
}

/**
 * `POST /adgroup/budget/update/`: a lifetime budget (`budget[]`) applies now, a
 * daily one (`scheduled_budget[]`) is scheduled by TikTok for about 00:00 the
 * next day in the advertiser's time zone.
 */
export async function updateTiktokAdGroupBudget(
  accessToken: string,
  input: {
    advertiserId: string
    adGroupId: string
    period: "daily" | "lifetime"
    budget: number
  },
): Promise<void> {
  const item =
    input.period === "daily"
      ? {
          scheduled_budget: [
            { adgroup_id: input.adGroupId, scheduled_budget: input.budget },
          ],
        }
      : { budget: [{ adgroup_id: input.adGroupId, budget: input.budget }] }
  await postJson({
    endpoint: "adgroup/budget/update",
    accessToken,
    body: { advertiser_id: input.advertiserId, ...item },
    dataSchema: emptyAnswer,
  })
}

/**
 * What the copy task create call answered: a task, a definite refusal (code 0
 * with `adgroup_error_list`: TikTok created NOTHING), or no task id and no
 * reason (unknown: a copy may or may not have been made).
 */
export type TiktokCopyTask =
  | { state: "task"; taskId: string }
  | { state: "refused" }
  | { state: "unknown" }

const copyTaskSchema = z.object({
  task_id: idSchema.nullish(),
  adgroup_error_list: z.array(z.unknown()).nullish(),
})

/**
 * `POST /campaign/copy/task/create/`: ONE campaign, always `DISABLE` (paused),
 * with our own `request_id` (a decimal 64-bit integer; TikTok dedupes the same
 * id for 10 seconds only, so the caller persists it before the send).
 * Allowlist only.
 */
export async function createTiktokCampaignCopyTask(
  accessToken: string,
  input: { advertiserId: string; campaignId: string; requestId: string },
): Promise<TiktokCopyTask> {
  const { data } = await postJson({
    endpoint: "campaign/copy/task/create",
    accessToken,
    body: {
      advertiser_id: input.advertiserId,
      request_id: input.requestId,
      campaign_id: input.campaignId,
      operation_status: "DISABLE",
    },
    dataSchema: copyTaskSchema,
  })
  if (data.task_id) {
    return { state: "task", taskId: data.task_id }
  }
  return (data.adgroup_error_list?.length ?? 0) > 0
    ? { state: "refused" }
    : { state: "unknown" }
}

/** Where a copy task stands: running, done (with the new campaign) or failed (also a `SUCCESS` that created no campaign). */
export type TiktokCopyTaskStatus =
  | { state: "running" }
  | { state: "succeeded"; campaignId: string }
  | { state: "failed" }

const copyCheckSchema = z.object({
  task_status: z.string().nullish(),
  task_result: z.object({ campaign_id: idSchema.nullish() }).nullish(),
})

/** `GET /campaign/copy/task/check/`: an unknown status word is `running`, never a verdict. */
export async function checkTiktokCampaignCopyTask(
  accessToken: string,
  input: { advertiserId: string; taskId: string },
): Promise<TiktokCopyTaskStatus> {
  const { data } = await getJson({
    endpoint: "campaign/copy/task/check",
    accessToken,
    query: { advertiser_id: input.advertiserId, task_id: input.taskId },
    dataSchema: copyCheckSchema,
  })
  const campaignId = data.task_result?.campaign_id ?? null
  switch (data.task_status) {
    case "SUCCESS":
      return campaignId && campaignId !== "0"
        ? { state: "succeeded", campaignId }
        : { state: "failed" }
    case "FAILURE":
      return { state: "failed" }
    default:
      return { state: "running" }
  }
}
