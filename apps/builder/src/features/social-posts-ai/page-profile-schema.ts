import {
  PUBLISH_DESTINATION_PROFILE_MAX_INSTRUCTION_LENGTH,
  PUBLISH_DESTINATION_PROFILE_MAX_INSTRUCTIONS,
  pageProfileSourceNames,
  pageProfileStatuses,
} from "@chatbotx.io/database/partials"
import { zodBigintIdAsString } from "@chatbotx.io/utils"
import { z } from "zod"

/** The longest value a seller can type for what the page sells, its voice or its contact details. */
export const PAGE_PROFILE_FIELD_MAX_CHARS = 500

const pageProfileDestinationId = zodBigintIdAsString().describe(
  "The destination (page or account) id from `publishDestinations.list` or `getStatus`.",
)

export const getPageProfileFields = z.strictObject({
  destinationId: pageProfileDestinationId,
})

/** Empty clears the field: it stays empty (the seller's own) when the page is read again. */
const pageProfileFieldValue = z
  .string()
  .trim()
  .max(PAGE_PROFILE_FIELD_MAX_CHARS)

export const updatePageProfileFields = z.strictObject({
  destinationId: pageProfileDestinationId,
  fields: z
    .strictObject({
      contact: pageProfileFieldValue
        .optional()
        .describe("Address, opening hours and phone number."),
      sells: pageProfileFieldValue.optional().describe("What the page sells."),
      voice: pageProfileFieldValue.optional().describe("How the page writes."),
    })
    .optional()
    .describe(
      "The fields to change. Each one that is sent becomes the seller's own (`editedByUser: true`) and is never replaced when the page is read again. An empty string clears the field.",
    ),
  instructions: z
    .array(
      z
        .string()
        .trim()
        .min(1)
        .max(PUBLISH_DESTINATION_PROFILE_MAX_INSTRUCTION_LENGTH),
    )
    .max(PUBLISH_DESTINATION_PROFILE_MAX_INSTRUCTIONS)
    .optional()
    .describe(
      `The seller's standing notes to the AI ("no emoji"), at most ${PUBLISH_DESTINATION_PROFILE_MAX_INSTRUCTIONS} of ${PUBLISH_DESTINATION_PROFILE_MAX_INSTRUCTION_LENGTH} characters. This is the WHOLE list: it replaces the current one, so send every note to keep.`,
    ),
})

/** A request that changes nothing is a mistake, not a no-op. */
export const checkUpdatePageProfileRequest = (
  request: z.output<typeof updatePageProfileFields>,
  context: z.RefinementCtx,
): void => {
  const changesAField = Object.values(request.fields ?? {}).some(
    (value) => value !== undefined,
  )
  if (!(changesAField || request.instructions)) {
    context.addIssue({
      code: "custom",
      message: "Send `fields` or `instructions`.",
      path: ["fields"],
    })
  }
}

export const updatePageProfileRequest = updatePageProfileFields.superRefine(
  checkUpdatePageProfileRequest,
)

export const rebuildPageProfileFields = z.strictObject({
  destinationId: pageProfileDestinationId,
})

const pageProfileField = z.object({
  editedByUser: z
    .boolean()
    .describe("The seller wrote it: a re-read never replaces it."),
  sources: z
    .array(z.enum(pageProfileSourceNames))
    .describe(
      "Where the AI read it: `facts` (the page's own information), `posts`, `comments`, `products`.",
    ),
  value: z.string().describe("Empty when nothing was found."),
})

export const pageProfileResource = z.object({
  builtAt: z
    .date()
    .nullable()
    .describe("When the page was last read; null until it has been."),
  commonQuestions: z.object({
    sources: z.array(z.enum(pageProfileSourceNames)),
    value: z.array(z.string()),
  }),
  contact: pageProfileField,
  destinationId: z.string(),
  instructions: z.array(z.string()),
  language: z
    .string()
    .nullable()
    .describe(
      "The language the page's posts are written in, as a name (`Vietnamese`); the AI writes in it when a call sends no `language`. Null when unknown.",
    ),
  languages: z
    .array(z.string())
    .describe(
      "Up to 5 languages the page's posts use, as names, most used first (`language` is the first). Offer them as the post's `language` (as a BCP-47 code) for a post aimed at another country. Empty until the page is read.",
    ),
  sells: pageProfileField,
  status: z
    .enum(pageProfileStatuses)
    .describe(
      "`notRead`: the page was never read and nobody edited its profile; a read starts only on an AI action that uses the profile or on `rebuildPageProfile`. `building`: being read for the first time. `thin`: the page has too little to learn from: ask the seller what they sell with `updatePageProfile`. `ready`. `failed`: the first read failed: call `rebuildPageProfile`.",
    ),
  voice: pageProfileField,
})

export const rebuildPageProfileResource = z.object({
  queued: z
    .literal(true)
    .describe(
      "The page will be read again in the background; a read already waiting or running counts as this one. Poll `getPageProfile`.",
    ),
})
