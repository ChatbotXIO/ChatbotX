import { INSTRUCTION_REVIEW_STATUSES } from "@chatbotx.io/business/meta-business-agent/schema"
import { z } from "zod"

export const MAX_INFO_LENGTH = 2000
// Meta's ids are numeric strings. They are placed in a Meta URL path, so only
// URL-safe characters are accepted (no `.`, which would allow `..`).
export const RESOURCE_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/
export const MAX_QUESTION_LENGTH = 500
export const MAX_INSTRUCTION_NAME_LENGTH = 64
export const MAX_WHEN_TO_USE_LENGTH = 1024
export const MAX_INSTRUCTIONS_LENGTH = 20_000

const infoField = (what: string) =>
  z
    .string()
    .max(MAX_INFO_LENGTH)
    .nullable()
    .optional()
    .describe(
      `${what} Up to ${MAX_INFO_LENGTH} characters; \`null\` clears it; omit to keep it.`,
    )

/** Every field is optional: an omitted one keeps its value. */
export const businessInfoPatchShape = {
  description: infoField("What the business is and does."),
  openingHours: infoField("Opening hours, in words."),
  address: infoField("Street address."),
  email: infoField("Contact email."),
  paymentMethods: infoField("Accepted payment methods."),
  deliveryAndShipping: infoField("Delivery and shipping options and fees."),
  returnPolicy: infoField("Return and refund policy."),
  howToOrder: infoField("How a customer places an order."),
}

/** An empty PATCH is a mistake, not a no-op worth a Meta call. */
export const hasChange =
  <TField extends string>(fields: readonly TField[]) =>
  (patch: Partial<Record<TField, unknown>>) =>
    fields.some((field) => patch[field] !== undefined)

export const hasBusinessInfoChange = hasChange(
  Object.keys(
    businessInfoPatchShape,
  ) as (keyof typeof businessInfoPatchShape)[],
)

export const CHANGE_REQUIRED_MESSAGE = "Send at least one field to change."

export const businessInfoResource = z.object({
  description: z.string().nullable(),
  openingHours: z.string().nullable(),
  address: z.string().nullable(),
  email: z.string().nullable(),
  paymentMethods: z.string().nullable(),
  deliveryAndShipping: z.string().nullable(),
  returnPolicy: z.string().nullable(),
  howToOrder: z.string().nullable(),
})

export const faqIdShape = {
  faqId: z
    .string()
    .regex(RESOURCE_ID_PATTERN)
    .describe(
      "FAQ id. Get it from metaBusinessAgent.listFaqs. Updating a FAQ can change its id: use the one in the response.",
    ),
}

export const createFaqShape = {
  question: z
    .string()
    .min(1)
    .max(MAX_QUESTION_LENGTH)
    .describe(
      `The customer question, up to ${MAX_QUESTION_LENGTH} characters.`,
    ),
  answer: z
    .string()
    .min(1)
    .max(MAX_INFO_LENGTH)
    .describe(
      `The answer the agent gives, up to ${MAX_INFO_LENGTH} characters.`,
    ),
}

export const updateFaqShape = {
  question: createFaqShape.question.optional(),
  answer: createFaqShape.answer.optional(),
}

export const hasFaqChange = hasChange(
  Object.keys(updateFaqShape) as (keyof typeof updateFaqShape)[],
)

export const faqResource = z.object({
  id: z.string(),
  question: z.string(),
  answer: z.string(),
})

export const listFaqsResponse = z.object({ faqs: z.array(faqResource) })

export const instructionIdShape = {
  instructionId: z
    .string()
    .regex(RESOURCE_ID_PATTERN)
    .describe(
      "Instruction id. Get it from metaBusinessAgent.listInstructions. Updating an instruction can change its id: use the one in the response.",
    ),
}

export const createInstructionShape = {
  name: z
    .string()
    .min(1)
    .max(MAX_INSTRUCTION_NAME_LENGTH)
    .describe(
      `A short name, up to ${MAX_INSTRUCTION_NAME_LENGTH} characters. It is stored as a readable slug (lowercase letters, digits and dashes; accents removed, a repeated name gets -2, -3); the response returns the stored name.`,
    ),
  whenToUse: z
    .string()
    .min(1)
    .max(MAX_WHEN_TO_USE_LENGTH)
    .describe(
      `Tells the agent when to apply this instruction, up to ${MAX_WHEN_TO_USE_LENGTH} characters.`,
    ),
  instructions: z
    .string()
    .min(1)
    .max(MAX_INSTRUCTIONS_LENGTH)
    .describe(
      `What the agent should do, up to ${MAX_INSTRUCTIONS_LENGTH} characters.`,
    ),
}

export const updateInstructionShape = {
  name: createInstructionShape.name.optional(),
  whenToUse: createInstructionShape.whenToUse.optional(),
  instructions: createInstructionShape.instructions.optional(),
}

export const hasInstructionChange = hasChange(
  Object.keys(
    updateInstructionShape,
  ) as (keyof typeof updateInstructionShape)[],
)

export const instructionResource = z.object({
  id: z.string(),
  name: z.string(),
  whenToUse: z.string(),
  instructions: z.string(),
  reviewStatus: z
    .enum(INSTRUCTION_REVIEW_STATUSES)
    .describe(
      "`inReview` and `blocked` instructions are not used by the agent yet.",
    ),
})

export const listInstructionsResponse = z.object({
  instructions: z.array(instructionResource),
})

export type BusinessInfoResource = z.infer<typeof businessInfoResource>
export type InstructionResource = z.infer<typeof instructionResource>
