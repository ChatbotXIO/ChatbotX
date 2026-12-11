import {
  socialPostPlanItemStatuses,
  socialPostPlanStatuses,
} from "@chatbotx.io/database/partials"
import { zodBigintIdAsString } from "@chatbotx.io/utils"
import { isRealCalendarDate } from "@chatbotx.io/utils/datetime"
import { postIdeaSchema } from "@chatbotx.io/utils/post-idea"
import { postLanguageField } from "@chatbotx.io/utils/post-language"
import { postPlanFormats } from "@chatbotx.io/utils/post-plan-format"
import {
  PLAN_DAYS,
  PLAN_MAX_POSTS_PER_WEEK,
  PLAN_MIN_POSTS_PER_WEEK,
  PLAN_SHORTFALL_REASONS,
} from "@chatbotx.io/utils/posting-slots"
import { z } from "zod"
import {
  checkModelChoice,
  destinationsField,
  MAX_KEY_LENGTH,
  studioModelFields,
} from "./common"

const DEFAULT_PLAN_PAGE = 20
const MAX_PLAN_PAGE = 50

const planIdField = zodBigintIdAsString().describe(
  "The plan id returned by `createPlan`.",
)

export const createPlanFields = z.strictObject({
  ...studioModelFields,
  language: postLanguageField,
  days: z
    .literal(PLAN_DAYS)
    .default(30)
    .describe("How many days the plan covers: 7 or 30. Default 30."),
  destinations: destinationsField,
  postsPerWeek: z
    .number()
    .int()
    .min(PLAN_MIN_POSTS_PER_WEEK)
    .max(PLAN_MAX_POSTS_PER_WEEK)
    .default(3)
    .describe(
      "How many posts a week, 1 to 7. Default 3. At most one post a day; a page whose posting schedule has fewer free days gets fewer: see `plannedCount` and `shortfallReason` of the plan.",
    ),
  startDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .refine(isRealCalendarDate, {
      message: "Send a day that exists, `YYYY-MM-DD`.",
    })
    .optional()
    .describe(
      "The first day of the plan, `YYYY-MM-DD` in the first destination's time zone, counted in. Omit it to start now, so today's remaining posting times are used. A day that is already over answers 422 `planStartInPast`; a day that does not exist (`2026-02-31`) or is more than a year ahead answers 422.",
    ),
})

export const createPlanRequest = createPlanFields.superRefine(checkModelChoice)

export const planIdFields = z.strictObject({ id: planIdField })

export const planItemIdFields = z.strictObject({
  id: planIdField,
  itemId: zodBigintIdAsString().describe(
    "The line id from `getPlan` `items[].id`.",
  ),
})

export const replacePlanItemFields = z.strictObject({
  ...studioModelFields,
  ...planItemIdFields.shape,
})

export const replacePlanItemRequest =
  replacePlanItemFields.superRefine(checkModelChoice)

export const planItemResource = z.object({
  date: z
    .string()
    .describe("Local date `YYYY-MM-DD` in the plan's `timezone`."),
  errorCode: z
    .string()
    .nullable()
    .describe("Why the draft could not be written, when `status` is `failed`."),
  format: z
    .enum(postPlanFormats.options)
    .describe("What the post is made of: `image`, `carousel` or `video`."),
  id: z.string(),
  idea: postIdeaSchema.describe(
    "The idea, as `suggestIdeas` returns one. `needsInput` is a fact the seller still has to give.",
  ),
  socialPostId: z
    .string()
    .nullable()
    .describe(
      "The draft written for this line; null until `drafted`, and null again if that draft was deleted.",
    ),
  status: z
    .enum(socialPostPlanItemStatuses.options)
    .describe(
      "`planned`: waits for a draft. `skipped`: left out. `drafting`: a worker is writing it. `drafted`: the draft exists (`socialPostId`). `failed`: it could not be written.",
    ),
  time: z
    .string()
    .describe("Wall-clock time `HH:mm` in the plan's `timezone`."),
})

export const planResource = z.object({
  createdAt: z.string().describe("ISO 8601 instant."),
  days: z.number().int(),
  draftingLeaseExpiresAt: z
    .string()
    .nullable()
    .describe(
      "While `status` is `drafting`: when the worker's hold on the plan runs out (ISO 8601). Past it the plan is `stalled`. Null otherwise.",
    ),
  destinationIds: z
    .array(z.string())
    .describe(
      "Where the posts go. The first one's posting schedule and page profile shaped the plan.",
    ),
  id: z.string(),
  language: z
    .string()
    .nullable()
    .describe(
      "The language the plan's posts are written in (a BCP-47 code, carried onto each draft), or null for the page's.",
    ),
  items: z
    .array(planItemResource)
    .describe("One line per planned post, in date order."),
  plannedCount: z
    .number()
    .int()
    .describe(
      'How many lines the plan holds: the number the "write drafts" button shows. Can be below `requestedCount`.',
    ),
  postsPerWeek: z.number().int(),
  requestedCount: z
    .number()
    .int()
    .describe("How many posts `days` and `postsPerWeek` asked for."),
  shortfallReason: z
    .enum(PLAN_SHORTFALL_REASONS)
    .nullable()
    .describe(
      "Set when `plannedCount` is below `requestedCount`: `fewFreeDays` means the page's posting times and the posts already queued leave fewer free days than asked for (add posting times with `updatePostingSlots`, or ask for fewer posts a week). Null otherwise.",
    ),
  status: z
    .enum(socialPostPlanStatuses.options)
    .describe(
      "`ready`: lines can be changed. `drafting`: drafts are being written. `done`: every line is settled (a `planned` line, such as a replaced failed one, can start again).",
    ),
  stalled: z
    .boolean()
    .describe(
      "True while `status` is `drafting` but the worker writing the drafts stopped renewing its hold: nothing is being written. Call `startPlanDrafts` again (it releases the stalled plan).",
    ),
  timezone: z
    .string()
    .describe("The time zone of every line's `date` and `time`."),
  updatedAt: z.string().describe("ISO 8601 instant."),
})

export const listPlansFields = z.strictObject({
  cursor: z
    .string()
    .trim()
    .min(1)
    .max(MAX_KEY_LENGTH)
    .optional()
    .describe("The `nextCursor` of the previous page; omit for the first."),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(MAX_PLAN_PAGE)
    .default(DEFAULT_PLAN_PAGE)
    .describe(
      `How many plans, newest first. Default ${DEFAULT_PLAN_PAGE}, at most ${MAX_PLAN_PAGE}.`,
    ),
})

export const listPlansResource = z.object({
  nextCursor: z
    .string()
    .nullable()
    .describe("Send it as `cursor` for the next page; null on the last page."),
  plans: z
    .array(
      planResource.omit({
        items: true,
        plannedCount: true,
        requestedCount: true,
        shortfallReason: true,
      }),
    )
    .describe("Plans without their lines; read one with `getPlan`."),
})

export const createPlanResource = z.object({
  needsBusinessDescription: z
    .boolean()
    .describe(
      "True when the page has nothing to build ideas from: ask the seller what they sell and call `suggestIdeas` with `from.text`, or update the page profile. No model was called and `plan` is null.",
    ),
  plan: planResource.nullable(),
})
