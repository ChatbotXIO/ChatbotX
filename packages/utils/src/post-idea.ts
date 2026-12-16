import { z } from "zod"
import { postIdeaClaims } from "./post-idea-claims"
import { zodBigintIdAsString } from "./zod"

export const postIdeaSources = z.enum([
  "product",
  "comment",
  "occasion",
  "pastPost",
  "pageFit",
])
export type PostIdeaSource = z.infer<typeof postIdeaSources>

export const MAX_IDEA_ID_CHARS = 100
export const MAX_IDEA_TITLE_CHARS = 1000
export const MAX_IDEA_BRIEF_CHARS = 4000
const MAX_IDEA_NEEDS_INPUT_CHARS = 500

/**
 * One post idea. It round-trips through the client (ideas, then openings, then
 * a draft), so every field is bounded and the ids are bigint-safe: a made-up
 * `productId` is a 422, never a bad value in a bigint query.
 */
export const postIdeaSchema = z.strictObject({
  brief: z.string().max(MAX_IDEA_BRIEF_CHARS),
  channelPostId: zodBigintIdAsString().nullable(),
  /** Decided by the server from the page's data, never by the model. */
  claims: z.array(z.enum(postIdeaClaims)).max(postIdeaClaims.length),
  id: z.string().max(MAX_IDEA_ID_CHARS),
  needsInput: z
    .string()
    .max(MAX_IDEA_NEEDS_INPUT_CHARS)
    .nullable()
    .describe(
      "A fact the seller must still give (for example the price), or null.",
    ),
  productId: zodBigintIdAsString().nullable(),
  source: postIdeaSources,
  title: z.string().max(MAX_IDEA_TITLE_CHARS),
})
export type PostIdea = z.infer<typeof postIdeaSchema>
