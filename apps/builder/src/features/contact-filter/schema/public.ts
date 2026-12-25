import {
  contactActivityAdProviders,
  contactActivityTextReferenceTypes,
  formFieldTypes,
  MAX_CLICKED_AD_INBOX_IDS,
} from "@chatbotx.io/database/partials"
import { channelTypes } from "@chatbotx.io/utils/channel"
import { MAX_EXACT_MATCH_LIST_VALUES } from "@chatbotx.io/utils/contact-filter-value-format"
import { contactIdentifierNormalizations } from "@chatbotx.io/utils/contact-identifier"
import { z } from "zod"
import { CONTACT_FILTER_SURFACES } from "./definitions"

export const listContactFilterFieldsPublicRequest = z.object({
  surface: z
    .enum(CONTACT_FILTER_SURFACES)
    .optional()
    .describe(
      "Where the filter will be used. `contacts` (default) = contacts, conversations and broadcast audiences; `flowCondition` = the flow Condition step, which also accepts runtime-only fields such as `isWithinWorkingHours`.",
    ),
})

const contactFilterFieldValueSourcePublicResource = z.object({
  operation: z
    .string()
    .optional()
    .describe(
      "Public operation that lists the selectable values (e.g. `flows.list`); absent for free-form fields. `Executed Step` takes `flowId:nodeId` — get node ids from `flows.listNodes`.",
    ),
  operationInput: z
    .object({
      referenceType: contactActivityTextReferenceTypes
        .optional()
        .describe("Text reference type to list: `webPage` or `webParam`."),
    })
    .optional()
    .describe(
      'Parameters to send to `operation` to list this field\'s values, when it serves several fields (e.g. `{ referenceType: "webPage" }` for `conversations.listWebsiteSources`).',
    ),
  scope: z
    .string()
    .optional()
    .describe("API token scope that `operation` requires."),
  fixedValues: z
    .array(z.string())
    .describe(
      "Values accepted without being listed by `operation`, e.g. `noTopic` for emails sent without a topic.",
    ),
  valueFormat: z
    .enum(["id", "flowId:nodeId", "fixed", "text", "datetime"])
    .describe(
      "Shape of a condition value: a bigint id, a `flowId:nodeId` pair, one of `fixedValues` (`fixed`), free text, or a date/time.",
    ),
  trackingStartedAt: z
    .string()
    .optional()
    .describe(
      "ISO time activity recording began. There is no backfill, so negative and empty operators mean 'since tracking began'. Omitted for fields that have no tracking date: they match what was recorded, with no back-fill.",
    ),
})

const contactFilterFieldIdentifierPublicResource = z.object({
  channel: channelTypes.describe(
    "Channel whose contacts this id belongs to. Only that channel's inboxes are matched.",
  ),
  normalization: contactIdentifierNormalizations.describe(
    "How a value is normalized before matching: `digitsOnly` keeps the digits (`+84 912-345-678` matches `84912345678`), `lowercase` lowercases, `asSent` compares the trimmed value as is. Matching is exact and case-sensitive after that.",
  ),
  maxListValues: z
    .literal(MAX_EXACT_MATCH_LIST_VALUES)
    .describe(
      "Most values an `in`/`notIn` condition accepts (also on `contacts.search`). Duplicates are accepted and ignored. Send long lists through `contacts.search` (POST body) instead of the `contacts.list` query string.",
    ),
  matches: z
    .literal("current")
    .describe(
      "Only a contact's current id matches; an id the contact has since rotated away from does not.",
    ),
  example: z.string().describe("A sample value."),
})

