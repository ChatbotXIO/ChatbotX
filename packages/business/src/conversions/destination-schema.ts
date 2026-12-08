import { conversionPlatforms } from "@chatbotx.io/database/partials"
import { metaCapiChannelSchema } from "@chatbotx.io/utils/meta-capi"
import { z } from "zod"
import {
  conversionClassificationSchema,
  conversionSetupFixActionSchema,
  conversionSetupReasonCodeSchema,
  conversionSetupStepKeySchema,
  conversionSetupStepStatusSchema,
} from "./setup-state"

const metaSetupSchema = z.object({
  classification: conversionClassificationSchema,
  stage: conversionSetupStepKeySchema
    .nullable()
    .describe("The first required step that is not done, or null."),
  steps: z.array(
    z.object({
      key: conversionSetupStepKeySchema,
      status: conversionSetupStepStatusSchema,
      required: z.boolean(),
      reasonCode: conversionSetupReasonCodeSchema.nullable(),
      /** Machine-readable facts behind the reason (counts, a stable failure code); the UI words them. */
      detail: z.record(z.string(), z.union([z.string(), z.number(), z.null()])),
      fixAction: conversionSetupFixActionSchema.nullable(),
      /** When the stored state was last checked against Meta, where there is such a time. */
      checkedAt: z.date().nullable(),
    }),
  ),
})

const googleSetupStepKeySchema = z.enum([
  "connect",
  "conversionAccount",
  "customerDataTerms",
])

/** Google Ads' setup is a read-only list: there is no fix action, Google settings own the editor. */
const googleSetupSchema = z.object({
  classification: conversionClassificationSchema,
  stage: googleSetupStepKeySchema.nullable(),
  steps: z.array(
    z.object({
      key: googleSetupStepKeySchema,
      status: z.enum(["done", "actionNeeded"]),
      /** `needsReauth`, `setupIncomplete` or the stored setup error code. */
      reasonCode: z.string().nullable(),
    }),
  ),
})

/**
 * How a destination sends. The stored methods (`facebookLogin`, `customDataset`)
 * say how the dedicated token was connected; `dedicatedToken` is a token connected
 * before that was recorded; `channelLogin` is the channel's own login.
 */
export const conversionConnectionMethodSchema = z.enum([
  "facebookLogin",
  "customDataset",
  "dedicatedToken",
  "channelLogin",
])

/** Facts of one destination's settings; read for a single destination, null on a list page. */
export const conversionDestinationDetailsSchema = z.object({
  datasetId: z.string().nullable(),
  connectionMethod: conversionConnectionMethodSchema
    .nullable()
    .describe(
      "`facebookLogin`: a token from the Facebook login. `customDataset`: a dataset ID and access token you provided. `dedicatedToken`: a token saved for Conversions before the method was recorded. `channelLogin`: the channel's own login. Null while not connected.",
    ),
  settingsUpdatedAt: z.date().nullable(),
  lastEditor: z
    .discriminatedUnion("kind", [
      z.object({ kind: z.literal("member"), name: z.string() }),
      z.object({ kind: z.literal("api") }),
    ])
    .nullable()
    .describe(
      "Who last changed the settings: a member, or `api` for a change made with an API token. Null when never changed or the member is gone.",
    ),
  testModeOn: z.boolean(),
})

/**
 * Details as the signed-in builder reads them: the same facts plus the Page-wide
 * test code, which only a member who may edit it (super admin) receives. It is
 * never part of the public API output.
 */
export const conversionDestinationDetailsWithTestCodeSchema =
  conversionDestinationDetailsSchema.extend({
    testEventCode: z
      .string()
      .nullable()
      .optional()
      .describe(
        "The Page-wide test code while test mode is on, else null. Present only for a member who may edit it.",
      ),
  })
export type ConversionDestinationDetails = z.infer<
  typeof conversionDestinationDetailsSchema
>

/** One destination as a list page or a single read returns it. */
export const conversionDestinationItemSchema = z.object({
  destinationKey: z
    .string()
    .describe("The id every Conversions route takes for this destination."),
  platform: conversionPlatforms,
  channel: metaCapiChannelSchema
    .nullable()
    .describe("Messenger, Instagram or WhatsApp; null for Google Ads."),
  integrationId: z
    .string()
    .describe(
      "The channel integration id: pass it as `id` to the `{channel}Channels` Conversions API routes (dataset, test event).",
    ),
  inboxId: z.string().nullable(),
  name: z.string(),
  subtitle: z.string().nullable(),
  setup: z
    .union([metaSetupSchema, googleSetupSchema])
    .describe(
      "Where the destination stands: its classification, the step it is stuck on and every step with the reason and how to fix it.",
    ),
  adCustomers7d: z.number().int(),
  adCustomers30d: z.number().int(),
  lifetime: z
    .object({ sent: z.number().int(), failed: z.number().int() })
    .nullable()
    .describe("Events sent and failed since the start; null for Google Ads."),
  autoSendRules: z.object({
    enabled: z.number().int(),
    total: z.number().int(),
  }),
  lastSentAt: z.date().nullable(),
  details: conversionDestinationDetailsSchema
    .nullable()
    .describe(
      "Settings facts (dataset, connection method, last editor); present on a single read, null in a list and for Google Ads.",
    ),
  google: z
    .object({
      readiness: z.string().nullable(),
      setupError: z.string().nullable(),
      customerId: z.string(),
    })
    .nullable()
    .describe("Google Ads connection facts; null for Meta."),
})
export type ConversionDestinationItem = z.infer<
  typeof conversionDestinationItemSchema
>

/** One destination as the signed-in builder reads it: `details` may carry the test code (super admin only). */
export const conversionDestinationItemWithTestCodeSchema =
  conversionDestinationItemSchema.extend({
    details: conversionDestinationDetailsWithTestCodeSchema
      .nullable()
      .describe(
        "Settings facts (dataset, connection method, last editor, test code for a member who may edit it); present on a single read, null in a list and for Google Ads.",
      ),
  })
export type ConversionDestinationItemWithTestCode = z.infer<
  typeof conversionDestinationItemWithTestCodeSchema
>
