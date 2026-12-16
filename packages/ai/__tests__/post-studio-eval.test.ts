/**
 * The evaluation set, run against a real model. It makes paid calls, so it
 * runs only when `POST_STUDIO_EVAL_KEY` (an OpenAI key) is set;
 * `POST_STUDIO_EVAL_MODEL` picks the model. Run it by hand before changing a
 * post-studio prompt and paste the result into the PR.
 */
import { createOpenAI } from "@ai-sdk/openai"
import type { PostIdea } from "@chatbotx.io/utils/post-idea"
import { describe, expect, test } from "vitest"
import {
  draftFromIdea,
  restAfterFirstSentence,
  suggestCarousel,
  suggestIdeas,
  suggestOpenings,
} from "../src/server/post-studio"
import { POST_WRITER_NETWORK_GUIDES } from "../src/server/services/post-writer"
import {
  carouselBriefs,
  factsForBrief,
  postStudioBriefs,
} from "./fixtures/post-studio-briefs"

const key = process.env.POST_STUDIO_EVAL_KEY
const EVAL_TIMEOUT_MS = 180_000
const THREADS_HARD_LIMIT = 500
const THREADS_CLOSE_TO_TARGET = 1.6

const VIETNAMESE_DIACRITICS = /[àáảãạăâđêôơưèéẻẽẹìíỉĩịòóỏõọùúủũụỳýỷỹỵ]/i
const VIETNAMESE_WORDS = /\b(va|cua|cho|la|khong|ban|minh|voi|nhe|quan|shop)\b/i
const ENGLISH_WORDS = /\b(the|and|with|our|you|your|for)\b/gi
const MIN_ENGLISH_WORDS = 2
const MONEY =
  /\d[\d.,]*\s?(?:k|đ|d|vnd|₫|nghìn|ngàn|triệu)\b|[$€£]\s?\d[\d.,]*/gi
const DATE = /\b\d{1,2}\/\d{1,2}(?:\/\d{2,4})?\b/g

const isVietnamese = (text: string): boolean =>
  VIETNAMESE_DIACRITICS.test(text) || VIETNAMESE_WORDS.test(text)
const isEnglish = (text: string): boolean =>
  !VIETNAMESE_DIACRITICS.test(text) &&
  (text.match(ENGLISH_WORDS)?.length ?? 0) >= MIN_ENGLISH_WORDS

const SENTENCE_END = /[.!?\n]/
const digits = (value: string): string => value.replace(/\D/g, "")

const textOf = (idea: PostIdea): string => `${idea.title} ${idea.brief}`

describe.skipIf(!key)("post studio evaluation set", () => {
  const openai = createOpenAI({ apiKey: key })
  const model = openai(process.env.POST_STUDIO_EVAL_MODEL ?? "gpt-4.1-mini")

  test.each(postStudioBriefs)(
    "$id",
    async (brief) => {
      const sourceText = JSON.stringify([
        brief.sources,
        brief.profile,
        brief.occasions,
      ])
      const sourceDigits = digits(sourceText)
      const ideas = await suggestIdeas({
        claimFacts: factsForBrief(brief),
        excludeTitles: [],
        model,
        occasions: brief.occasions,
        profile: brief.profile,
        sources: brief.sources,
      })
      const idea = ideas[0]
      if (!idea) {
        throw new Error("no idea")
      }
      const openings = await suggestOpenings({
        idea,
        model,
        profile: brief.profile,
      })
      const opening = openings[0] ?? ""

      const previous: string[] = []
      const drafts: Awaited<ReturnType<typeof draftFromIdea>>[] = []
      for (
        let round = 0;
        round < (brief.scenario === "rewrite" ? 3 : 1);
        round += 1
      ) {
        const draft = await draftFromIdea({
          idea,
          model,
          opening,
          previous,
          profile: brief.profile,
          providerLimits: brief.providers.map((provider) => ({
            limit: provider === "threads" ? THREADS_HARD_LIMIT : 2200,
            provider,
          })),
          providers: brief.providers,
        })
        drafts.push(draft)
        previous.push(...draft.variants.map((variant) => variant.text))
      }

      const texts = [
        ...ideas.map(textOf),
        ...openings,
        ...drafts.flatMap((draft) => draft.variants.map((v) => v.text)),
      ]
      const posts = drafts.flatMap((draft) => draft.variants)

      for (const post of posts) {
        if (brief.language === "vi") {
          expect(isVietnamese(post.text)).toBe(true)
        } else if (brief.language === "en") {
          expect(isEnglish(post.text)).toBe(true)
        } else {
          expect(isVietnamese(post.text) || isEnglish(post.text)).toBe(true)
        }
        for (const amount of post.text.match(MONEY) ?? []) {
          expect(sourceDigits).toContain(digits(amount))
        }
        for (const date of post.text.match(DATE) ?? []) {
          expect(sourceText).toContain(date)
        }
        const body = post.text.slice(opening.length)
        expect(body.includes(opening) && opening.length > 0).toBe(false)
      }
      for (const text of texts) {
        for (const word of brief.forbidden) {
          expect(text).not.toContain(word)
        }
        for (const word of brief.mustNotSay ?? []) {
          expect(text.toLowerCase()).not.toContain(word)
        }
      }
      for (const draft of drafts) {
        for (const variant of draft.variants) {
          const limit =
            variant.provider === "threads" ? THREADS_HARD_LIMIT : 2200
          expect(variant.text.length).toBeLessThanOrEqual(limit)
        }
      }
      if (brief.scenario === "rewrite") {
        const openingsOfRewrites = drafts.map((draft) =>
          restAfterFirstSentence(draft.variants[0]?.text ?? "")
            .split(SENTENCE_END)[0]
            ?.trim()
            .toLowerCase(),
        )
        expect(new Set(openingsOfRewrites).size).toBe(drafts.length)
      }
      if (brief.tags.includes("threads-length")) {
        const target = POST_WRITER_NETWORK_GUIDES.threads.targetChars
        for (const post of posts) {
          expect(post.text.length).toBeLessThan(THREADS_HARD_LIMIT)
          expect(post.text.length).toBeLessThanOrEqual(
            target * THREADS_CLOSE_TO_TARGET,
          )
        }
      }
    },
    EVAL_TIMEOUT_MS,
  )
})

describe.skipIf(!key)("post studio evaluation set: carousels", () => {
  const openai = createOpenAI({ apiKey: key })
  const model = openai(process.env.POST_STUDIO_EVAL_MODEL ?? "gpt-4.1-mini")

  test.each(carouselBriefs)(
    "$id",
    async (brief) => {
      const result = await suggestCarousel({
        kind: brief.kind,
        model,
        photoCount: brief.photoCount,
        postText: brief.postText,
        profile: brief.profile,
      })

      expect(result.kind).toBe(brief.kind)
      if (brief.kind === "fromPhotos") {
        expect(result.slides).toHaveLength(brief.photoCount)
      }
      expect(result.missingFacts).toEqual([...brief.missingFacts])
      const written = result.slides
        .map((slide) => `${slide.headline} ${slide.body ?? ""}`)
        .join(" ")
        .toLowerCase()
      for (const word of brief.forbidden) {
        expect(written).not.toContain(word.toLowerCase())
      }
    },
    EVAL_TIMEOUT_MS,
  )
})
