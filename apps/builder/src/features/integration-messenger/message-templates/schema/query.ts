import {
  contentSetCoverageFilterSchema,
  contentSetCoverageSchema,
  contentSetSchema,
  messengerTemplateStatusSchema,
} from "@chatbotx.io/database/partials"
import { zodBigintAsString } from "@chatbotx.io/utils"
import {
  createSearchParamsCache,
  parseAsInteger,
  parseAsString,
  parseAsStringLiteral,
} from "nuqs/server"
import z from "zod"
import { templateParametersField } from "@/lib/public-api/template-parameters"
import { integrationMessengerResource } from "../../schema/resource"
import { messengerMessageTemplateResource } from "./resource"

export const listMessengerMessageTemplatesRequest = z.object({
  workspaceId: zodBigintAsString(),
  inboxId: zodBigintAsString()
    .optional()
    .describe(
      "Restrict to templates of the Messenger Page connected to this inbox. Get it from `inboxes.list`.",
    ),
  integrationMessengerId: zodBigintAsString()
    .optional()
    .describe(
      "Restrict to templates of this Messenger channel. Get it from `messengerChannels.list`.",
    ),
  status: messengerTemplateStatusSchema
    .optional()
    .describe("Restrict to templates with this approval status."),
  page: z.coerce.number().int().positive().optional(),
  perPage: z.coerce.number().int().positive().optional(),
  name: z.string().optional(),
})
export type ListMessengerMessageTemplatesRequest = z.infer<
  typeof listMessengerMessageTemplatesRequest
>

export const listMessengerMessageTemplatesResponse = z.array(
  messengerMessageTemplateResource.extend({
    integrationMessenger: integrationMessengerResource,
  }),
)
export type ListMessengerMessageTemplatesResponse = z.infer<
  typeof listMessengerMessageTemplatesResponse
>

/** The two sub-tabs of the Message templates tab; the active one is in the URL. */
export const messageTemplatesSubTabs = ["templates", "content-sets"] as const
export type MessageTemplatesSubTab = (typeof messageTemplatesSubTabs)[number]

export const listMessengerMessageTemplatesSearchParamsCache =
  createSearchParamsCache({
    tab: parseAsStringLiteral(messageTemplatesSubTabs).withDefault("templates"),
    page: parseAsInteger.withDefault(1),
    perPage: parseAsInteger.withDefault(10),
    name: parseAsString.withDefault(""),
  })

export const messengerTemplateContentSetsGroupRequest = z.object({
  workspaceId: zodBigintAsString(),
  id: zodBigintAsString().describe(
    "Template id. Get it from `messengerTemplates.list`.",
  ),
})

export const messengerTemplateContentSetsGroupResponse = z.object({
  template: z.object({
    id: z.string().describe("The template asked for."),
    name: z.string(),
    language: z.string(),
  }),
  parameters: templateParametersField.describe(
    "The fields to fill: the keys of a set's `params` and of `messengerTemplates.upsertContentSet`.",
  ),
  copies: z
    .array(
      z.object({
        templateId: z
          .string()
          .describe(
            "Use it as the `templateId` of `targets` in `messengerTemplates.upsertContentSet` and `messengerTemplates.deleteContentSet`.",
          ),
        integrationMessengerId: z
          .string()
          .describe("The Messenger channel (Page)."),
        pageName: z.string().describe("The Page's name."),
        status: z
          .string()
          .describe(
            "Meta's review status of this copy (`APPROVED`, `PENDING`, ...).",
          ),
        contentSets: z
          .array(contentSetSchema)
          .describe("The sets saved on this copy, empty when none."),
        compatible: z
          .boolean()
          .describe(
            "True when this copy has exactly the same fields, so it can share the sets.",
          ),
      }),
    )
    .describe(
      "Every Page's copy of this template (same name and language), this one included. A copy in another language is a different template and is not listed.",
    ),
  sets: z
    .array(
      z.object({
        name: z.string(),
        pageCount: z
          .number()
          .int()
          .describe("Compatible Pages that have a set of this name."),
      }),
    )
    .describe("The set names on the compatible copies, with their coverage."),
})
export type MessengerTemplateContentSetsGroupResponse = z.infer<
  typeof messengerTemplateContentSetsGroupResponse
>

export const messengerTemplateContentSetsOverviewRequest = z.object({
  workspaceId: zodBigintAsString(),
  integrationMessengerId: zodBigintAsString().describe(
    "The Messenger channel (Page) whose templates are listed. Get it from `messengerChannels.list`.",
  ),
  search: z
    .string()
    .optional()
    .describe("Only templates whose name or message text contains this."),
  filter: contentSetCoverageFilterSchema
    .optional()
    .describe(
      "`none`, `partial` or `full`: only templates whose Pages have no, some or all a content set. Default `all`.",
    ),
  page: z.coerce
    .number()
    .int()
    .positive()
    .optional()
    .describe("Page number, from 1."),
  perPage: z.coerce
    .number()
    .int()
    .positive()
    .max(50)
    .optional()
    .describe("Templates per page, at most 50. Default 10."),
})

export const messengerTemplateContentSetsOverviewResponse = z.object({
  rows: z.array(
    z.object({
      templateId: z.string(),
      name: z.string(),
      language: z.string(),
      status: z.string(),
      parameterFormat: z.string(),
      components: z.any(),
      parameters: templateParametersField,
      pageCount: z
        .number()
        .int()
        .describe("Pages whose copy has exactly this template's fields."),
      filledCount: z
        .number()
        .int()
        .describe("Of those Pages, how many have at least one set."),
      coverage: contentSetCoverageSchema.describe(
        "`none`, `partial` or `full`: whether none, some or all of those Pages have a set.",
      ),
      setNames: z.array(z.string()),
      hasMixedValues: z.boolean(),
      hasOtherVersions: z.boolean(),
    }),
  ),
  pageCount: z.number().int().describe("Pages of results."),
  counts: z
    .record(contentSetCoverageFilterSchema, z.number().int())
    .describe(
      "Templates per filter over the whole channel, ignoring `search` and `page`.",
    ),
})
export type MessengerTemplateContentSetsOverviewResponse = z.infer<
  typeof messengerTemplateContentSetsOverviewResponse
>
export type MessengerTemplateContentSetsOverviewRowResource =
  MessengerTemplateContentSetsOverviewResponse["rows"][number]
