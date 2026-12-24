import {
  type FormFieldType,
  formFieldTypes,
  type OperatorType,
} from "@chatbotx.io/database/partials"
import { z } from "zod"
import { booleanOperators } from "./boolean-filter"
import {
  type BotFieldCondition,
  botFieldConditionSchema,
} from "./bot-field-filter"
import {
  type CouponTopicCondition,
  couponTopicConditionSchema,
} from "./coupon-topic-filter"
import {
  type CtwaRetargetCondition,
  ctwaRetargetConditionSchema,
} from "./ctwa-retarget-filter"
import {
  type CustomFieldCondition,
  customFieldConditionSchema,
} from "./custom-field-filter"
import { datetimeOperators } from "./datetime-filter"
import {
  contactFilterConditionSchemas,
  flowConditionFilterConditionSchemas,
} from "./definitions"
import {
  type LeaderboardScoreCondition,
  leaderboardScoreConditionSchema,
} from "./leaderboard-score-filter"
import { multiSelectOperators } from "./multi-select-filter"
import { numberOperators } from "./number"
import {
  type PipelineItemCondition,
  pipelineItemConditionSchema,
} from "./pipeline-item-filter"
import { selectOperators } from "./select-filter"
import { textOperators } from "./text-filter"

export {
  type BotFieldCondition,
  botFieldConditionSchema,
} from "./bot-field-filter"
export {
  type CouponTopicCondition,
  couponTopicConditionSchema,
} from "./coupon-topic-filter"
export {
  type CtwaRetargetChannel,
  type CtwaRetargetCondition,
  type CtwaRetargetSegment,
  ctwaRetargetChannelSchema,
  ctwaRetargetConditionSchema,
  ctwaRetargetSegments,
} from "./ctwa-retarget-filter"
export {
  type CustomFieldCondition,
  convertCustomFieldTypeToConditionType,
  customFieldConditionSchema,
} from "./custom-field-filter"
export {
  CONTACT_FILTER_FIELD_DEFINITIONS,
  CONTACT_FILTER_SURFACES,
  type ContactFilterFieldDefinition,
  type ContactFilterOptionSource,
  type ContactFilterSchemaKind,
  type ContactFilterSurface,
  contactFilterConditionSchemas,
  flowConditionFilterConditionSchemas,
  isFieldOnSurface,
} from "./definitions"
export {
  type LeaderboardScoreCondition,
  leaderboardScoreConditionSchema,
} from "./leaderboard-score-filter"

export {
  PIPELINE_ITEM_EXISTS_OPERATORS,
  PIPELINE_ITEM_MEMBERSHIP_OPERATORS,
  type PipelineItemCondition,
  pipelineItemConditionSchema,
} from "./pipeline-item-filter"

export const mappingConditions: Record<FormFieldType, OperatorType[]> = {
  [formFieldTypes.enum.multiSelect]: multiSelectOperators,
  [formFieldTypes.enum.select]: selectOperators,
  [formFieldTypes.enum.text]: textOperators,
  [formFieldTypes.enum.boolean]: booleanOperators,
  [formFieldTypes.enum.datetime]: datetimeOperators,
  [formFieldTypes.enum.number]: numberOperators,
}

export type ContactFilterCondition =
  | z.infer<(typeof contactFilterConditionSchemas)[number]>
  | CustomFieldCondition
  | BotFieldCondition
  | CouponTopicCondition
  | LeaderboardScoreCondition
  | PipelineItemCondition
  | CtwaRetargetCondition

const dynamicConditionSchemas = [
  customFieldConditionSchema,
  botFieldConditionSchema,
  couponTopicConditionSchema,
  leaderboardScoreConditionSchema,
  pipelineItemConditionSchema,
  ctwaRetargetConditionSchema,
] as const

// Static fields are a discriminated union on `field`; dynamic custom fields and
// coupon-topic fields each go through their own single-branch schema (`field`
// literal "customField" / "couponTopic" + a runtime id). The trailing cast keeps
// `z.infer` aligned with the value the resolver derives — without it, Zod v4
// widens the dynamic-array discriminated union output to `unknown`, diverging
// from react-hook-form's inferred field type.
const buildConditionSchema = (
  staticSchemas: typeof contactFilterConditionSchemas,
) =>
  z.union([
    z.discriminatedUnion(
      "field",
      // Zod v4 narrows discriminatedUnion options tighter than inferred schema tuples.
      // @ts-expect-error Expected readonly [$ZodTypeDiscriminable, ...]; runtime union is correct.
      staticSchemas,
    ),
    ...dynamicConditionSchemas,
  ]) as unknown as z.ZodType<ContactFilterCondition>

const CRITERIA_OPERATOR_DESCRIPTION =
  "How conditions combine: `and` = contact must match all, `or` = any."
const CRITERIA_CONDITIONS_DESCRIPTION =
  "Conditions to combine. Each has `field`, `operator` and usually `value`; dynamic fields use `field: customField|botField|couponTopic|leaderboardScore|pipelineItem` with their id (`pipelineItem` also takes `attribute` and `pipelineId`; `clickedAd` takes an exact `adClick` selector instead of `value`). See `contacts.listFilterFields`."
const CRITERIA_TIMEZONE_DESCRIPTION =
  "IANA timezone (e.g. `Asia/Ho_Chi_Minh`) used to interpret date/datetime values without an offset. Defaults to UTC."

const buildCriteriaSchema = (
  conditionSchema: z.ZodType<ContactFilterCondition>,
) =>
  z.object({
    operator: z.enum(["and", "or"]).describe(CRITERIA_OPERATOR_DESCRIPTION),
    conditions: z
      .array(conditionSchema)
      .describe(CRITERIA_CONDITIONS_DESCRIPTION),
    /**
     * IANA timezone (the browser's local zone, captured at build/save time) used
     * to interpret naive date/datetime condition values. The backend defaults to
     * UTC when this is absent or unrecognized.
     */
    timezone: z
      .string()
      .max(64)
      .optional()
      .describe(CRITERIA_TIMEZONE_DESCRIPTION),
  })

/** One validated condition row (matches `conditions` elements in {@link contactFilterCriteriaSchema}). */
export const singleContactFilterConditionSchema = buildConditionSchema(
  contactFilterConditionSchemas,
)

/**
 * Superset accepted by the flow Condition step only: also allows fields limited
 * to the `flowCondition` surface (e.g. `isWithinWorkingHours`).
 */
export const singleFlowConditionFilterConditionSchema = buildConditionSchema(
  flowConditionFilterConditionSchemas,
)

export const contactFilterCriteriaSchema = buildCriteriaSchema(
  singleContactFilterConditionSchema,
)

export const flowConditionFilterCriteriaSchema = buildCriteriaSchema(
  singleFlowConditionFilterConditionSchema,
)

export type ContactFilterCriteria = z.infer<typeof contactFilterCriteriaSchema>

export const contactFilterRequest = z.object({
  contactFilter: contactFilterCriteriaSchema,
})
export type ContactFilterRequest = z.infer<typeof contactFilterRequest>
