import {
  AUDIENCES,
  NO_REPLY_CHATS_DEFAULT_LIMIT,
  NO_REPLY_CHATS_MAX_LIMIT,
  REPLY_MONITORING_STATES,
} from "@chatbotx.io/business/meta-business-agent/constants"
import { aiReplyWatchOutcomes } from "@chatbotx.io/database/partials"
import { z } from "zod"
import { RESOURCE_ID_PATTERN } from "./knowledge"

export const audienceSchema = z
  .enum(AUDIENCES)
  .describe(
    "Who the agent answers while it is on. `everyone`: every customer of the number (Meta delivers these replies only once the business account has a payment method). `testNumbersOnly`: only the numbers on the test list; a customer outside it may wait up to 5 minutes before the usual bot answers (see `metaBusinessAgent.listNoReplyChats`).",
  )

export const updateAudienceShape = { audience: audienceSchema }

/** `enable` keeps the audience the number has when none is sent. */
export const enableShape = {
  audience: audienceSchema
    .optional()
    .describe(
      "Who the agent answers once on. Omit it to keep the audience the number has now (see `metaBusinessAgent.getAudience`). The audience is set and read back before the agent goes on.",
    ),
}

export const testNumberIdShape = {
  testNumberId: z
    .string()
    .regex(RESOURCE_ID_PATTERN)
    .describe(
      "Test number id. Get it from metaBusinessAgent.getAudience (testNumbers[].id).",
    ),
}

const testNumberResource = z.object({
  id: z.string().describe("Pass this to `removeTestNumber`."),
  phoneNumber: z
    .string()
    .nullable()
    .describe("E.164 phone number, when the entry is a phone number."),
  bsuid: z
    .string()
    .nullable()
    .describe("Business-scoped user id, when the entry is one."),
})

export const audienceResource = z.object({
  audience: audienceSchema,
  testNumbers: z.array(testNumberResource),
  maxTestNumbers: z
    .number()
    .int()
    .describe("How many entries the test list can hold."),
})

export const addTestNumberShape = {
  phoneNumber: z
    .string()
    .min(1)
    .optional()
    .describe(
      "Phone number with its country code, in any format (+84 901 234 567). Send this or `bsuid`, not both.",
    ),
  bsuid: z
    .string()
    .min(1)
    .optional()
    .describe(
      "Business-scoped user id of a customer who has no phone number on file. Send this or `phoneNumber`, not both.",
    ),
}

/** Exactly one identity: the test list holds a phone number or a BSUID per entry. */
export const hasOneTestNumberIdentity = (entry: {
  phoneNumber?: string
  bsuid?: string
}) => (entry.phoneNumber === undefined) !== (entry.bsuid === undefined)

export const TEST_NUMBER_IDENTITY_MESSAGE =
  "Send either phoneNumber or bsuid, not both."

export const addTestNumberResource = z.object({
  testNumber: testNumberResource,
  alreadyPresent: z
    .boolean()
    .describe(
      "True when the same number was already on the list: nothing was added (the status is still 201: this flag tells a repeat apart).",
    ),
})
/** The request body of `addTestNumber`: the schema guarantees exactly one identity. */
export type AddTestNumberRequest = z.infer<
  z.ZodObject<typeof addTestNumberShape>
>

// ------------------------------------------------------------- Setup summary

/** One optional part of the setup: its numbers, or `unavailable` when Meta did not answer for it. */
const setupSection = <TShape extends z.ZodRawShape>(shape: TShape) =>
  z.discriminatedUnion("state", [
    z.object({ state: z.literal("ready"), ...shape }),
    z.object({ state: z.literal("unavailable") }),
  ])

const noReplySeenResource = z.object({
  pending: z
    .number()
    .int()
    .describe("Customers whose message has had no reply for under 5 minutes."),
  autoTaken7d: z
    .number()
    .int()
    .describe("Chats the bot took over in the last 7 days."),
  flagged: z
    .number()
    .int()
    .describe(
      "Chats that need a person: the bot was not allowed to take them.",
    ),
  monitoring: z
    .enum(REPLY_MONITORING_STATES)
    .describe(
      "`unavailable`: this platform cannot see replies on this number, so these counts stay empty.",
    ),
})

export const setupSummaryResource = z.object({
  audience: setupSection({ audience: audienceSchema }),
  testNumbers: setupSection({
    count: z.number().int(),
    max: z.number().int(),
  }),
  behaviour: setupSection({
    releaseAfterHandoff: z.boolean(),
    followUp: z.enum(["on", "off"]),
    neverSayCount: z.number().int(),
  }),
  websites: setupSection({
    total: z.number().int(),
    reading: z.number().int(),
    stillReading: z
      .number()
      .int()
      .describe(
        "Websites Meta has been reading for over an hour with no result: check the site opens publicly, or remove and add it again.",
      ),
    ready: z.number().int(),
    failed: z.number().int(),
  }),
  files: setupSection({ count: z.number().int() }),
  connections: setupSection({
    count: z.number().int(),
    withProblems: z.number().int(),
  }),
  noReplySeen: setupSection(noReplySeenResource.shape),
  checkedAt: z.coerce
    .date()
    .describe("When the summary was read (cached for about 30 seconds)."),
})

// ------------------------------------------------------------ No-reply chats

export const listNoReplyChatsShape = {
  outcome: aiReplyWatchOutcomes
    .optional()
    .describe(
      "Only chats in this state: `pending`, `autoTaken` (the bot took the chat over) or `flagged` (needs a person). Omit it for all three.",
    ),
  cursor: z
    .string()
    .optional()
    .describe("The `nextCursor` of the previous page. Omit it for the first."),
  limit: z
    .number()
    .int()
    .min(1)
    .max(NO_REPLY_CHATS_MAX_LIMIT)
    .optional()
    .describe(
      `Page size, 1 to ${NO_REPLY_CHATS_MAX_LIMIT} (default ${NO_REPLY_CHATS_DEFAULT_LIMIT}).`,
    ),
}

export const noReplyChatsResource = z.object({
  items: z.array(
    z.object({
      contactInboxId: z
        .string()
        .describe("The customer's chat on this number."),
      contactId: z
        .string()
        .describe("The contact. Open it with the contacts operations."),
      outcome: aiReplyWatchOutcomes,
      since: z.coerce
        .date()
        .nullable()
        .describe("When the first unanswered message arrived."),
    }),
  ),
  nextCursor: z
    .string()
    .nullable()
    .describe("Pass it as `cursor` for the next page; `null` on the last."),
})
