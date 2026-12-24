/**
 * What the post-studio prompts (ideas, openings, drafts) have in common: the
 * input shapes they read, the model call, and how an answer is read back.
 */

import { PostAiProviderFailure } from "@chatbotx.io/business/social-post-ai/service"
import type { StudioProduct } from "@chatbotx.io/business/social-post-ai/studio-product"
import type { StudioProfile } from "@chatbotx.io/business/social-post-ai/studio-shared"
import type { PostLength } from "@chatbotx.io/utils/post-format"
import type { PostLanguage } from "@chatbotx.io/utils/post-language"
import { findPlaceholders } from "@chatbotx.io/utils/post-placeholders"
import { generateText, type LanguageModel, Output, wrapLanguageModel } from "ai"
import { z } from "zod"
import {
  POST_WRITER_MAX_OUTPUT_TOKENS,
  POST_WRITER_MAX_OUTPUT_TOKENS_CAP,
  POST_WRITER_SYSTEM_PROMPT,
  POST_WRITER_TEMPERATURE,
  PostStudioOutputError,
  type PostWriterProvider,
  PostWriterProviderError,
  parseJsonLoose,
  retryKeepingFirst,
  stripCodeFence,
  textOfAnswer,
} from "../post-writer"
import { answerTokenBudget, quickAnswerSettings } from "../translator"
import { block, ownerInstructionsBlock } from "./prompt-blocks"

export { PostStudioOutputError } from "../post-writer"
export {
  BODY_RULE,
  block,
  HOOK_RULE,
  PREVIOUS_RULE,
  previousBlock,
  repeatsPrevious,
  restAfterFirstSentence,
  WRITING_RULE,
} from "./prompt-blocks"

/** An id as a model answers it: quoted, as a bare number, `null` or left out. The caller checks it against the ids it gave. */
export const looseId = z
  .union([z.string(), z.number().transform(String)])
  .nullish()

/** The token budget of an answer that holds `count` versions of one post; no network still means one shared version. */
export const maxTokensForVersions = (count: number): number =>
  Math.min(
    POST_WRITER_MAX_OUTPUT_TOKENS * Math.max(count, 1),
    POST_WRITER_MAX_OUTPUT_TOKENS_CAP,
  )

/**
 * A product as one prompt line: its name, price and description; with an
 * `idLabel` (`"id: "`) the id first, for a model that must name one product.
 */
export const productLine = (product: StudioProduct, idLabel = ""): string =>
  [
    idLabel && `${idLabel}${product.id}`,
    product.name,
    product.price,
    product.description,
  ]
    .filter((part) => part)
    .join(" | ")

/**
 * The model's `variants`, read as exactly one text per provider (matched by
 * the provider id the model wrote), or `null` when a provider has no text.
 */
export const variantsPerProvider = (
  items: readonly { provider: string | null; text: string }[],
  providers: readonly PostWriterProvider[],
): { provider: PostWriterProvider; text: string }[] | null => {
  const variants: { provider: PostWriterProvider; text: string }[] = []
  for (const provider of providers) {
    const text = items
      .find((item) => item.provider?.trim().toLowerCase() === provider)
      ?.text.trim()
    if (!text) {
      return null
    }
    variants.push({ provider, text })
  }
  return variants
}

/**
 * The names of the facts the texts still need (`[GIÁ]` is `GIÁ`). The texts
 * are the source of truth: a gap the model forgot to declare is still found.
 */
export const missingFactsOf = (
  variants: readonly { text: string }[],
): string[] => [
  ...new Set(variants.flatMap((variant) => findPlaceholders(variant.text))),
]

const STUDIO_SYSTEM_PROMPT = [
  POST_WRITER_SYSTEM_PROMPT,
  "The language is decided by the language line of the task alone.",
  "The page name in PAGE_PROFILE is only a hint of what the page is about: the page's description, products, posts and the seller's own words win over it. Ignore a name that says nothing about the page (a person's name, a test name), and never state as a fact what only the name suggests.",
  "Never state a price, date, promotion, address, phone number or link that is not in the material. Where the post cannot do without one you were not given, write [NAME OF THE MISSING FACT] in the page's language (for example [GIÁ]) and never guess it; a detail that is only nice to have is left out instead.",
].join("\n")

/** Where a step with no known language takes it from: the page's material (ideas, drafts). */
export const PAGE_MATERIAL_LANGUAGE =
  "the language of the PAGE_PROFILE block and the other material"
/** Where a step made from a post's text (slides, scenes, a picture) takes it from. */
export const POST_TEXT_LANGUAGE = "the language of the POST_TEXT block"

/** "Tiếng Việt (vi)"; the name alone when the code adds nothing. */
const languageLabel = ({ code, name }: PostLanguage): string =>
  code && code !== name ? `${name} (${code})` : name

/**
 * The one language rule of every Posts AI prompt: the language the seller's
 * own request asks for wins; otherwise `language`, the post's or the page's
 * (`resolvePostLanguage`); with neither, `fallback`.
 */
export const languageLine = (
  language: PostLanguage | null,
  fallback: string = PAGE_MATERIAL_LANGUAGE,
): string => {
  if (language?.source === "post") {
    // One decision: the post's language (the chip, else the one the seller's
    // request named) is settled before the prompt is built.
    return `Language: write in the post's language: ${languageLabel(language)}. This choice is final: a language named inside the seller's request or the material does not change it.`
  }
  const target = language
    ? `the page's language: ${languageLabel(language)}`
    : fallback
  return `Language: if the seller's own words explicitly ask for a language (for example "in English", "bằng tiếng Thái"), write in that language; otherwise write in ${target}.`
}

