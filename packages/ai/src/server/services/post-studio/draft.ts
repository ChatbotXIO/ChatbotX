import type { StudioProduct, StudioProfile } from "@chatbotx.io/business"
import type { PostIdea } from "@chatbotx.io/utils/post-idea"
import type { PostLanguage } from "@chatbotx.io/utils/post-language"
import type { LanguageModel } from "ai"
import { z } from "zod"
import {
  networkLines,
  type PostWriterProvider,
  retryKeepingFirst,
} from "../post-writer"
import { ideaBlock } from "./openings"
import {
  askForJson,
  block,
  languageLine,
  maxTokensForVersions,
  missingFactsOf,
  PostStudioOutputError,
  PREVIOUS_RULE,
  previousBlock,
  productLine,
  profileBlock,
  repeatsPrevious,
  restAfterFirstSentence,
  variantsPerProvider,
} from "./shared"

export type DraftVariant = { provider: PostWriterProvider; text: string }

export type DraftResult = {
  /** Names of the facts the post still needs: the `[...]` placeholders found in the texts (`[GIÁ]` is `GIÁ`). */
  missingFacts: string[]
  variants: DraftVariant[]
}

type DraftProps = {
  idea: PostIdea
  model: LanguageModel
  /** The opening the seller chose; every version starts with it. Without one the model writes its own hook. */
  opening?: string
  /** Earlier drafts, oldest first (any provider's text); the new ones must differ. */
  previous?: readonly string[]
  /** The product the idea is about, when it has one: its price and description are facts. */
  product?: StudioProduct
  /** The post's language, else the page's (`resolvePostLanguage`); null when neither is known. */
  language: PostLanguage | null
  profile: StudioProfile
  providerLimits: readonly { limit: number; provider: PostWriterProvider }[]
  providers: readonly PostWriterProvider[]
  signal?: AbortSignal
}

const looseDraft = z.object({
  variants: z.array(
    z.object({ provider: z.string().nullable(), text: z.string() }),
  ),
})

const buildDraftPrompt = (props: DraftProps): string => {
  const { providers } = props
  const first = providers[0]
  const previous = previousBlock(props.previous)
  const product = props.product
  return [
    "Task: Write the post for the IDEA block, one separate version for each network below.",
    languageLine(props.language),
    props.opening
      ? "Start every version with the text in the OPENING block (you may fix its grammar) and do not repeat it later in the post."
      : "Open every version with one short, specific hook that fits the idea.",
    ...networkLines({
      limit: null,
      mode: "write",
      perNetwork: true,
      providerLimits: props.providerLimits,
      providers,
    }),
    "Where the post needs a fact you were not given (price, date, promotion, address, phone number, link), write [NAME OF THE MISSING FACT].",
    ...(previous ? [PREVIOUS_RULE] : []),
    `Reply with JSON: {"variants":[{"provider":"${first}","text":"<post for ${first}>"}, ...]} with exactly one item per network (${providers.join(", ")}); "provider" is the network id.`,
    "",
    [
      profileBlock(props.profile),
      ideaBlock(props.idea),
      props.opening ? block("OPENING", props.opening) : null,
      product ? block("PRODUCT", productLine(product)) : null,
      previous,
    ]
      .filter((part): part is string => part !== null)
      .join("\n\n"),
  ].join("\n")
}

const readDraft = async (props: DraftProps): Promise<DraftResult | null> => {
  const answer = looseDraft.safeParse(
    await askForJson({
      maxOutputTokens: maxTokensForVersions(props.providers.length),
      model: props.model,
      prompt: buildDraftPrompt(props),
      schema: looseDraft,
      signal: props.signal,
    }),
  )
  if (!answer.success) {
    return null
  }
  const variants = variantsPerProvider(answer.data.variants, props.providers)
  return variants && { missingFacts: missingFactsOf(variants), variants }
}

/**
 * One version of the post for each network. When, after the opening, a version
 * starts like an earlier one (`previous`), the model is asked once more and the
 * new answer is kept. Throws `PostStudioOutputError` when a network has no text.
 */
export async function draftFromIdea(props: DraftProps): Promise<DraftResult> {
  const first = await readDraft(props)
  // The opening is the first sentence, even when the model reworded it a little.
  const bodies = (texts: readonly string[]) => texts.map(restAfterFirstSentence)
  const repeats = (draft: DraftResult): boolean =>
    repeatsPrevious(
      bodies(draft.variants.map((variant) => variant.text)),
      bodies(props.previous ?? []),
    )
  if (first && !repeats(first)) {
    return first
  }
  const retry = await retryKeepingFirst({
    first,
    retry: () =>
      readDraft({
        ...props,
        previous: [
          ...(props.previous ?? []),
          ...(first?.variants.map((variant) => variant.text) ?? []),
        ],
      }),
    signal: props.signal,
  })
  // An unreadable retry answer is `null`: the first draft, usable but repeating, stays.
  const best = retry ?? first
  if (!best) {
    throw new PostStudioOutputError("draft")
  }
  return best
}