const contactFilterFieldPublicResource = z.object({
  field: z.string(),
  schemaKind: z.enum([
    "boolean",
    "text",
    "multiSelect",
    "select",
    "datetime",
    "number",
  ]),
  optionSource: z.string(),
  operators: z.array(z.string()),
  valueShapes: z
    .record(z.string(), z.enum(["scalar", "list", "none"]))
    .optional()
    .describe(
      "Present on `contactId` and the channel id fields: the value each operator takes. `scalar` = one string, `list` = a non-empty array of strings, `none` = omit `value`. On the channel id fields, the negative operators (`ne`, `notIn`, `isEmpty`) also match contacts that have no id on that channel.",
    ),
  identifier: contactFilterFieldIdentifierPublicResource
    .optional()
    .describe(
      "Present on the channel id fields (WhatsApp ID, BSUID, PSID, ...).",
    ),
  adClick: z
    .object({
      networks: z
        .array(contactActivityAdProviders)
        .describe("Accepted `adClick.network` values."),
      maxInboxIds: z
        .number()
        .int()
        .describe(`Most \`adClick.inboxIds\` (${MAX_CLICKED_AD_INBOX_IDS}).`),
    })
    .optional()
    .describe(
      "Present on `clickedAd` (not on the flow Condition step): instead of `value`, send operator `in` with an exact `adClick` selector `{ network, adKey, adKeys?, from, to, channel?, inboxIds? }`. It matches contacts with ONE ad click that meets every part: the network, the ad key as `ads.getAttributedAds` returns it (the ad id, or `adGroupId~adId` for Google; `null` = clicks whose ad is unknown; with `adKeys` it is the ad's own key), optionally `adKeys` (at most 100, any of them matches: a row's `clickedAdKeys` from `ads.getAttributedAds`, set for a TikTok Upgraded Smart+ ad whose clicks carry its creative ids), `from` (inclusive) to `to` (exclusive), and the channel and inboxes when given. Clicks are known from when ad tracking began.",
    ),
  valueSource: contactFilterFieldValueSourcePublicResource
    .optional()
    .describe(
      "Where to get this field's values and how far back its data goes. Present on the activity-backed fields (Executed Flow/Step, Keywords Received, Sent message, Last Delivered, Completed WhatsApp Flows, Email Sent/Delivered/Opened/Clicked).",
    ),
})
export type ContactFilterFieldPublicResource = z.infer<
  typeof contactFilterFieldPublicResource
>

const contactFilterCustomFieldPublicResource = z.object({
  id: z.string(),
  name: z.string(),
  type: z.string(),
  valueType: formFieldTypes.describe(
    "Value type to put in a `contactFilter` condition's `valueType` for this field.",
  ),
})

const contactFilterTagPublicResource = z.object({
  id: z.string(),
  name: z.string(),
})

const contactFilterPipelineItemsPublicResource = z.object({
  pipelines: z
    .array(
      z.object({
        id: z.string().describe("Value for a condition's `pipelineId`."),
        name: z.string(),
        stages: z.array(
          z.object({
            id: z.string().describe("Value for a `stage` condition."),
            name: z.string(),
          }),
        ),
      }),
    )
    .describe("Pipelines a `pipelineItem` condition can target, with stages."),
  attributes: z
    .array(
      z.object({
        attribute: z.enum(["exists", "status", "stage", "priority"]),
        operators: z.array(z.string()),
        pipelineIdRequired: z
          .boolean()
          .describe("`stage` needs a `pipelineId`; the others accept `null`."),
        valueShape: z
          .enum(["single", "list"])
          .describe("`value` is one string or a non-empty array of strings."),
        values: z
          .array(z.string())
          .describe("Accepted values; empty for `stage` (use the stage ids)."),
      }),
    )
    .describe(
      "Shapes of `field: pipelineItem` conditions, `{ field, attribute, pipelineId, operator, value }`. Negative operators (`isEmpty`, `notIn`) also match contacts without any item.",
    ),
})

export const listContactFilterFieldsPublicResponse = z.object({
  staticFields: z.array(contactFilterFieldPublicResource),
  customFields: z.array(contactFilterCustomFieldPublicResource),
  botFields: z.array(contactFilterCustomFieldPublicResource),
  tags: z.array(contactFilterTagPublicResource),
  pipelineItems: contactFilterPipelineItemsPublicResource,
})
export type ListContactFilterFieldsPublicResponse = z.infer<
  typeof listContactFilterFieldsPublicResponse
>