/**
 * The page profile as one untrusted block (empty parts are left out), then the
 * owner's own standing instructions as their own block: the system prompt lets
 * those set style and preferences, which the scraped profile may never do.
 */
export const profileBlock = (profile: StudioProfile): string => {
  const lines = [
    profile.pageName?.trim() && `Page name: ${profile.pageName.trim()}`,
    profile.sells.value && `About the page: ${profile.sells.value}`,
    profile.voice.value && `Voice: ${profile.voice.value}`,
    profile.contact.value && `Contact: ${profile.contact.value}`,
    profile.language && `Language: ${profile.language}`,
    profile.commonQuestions.value.length > 0 &&
      `Questions customers ask:\n${profile.commonQuestions.value.map((q) => `- ${q}`).join("\n")}`,
  ].filter((line): line is string => typeof line === "string" && line !== "")
  const page = block(
    "PAGE_PROFILE",
    lines.length > 0 ? lines.join("\n") : "(empty)",
  )
  return profile.instructions && profile.instructions.length > 0
    ? `${page}\n\n${ownerInstructionsBlock(profile.instructions)}`
    : page
}

/**
 * One model call that must answer with a JSON object. No tools, no provider
 * storage, the answer is only returned. A malformed answer comes back as
 * `undefined` for the caller to turn into {@link PostStudioOutputError}; a
 * provider failure throws a `PostWriterProviderError`, and an answer with no
 * text, or a text cut off by the token limit that cannot be read, a
 * `PostStudioOutputError` with the finish reason and token usage (see
 * `textOfAnswer`).
 */
export async function askForJson(props: {
  maxOutputTokens: number
  model: LanguageModel
  prompt: string
  schema: z.ZodType
  signal?: AbortSignal
}): Promise<unknown> {
  const { facts, text } = await textOfAnswer(props.model, () =>
    generateText({
      abortSignal: props.signal,
      maxOutputTokens: answerTokenBudget(props.model, props.maxOutputTokens),
      maxRetries: 0,
      model: props.model,
      output: Output.object({ schema: props.schema }),
      prompt: props.prompt,
      ...quickAnswerSettings(props.model),
      system: STUDIO_SYSTEM_PROMPT,
      temperature: POST_WRITER_TEMPERATURE,
    }),
  )
  const answer = parseJsonLoose(stripCodeFence(text))
  if (answer === undefined && facts.finishReason === "length") {
    // Cut off by the token limit: asking again with the same budget would be cut off again.
    throw new PostStudioOutputError("the answer was cut off", facts)
  }
  return answer
}

/**
 * The model, reporting every provider call that answered (`paid`). One studio
 * operation can make two calls (it asks again when the first answer cannot be
 * used), so charging is counted here, where each call is made, and not once
 * per operation. A call that failed at the provider is not reported. Only a
 * model object can be wrapped, so a model given by name is a type error.
 */
export const reportingPaidCalls = (
  model: Exclude<LanguageModel, string>,
  paid: () => void,
): LanguageModel =>
  wrapLanguageModel({
    middleware: {
      wrapGenerate: async ({ doGenerate, params }) => {
        const sent = !params.abortSignal?.aborted
        try {
          const result = await doGenerate()
          paid()
          return result
        } catch (error) {
          // Given up while the provider was working: it may charge for it.
          if (sent && params.abortSignal?.aborted) {
            paid()
          }
          throw error
        }
      },
    },
    model,
  })

/** Cuts at the last word that fits `max` characters, so a text never ends in half a word. */
export const cutAtWord = (text: string, max: number): string => {
  if (text.length <= max) {
    return text
  }
  const head = text.slice(0, max)
  const lastSpace = head.lastIndexOf(" ")
  return (lastSpace > 0 ? head.slice(0, lastSpace) : head).trimEnd()
}

/**
 * One answer, asked again once when it is not clean. `isUsable` is the shape
 * the caller cannot work without (a count of items); `isClean` is the rest
 * (texts within their limits), which the caller can also repair itself. The
 * second answer replaces the first only when it is usable, so a retry never
 * throws away a usable first answer. `null` when neither answer is usable.
 */
export async function answerWithOneRetry<T>(props: {
  first: T | null
  isClean: (answer: T) => boolean
  isUsable: (answer: T) => boolean
  read: () => Promise<T | null>
  signal?: AbortSignal
}): Promise<T | null> {
  const usableFirst =
    props.first && props.isUsable(props.first) ? props.first : null
  if (usableFirst && props.isClean(usableFirst)) {
    return usableFirst
  }
  const second = await retryKeepingFirst({
    first: usableFirst,
    retry: props.read,
    signal: props.signal,
  })
  return second && props.isUsable(second) ? second : usableFirst
}

/**
 * A model call's provider or output failure, in the shape the post guard
 * remembers (`PostAiProviderFailure`). The one place that maps them.
 */
export const asProviderFailure = async <T>(
  call: () => Promise<T>,
): Promise<T> => {
  try {
    return await call()
  } catch (error) {
    if (
      error instanceof PostStudioOutputError ||
      error instanceof PostWriterProviderError
    ) {
      throw new PostAiProviderFailure(error.code, error)
    }
    throw error
  }
}

/** The length asked for; the characters it means come from the network lines. */
export const LENGTH_RULES: Record<PostLength, string> = {
  long: "Make every version long and detailed, as the aim of its network line says.",
  short:
    "Keep every version short: a few sentences, as the aim of its network line says.",
}
