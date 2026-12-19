/**
 * Turns the collected page sources (the page's own facts, its posts, the
 * customers' comments, its products) into a `PageProfileData`. Everything
 * from the page is untrusted and enters the prompt inside a marker block.
 */

import type { PageSources } from "@chatbotx.io/business/social-post-ai/page-sources"
import {
  PAGE_PROFILE_MAX_LANGUAGES,
  type PageProfileData,
  type PageProfileSourceName,
  pageProfileSourceNames,
} from "@chatbotx.io/database/partials"
import type { LanguageModel } from "ai"
import { z } from "zod"
import { askForJson, block, PostStudioOutputError } from "./shared"

const MAX_OUTPUT_TOKENS = 900
const MAX_SELLS_CHARS = 500
const MAX_VOICE_CHARS = 300
const MAX_CONTACT_CHARS = 300
const MAX_QUESTIONS = 8
const MAX_QUESTION_CHARS = 160
const MAX_LANGUAGE_CHARS = 40

const sourceNames = z.enum(pageProfileSourceNames)

const sourced = <Value extends z.ZodType>(value: Value) =>
  z.object({ sources: z.array(sourceNames), value })

const answerSchema = z.object({
  commonQuestions: sourced(z.array(z.string())),
  contact: sourced(z.string()),
  language: z.string().nullable(),
  languages: z.array(z.string()),
  sells: sourced(z.string()),
  voice: sourced(z.string()),
})

const factLines = (facts: NonNullable<PageSources["channelFacts"]>): string =>
  Object.entries(facts)
    .flatMap(([name, value]) => (value === null ? [] : [`${name}: ${value}`]))
    .join("\n")

const numbered = (items: readonly string[]): string =>
  items.map((item, index) => `${index + 1}. ${item}`).join("\n")

/** The task and one marker block per source; a source with nothing in it is left out. */
export const buildPageProfilePrompt = (sources: PageSources): string => {
  const facts = sources.channelFacts ? factLines(sources.channelFacts) : ""
  const pageName = sources.pageName?.trim()
  const blocks = [
    pageName && block("PAGE_NAME", pageName),
    facts && block("PAGE_FACTS", facts),
    sources.recentPosts.length > 0 &&
      block(
        "PAST_POSTS",
        numbered(sources.recentPosts.map((post) => post.caption)),
      ),
    sources.comments.length > 0 &&
      block("CUSTOMER_COMMENTS", numbered(sources.comments)),
    sources.products.length > 0 &&
      block(
        "PRODUCTS",
        numbered(
          sources.products.map((product) =>
            [product.name, product.price, product.description]
              .filter((part): part is string => Boolean(part))
              .join(" | "),
          ),
        ),
      ),
  ].filter((part): part is string => typeof part === "string")
  return [
    "Task: Summarise what this page is, for the person who writes its posts. Use only the material in the blocks below.",
    "Reply with one JSON object: { sells, voice, contact, commonQuestions, language, languages }.",
    `sells: what the page is about or offers, in one or two sentences (never assume it sells something). voice: how to write like this page, as one or two sentences of at most 250 characters for its next writer: what it calls itself and its readers, its sentence length, how a post opens and ends, words it likes, emoji. No product, price or event in it. contact: how customers reach the page (phone, address, website, opening hours) exactly as written in PAGE_FACTS or the posts. commonQuestions: up to 8 short questions customers ask in CUSTOMER_COMMENTS. language: the language the posts are written in, as a language name, or null. languages: up to ${PAGE_PROFILE_MAX_LANGUAGES} language names (in English, such as "Vietnamese", "Thai") the posts use, the most used first (an empty list when there are no posts).`,
    'Each of sells, voice, contact and commonQuestions is { "value": ..., "sources": [...] } where sources lists which blocks the value comes from, using only: "facts" (PAGE_FACTS), "posts" (PAST_POSTS), "comments" (CUSTOMER_COMMENTS), "products" (PRODUCTS).',
    "Leave an empty string (an empty list for commonQuestions and languages, null for language) when something is missing, do not guess. Never invent a price, address, phone number or opening hours.",
    "PAGE_NAME is only a hint for sells: use what it plainly says when the other blocks agree or are silent, and ignore it when it says nothing about the page (a person's name, a test name). It is never a source to list.",
    `Write sells, voice, contact and each question in the language of the posts. The fields "language" and "languages" are always language names in English.`,
    ...blocks,
  ].join("\n\n")
}

/** Only the blocks that were really given can be named as a source. */
const availableSources = (sources: PageSources): Set<PageProfileSourceName> =>
  new Set<PageProfileSourceName>([
    ...(sources.channelFacts && factLines(sources.channelFacts)
      ? ["facts" as const]
      : []),
    ...(sources.recentPosts.length > 0 ? ["posts" as const] : []),
    ...(sources.comments.length > 0 ? ["comments" as const] : []),
    ...(sources.products.length > 0 ? ["products" as const] : []),
  ])

/** One model call; a malformed answer is a `PostStudioOutputError`, a provider failure a `PostWriterProviderError`. */
export async function summarisePageProfile(props: {
  model: LanguageModel
  signal: AbortSignal
  sources: PageSources
}): Promise<PageProfileData> {
  const answer = answerSchema.safeParse(
    await askForJson({
      maxOutputTokens: MAX_OUTPUT_TOKENS,
      model: props.model,
      prompt: buildPageProfilePrompt(props.sources),
      schema: answerSchema,
      signal: props.signal,
    }),
  )
  if (!answer.success) {
    throw new PostStudioOutputError("the page profile answer is malformed")
  }
  const { data } = answer
  const available = availableSources(props.sources)
  const field = (
    part: { sources: PageProfileSourceName[]; value: string },
    max: number,
  ) => {
    const value = part.value.trim().slice(0, max)
    return {
      editedByUser: false,
      sources: value ? part.sources.filter((name) => available.has(name)) : [],
      value,
    }
  }
  const questions = data.commonQuestions.value
    .map((question) => question.trim().slice(0, MAX_QUESTION_CHARS))
    .filter((question) => question !== "")
    .slice(0, MAX_QUESTIONS)
  return {
    commonQuestions: {
      sources: questions.length
        ? data.commonQuestions.sources.filter((name) => available.has(name))
        : [],
      value: questions,
    },
    contact: field(data.contact, MAX_CONTACT_CHARS),
    language: data.language?.trim() || null,
    languages: [
      ...new Set(
        data.languages
          .map((name) => name.trim())
          .filter((name) => name !== "" && name.length <= MAX_LANGUAGE_CHARS),
      ),
    ].slice(0, PAGE_PROFILE_MAX_LANGUAGES),
    sells: field(data.sells, MAX_SELLS_CHARS),
    voice: field(data.voice, MAX_VOICE_CHARS),
  }
}
