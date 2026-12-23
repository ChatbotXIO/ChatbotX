import type { StudioProduct } from "@chatbotx.io/business/social-post-ai/studio-product"
import type { StudioProfile } from "@chatbotx.io/business/social-post-ai/studio-shared"
import { normalizeForMatch } from "@chatbotx.io/utils/normalize-for-match"
import type { PostIdea } from "@chatbotx.io/utils/post-idea"
import type { PostLanguage } from "@chatbotx.io/utils/post-language"
import type { LanguageModel } from "ai"
import { z } from "zod"
import { retryKeepingFirst } from "../post-writer"
import {
  askForJson,
  block,
  HOOK_RULE,
  languageLine,
  PostStudioOutputError,
  PREVIOUS_RULE,
  previousBlock,
  productLine,
  profileBlock,
  repeatsPrevious,
  WRITING_RULE,
} from "./shared"

export const POST_OPENING_COUNT = 3
const MAX_OUTPUT_TOKENS = 500

const looseOpenings = z.object({ openings: z.array(z.string()) })

export const ideaBlock = (idea: PostIdea): string =>
  block(
    "IDEA",
    [
      `Title: ${idea.title}`,
      `About: ${idea.brief}`,
      idea.needsInput && `Missing fact: ${idea.needsInput}`,
    ]
      .filter((line): line is string => Boolean(line))
      .join("\n"),
  )

/** What the post is about: an idea the AI suggested, or the seller's own sentence. */
type OpeningsSubject = { idea: PostIdea } | { prompt: string }

type OpeningsProps = OpeningsSubject & {
  model: LanguageModel
  /** Openings shown earlier, oldest first; the new ones must differ from them. */
  previous?: readonly string[]
  /** The product the idea is about: its price and description are the only product facts an opening may use. */
  product?: StudioProduct
  /** The post's language, else the page's (`resolvePostLanguage`); null when neither is known. */
  language: PostLanguage | null
  profile: StudioProfile
  signal?: AbortSignal
}

const buildOpeningsPrompt = (props: OpeningsProps): string => {
  const previous = previousBlock(props.previous)
  const subject =
    "idea" in props
      ? { block: ideaBlock(props.idea), name: "the post in the IDEA block" }
      : {
          block: block("SELLER_REQUEST", props.prompt),
          name: "the post the SELLER_REQUEST block asks for",
        }
  return [
    `Task: Write exactly ${POST_OPENING_COUNT} different opening lines for ${subject.name}. An opening is one short sentence that makes people stop and read on.`,
    languageLine(props.language),
    WRITING_RULE,
    HOOK_RULE,
    "Make the openings clearly different in angle (for example a question, a benefit, a short scene). Use only facts that are in the material and never invent a fact, statistic, quote or story detail: when the material has no surprising fact, use a question or a benefit instead. Do not state a price, date or promotion that is not in the material.",
    ...(previous ? [PREVIOUS_RULE] : []),
    `Reply with JSON: {"openings":["<opening 1>","<opening 2>","<opening 3>"]} with exactly ${POST_OPENING_COUNT} items.`,
    "",
    [
      profileBlock(props.profile),
      subject.block,
      props.product ? block("PRODUCT", productLine(props.product)) : null,
      previous,
    ]
      .filter((part): part is string => part !== null)
      .join("\n\n"),
  ].join("\n")
}

const readOpenings = async (props: OpeningsProps): Promise<string[]> => {
  const answer = looseOpenings.safeParse(
    await askForJson({
      maxOutputTokens: MAX_OUTPUT_TOKENS,
      model: props.model,
      prompt: buildOpeningsPrompt(props),
      schema: looseOpenings,
      signal: props.signal,
    }),
  )
  if (!answer.success) {
    return []
  }
  const seen = new Set<string>()
  const openings: string[] = []
  for (const item of answer.data.openings) {
    const text = item.trim()
    const key = normalizeForMatch(text).trim()
    if (text !== "" && !seen.has(key)) {
      seen.add(key)
      openings.push(text)
    }
  }
  return openings.slice(0, POST_OPENING_COUNT)
}

/**
 * Exactly {@link POST_OPENING_COUNT} opening lines. When one opens like an
 * earlier version (`previous`) or the answer is short, the model is asked once
 * more. Throws `PostStudioOutputError` when it still is not three.
 */
export async function suggestOpenings(props: OpeningsProps): Promise<string[]> {
  const first = await readOpenings(props)
  if (
    first.length === POST_OPENING_COUNT &&
    !repeatsPrevious(first, props.previous)
  ) {
    return first
  }
  const usable = first.length === POST_OPENING_COUNT ? first : null
  const second = await retryKeepingFirst({
    first: usable,
    retry: () =>
      readOpenings({
        ...props,
        previous: [...(props.previous ?? []), ...first],
      }),
    signal: props.signal,
  })
  const best = second.length >= first.length ? second : first
  if (best.length < POST_OPENING_COUNT) {
    throw new PostStudioOutputError(`${best.length} openings`)
  }
  return best
}
