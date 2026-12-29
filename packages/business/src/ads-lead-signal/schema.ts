import {
  adsLeadSignalReasons,
  adsLeadSignalStages,
  adsLeadSignalStates,
} from "@chatbotx.io/database/partials"
import { isBigintId } from "@chatbotx.io/utils/bigint-id"
import { z } from "zod"

const stageSchema = z
  .enum(adsLeadSignalStages)
  .describe(
    "The step of the lead's journey the network is told about: `qualified` or `converted` (`new` is for networks that take the raw lead).",
  )

const signalIdSchema = z
  .string()
  .refine(isBigintId, "Not a signal id")
  .describe("The id of the signal.")

export const leadSignalSchema = z.object({
  id: z.string(),
  leadId: z.string(),
  network: z.string(),
  adAccountId: z.string(),
  stage: stageSchema,
  state: z
    .enum(adsLeadSignalStates)
    .describe(
      "`pending` waits out the 60 second undo hold; `claimed` is being tried (or waiting to try again); `handedOff` is with the network's sender; `sent` is done; `failed` needs a fix then `ads.retryLeadSignal`; `skipped` will never be sent; `expired` was too old for the network; `cancelled` was undone by a status change.",
    ),
  reason: z
    .enum(adsLeadSignalReasons)
    .nullable()
    .describe("Why it is waiting, skipped or failed, as a plain category."),
  eventTime: z.coerce.date().describe("When the stage happened; frozen."),
  value: z
    .string()
    .nullable()
    .describe("The lead's value at that time; frozen."),
  currency: z.string().nullable(),
  sentAt: z.coerce.date().nullable(),
  attempts: z.number().int(),
  createdAt: z.coerce.date(),
})

export const listLeadSignalsInputSchema = z.object({
  leadId: signalIdSchema
    .optional()
    .describe(
      "Only the signals of this lead; also returns how its ad account is set up.",
    ),
  state: z
    .enum(adsLeadSignalStates)
    .optional()
    .describe("Only the signals in this state."),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(100)
    .default(50)
    .describe("How many signals to return (1 to 100)."),
  cursor: z
    .string()
    .optional()
    .describe("The `nextCursor` of the page before, to read the next page."),
})

const networkNeedsSchema = z.enum(["crmDataset", "leadManagementScope"])

const availabilitySchema = z.discriminatedUnion("available", [
  z.object({ available: z.literal(true) }),
  z.object({
    available: z.literal(false),
    needs: networkNeedsSchema.describe(
      "What is missing: `crmDataset` (the Meta dataset that takes CRM events) or `leadManagementScope` (the TikTok Lead Management permission).",
    ),
  }),
])

export const listLeadSignalsOutputSchema = z.object({
  items: z.array(leadSignalSchema),
  nextCursor: z.string().nullable(),
  setup: z
    .object({
      network: z.string(),
      availability: availabilitySchema,
      configuredStages: z.array(stageSchema),
    })
    .nullable()
    .describe(
      "With `leadId`: whether the lead's ad account reports stages (null for a conversation lead, whose conversions go through Conversions, and for a lead with no network).",
    ),
})

export const retryLeadSignalInputSchema = z.object({ signalId: signalIdSchema })

export const retryLeadSignalOutputSchema = z.object({
  signalId: z.string(),
  state: z.enum(adsLeadSignalStates),
})

const conversionActionSchema = z.object({
  id: z.string(),
  name: z.string(),
  category: z.string().nullable(),
})

const stageChoiceSchema = z.object({
  conversionActionId: z
    .string()
    .min(1)
    .describe("A conversion action of the account (see `conversionActions`)."),
})

export const leadSignalDestinationSchema = z.object({
  network: z.string(),
  adAccountId: z
    .string()
    .nullable()
    .describe("The ad account; null for a network that cannot be set up yet."),
  adAccountName: z.string().nullable(),
  availability: availabilitySchema,
  supportedStages: z.array(stageSchema),
  stages: z
    .partialRecord(
      stageSchema,
      z.object({
        conversionActionId: z.string(),
        conversionActionName: z.string().nullable(),
      }),
    )
    .describe("The stages sent and where."),
  needsSaveAgain: z
    .boolean()
    .describe(
      "The connected Google Ads account changed since this was saved: signals are refused until it is saved again.",
    ),
  conversionActions: z
    .array(conversionActionSchema)
    .describe("The actions that can receive conversions."),
})

export const listLeadSignalDestinationsOutputSchema = z.object({
  destinations: z.array(leadSignalDestinationSchema),
})

const networkInputSchema = z
  .string()
  .min(1)
  .max(40)
  .describe(
    "The network: `google` today (`meta` and `tiktok` are refused until they can send).",
  )

const adAccountIdInputSchema = z
  .string()
  .min(1)
  .max(100)
  .describe(
    "The ad account (for Google Ads, the connected customer id from `ads.listLeadSignalDestinations`).",
  )

export const setLeadSignalDestinationInputSchema = z.object({
  network: networkInputSchema,
  adAccountId: adAccountIdInputSchema,
  stages: z
    .object({
      new: stageChoiceSchema.nullish(),
      qualified: stageChoiceSchema.nullish(),
      converted: stageChoiceSchema.nullish(),
    })
    .describe(
      "The stages to send, each with its action; a stage that is null or missing is not sent. It replaces what was saved. Signals still waiting for a stage that was removed are taken back.",
    ),
})

export const testLeadSignalDestinationInputSchema = z.object({
  network: networkInputSchema,
  adAccountId: adAccountIdInputSchema,
  stage: stageSchema,
  clickId: z
    .string()
    .min(10)
    .max(512)
    .optional()
    .describe(
      "A click id to check the action with; by default the click of the latest lead of the account.",
    ),
})

export const testLeadSignalDestinationOutputSchema = z.discriminatedUnion(
  "ok",
  [
    z.object({ ok: z.literal(true) }),
    z.object({
      ok: z.literal(false),
      code: z.enum([
        "accountNotReady",
        "needsReauth",
        "legacyUploadNotAllowed",
        "consentInvalid",
        "rejected",
      ]),
    }),
  ],
)
