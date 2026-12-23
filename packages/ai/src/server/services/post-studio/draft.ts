import type { StudioProduct } from "@chatbotx.io/business/social-post-ai/studio-product"
import type { StudioProfile } from "@chatbotx.io/business/social-post-ai/studio-shared"
import type { PostLength } from "@chatbotx.io/utils/post-format"
import type { PostIdea } from "@chatbotx.io/utils/post-idea"
import { postIdeaClaims } from "@chatbotx.io/utils/post-idea-claims"
import type { PostLanguage } from "@chatbotx.io/utils/post-language"
import type { LanguageModel } from "ai"
import { z } from "zod"
import {
  networkLines,
  type PostWriterProvider,
  retryKeepingFirst,
} from "../post-writer"
import { CLAIMS_USED_RULE, unsupportedClaimsIn } from "./ideas"
import { ideaBlock } from "./openings"
import {
  askForJson,
  block,
  LENGTH_RULES,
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
  WRITING_RULE,
} from "./shared"

export type DraftVariant = { provider: PostWriterProvider; text: string }

export type DraftResult = {
  /** Names of the facts the post still needs: the `[...]` placeholders found in the texts (`[GIÁ]` is `GIÁ`). */
  missingFacts: string[]
  variants: DraftVariant[]
}

type DraftProps = {
  /** `short` or `long`; omitted: each network's usual length. */
  format?: PostLength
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

// Every field is required: OpenAI's strict structured outputs reject a
// property that is not required (`post-studio-output-schemas.test.ts`).
const draftWire = z.object({
  claimsUsed: z.array(z.enum(postIdeaClaims)),
  variants: z.array(
    z.object({ provider: z.string().nullable(), text: z.string() }),
  ),
})
/** What is read back: a model that ignores the schema may leave `claimsUsed` out (the phrase net still applies). */
const looseDraft = draftWire.extend({
  claimsUsed: z.array(z.string()).nullish(),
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
      : "Open every version with one short hook that fits the idea and uses only facts of the material.",
    ...(props.format ? [LENGTH_RULES[props.format]] : []),
    ...networkLines({
      length: props.format,
      limit: null,
      mode: "write",
      perNetwork: true,
      providerLimits: props.providerLimits,
      providers,
    }),
    WRITING_RULE,
    "Where the post needs a fact you were not given (price, date, promotion, address, phone number, link), write [NAME OF THE MISSING FACT].",
    `Claims the data supports for this post: ${props.idea.claims.join(", ") || "none"}. Never make another claim (for example call a product a best seller or say customers often ask) in any language.`,
    CLAIMS_USED_RULE,
    ...(previous ? [PREVIOUS_RULE] : []),
    `Reply with JSON: {"claimsUsed":[],"variants":[{"provider":"${first}","text":"<post for ${first}>"}, ...]} with exactly one item per network (${providers.join(", ")}); "provider" is the network id.`,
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

/** A draft as read, with whether it makes a claim the idea's data does not support. */
type ReadDraft = DraftResult & { invented: boolean }

const readDraft = async (props: DraftProps): Promise<ReadDraft | null> => {
  const answer = looseDraft.safeParse(
    await askForJson({
      maxOutputTokens: maxTokensForVersions(props.providers.length),
      model: props.model,
      prompt: buildDraftPrompt(props),
      schema: draftWire,
      signal: props.signal,
    }),
  )
  if (!answer.success) {
    return null
  }
  const variants = variantsPerProvider(answer.data.variants, props.providers)
  return (
    variants && {
      invented:
        unsupportedClaimsIn(
          variants.map((variant) => variant.text),
          answer.data.claimsUsed,
          props.idea.claims,
        ).length > 0,
      missingFacts: missingFactsOf(variants),
      variants,
    }
  )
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
  const repeats = (draft: ReadDraft): boolean =>
    draft.invented ||
    repeatsPrevious(
      bodies(draft.variants.map((variant) => variant.text)),
      bodies(props.previous ?? []),
    )
  if (first && !repeats(first)) {
    return result(first)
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
  // A draft that invents a claim is worse than one that only repeats an opening.
  const answers = [retry, first].filter(
    (answer): answer is ReadDraft => answer !== null,
  )
  const best = answers.find((answer) => !answer.invented) ?? answers[0]
  if (!best) {
    throw new PostStudioOutputError("draft")
  }
  return result(best)
}

const result = ({ invented: _invented, ...draft }: ReadDraft): DraftResult =>
  draft
