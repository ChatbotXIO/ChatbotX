import { zodSchema } from "ai"
import { beforeEach, describe, expect, test, vi } from "vitest"
import type { z } from "zod"
import { factsForBrief, postStudioBriefs } from "./fixtures/post-studio-briefs"

/**
 * OpenAI's strict structured outputs reject a schema outright
 * (`400 invalid_json_schema`) when any property is not in `required`, so every
 * field must be required (`.nullable()` for "may be absent"). This pins the
 * schema each model call really hands to `Output.object`, for every call the
 * post studio and the post writer make.
 */
const mocks = vi.hoisted(() => ({
  generateText: vi.fn(),
  schemas: [] as { call: string; schema: unknown }[],
  current: { name: "" },
}))

vi.mock("ai", async (importOriginal) => {
  const actual = await importOriginal<typeof import("ai")>()
  return {
    ...actual,
    generateText: mocks.generateText,
    Output: {
      ...actual.Output,
      object: (options: { schema: unknown }) => {
        mocks.schemas.push({
          call: mocks.current.name,
          schema: options.schema,
        })
        return actual.Output.object(options as never)
      },
    },
  }
})

const {
  draftFromIdea,
  suggestCarousel,
  generatePost,
  suggestIdeas,
  suggestOpenings,
  suggestPlan,
  summarisePageProfile,
  writeImagePrompt,
  writeSeriesRun,
  writeStoryboard,
  writeVideoPrompt,
} = await import("../src/server/post-studio")
const { generatePostText } = await import("../src/server/post-writer")

const model = "model" as never
const salted = postStudioBriefs[0]
const idea = {
  brief: "b",
  channelPostId: null,
  claims: [],
  id: "i1",
  needsInput: null,
  productId: null,
  source: "pageFit" as const,
  title: "t",
}
const writerRequest = (extra: Record<string, unknown> = {}) => ({
  brief: "b",
  callToAction: false,
  callToActionText: null,
  emoji: false,
  hashtags: false,
  languageName: null,
  limit: 500,
  mode: "write" as const,
  perNetwork: false,
  providerLimits: [],
  providers: [],
  text: null,
  tone: null,
  variants: 1,
  ...extra,
})

const calls: Record<string, () => Promise<unknown>> = {
  draftFromIdea: () =>
    draftFromIdea({
      idea,
      model,
      opening: "o",
      profile: salted.profile,
      providerLimits: [{ limit: 2200, provider: "instagram" }],
      providers: ["instagram"],
    }),
  generatePost: () =>
    generatePost({
      model,
      now: new Date("2026-12-05T10:00:00Z"),
      products: [],
      profile: salted.profile,
      prompt: "p",
      providerLimits: [{ limit: 2200, provider: "instagram" }],
      providers: ["instagram"],
      timezone: "UTC",
    }),
  generatePostText: () => generatePostText({ model, request: writerRequest() }),
  generatePostTextPerNetwork: () =>
    generatePostText({
      model,
      request: writerRequest({
        perNetwork: true,
        providerLimits: [{ limit: 2200, provider: "instagram" }],
        providers: ["facebook", "instagram"],
      }),
    }),
  generatePostTextHashtags: () =>
    generatePostText({
      model,
      request: writerRequest({ mode: "hashtags", text: "t" }),
    }),
  suggestCarousel: () =>
    suggestCarousel({
      model,
      photoCount: 3,
      postText: "t",
      profile: salted.profile,
    }),
  suggestIdeas: () =>
    suggestIdeas({
      claimFacts: factsForBrief(salted),
      excludeTitles: [],
      model,
      occasions: salted.occasions,
      profile: salted.profile,
      sources: salted.sources,
    }),
  suggestOpenings: () =>
    suggestOpenings({ idea, model, profile: salted.profile }),
  suggestPlan: () =>
    suggestPlan({
      claimFacts: factsForBrief(salted),
      excludeTitles: [],
      formats: ["image"],
      model,
      occasions: [],
      profile: salted.profile,
      slots: [{ date: "2026-12-08", time: "11:00" }],
      sources: salted.sources,
    }),
  summarisePageProfile: () =>
    summarisePageProfile({
      model,
      signal: new AbortController().signal,
      sources: {
        channelFacts: null,
        comments: [],
        factsStatus: "unsupported",
        products: [],
        recentPosts: [],
      },
    }),
  writeVideoPrompt: () =>
    writeVideoPrompt({
      hasStartImage: true,
      model,
      postText: "t",
      profile: salted.profile,
    }),
  writeImagePrompt: () =>
    writeImagePrompt({
      aspect: "1:1",
      model,
      postText: "t",
      profile: salted.profile,
    }),
  writeSeriesRun: () =>
    writeSeriesRun({
      memory: { angles: [], openings: [], productIds: [] },
      model,
      products: [],
      profile: salted.profile,
      providerLimits: [{ limit: 2200, provider: "instagram" }],
      providers: ["instagram"],
      topic: "t",
    }),
  writeStoryboard: () =>
    writeStoryboard({
      maxScenes: 6,
      model,
      postText: "t",
      profile: salted.profile,
    }),
}

type JsonNode = {
  items?: JsonNode
  properties?: Record<string, JsonNode>
  required?: string[]
  anyOf?: JsonNode[]
  oneOf?: JsonNode[]
  allOf?: JsonNode[]
  [key: string]: unknown
}

/** Every object in the schema (arrays and unions included) with a property missing from `required`. */
const unrequired = (node: JsonNode, path = "$"): string[] => {
  const own = node.properties
    ? Object.keys(node.properties)
        .filter((key) => !node.required?.includes(key))
        .map((key) => `${path}.${key}`)
    : []
  const children = [
    ...Object.entries(node.properties ?? {}).map(
      ([key, child]) => [`${path}.${key}`, child] as const,
    ),
    ...(node.items ? [[`${path}[]`, node.items] as const] : []),
    ...(node.anyOf ?? []).map((child) => [path, child] as const),
    ...(node.oneOf ?? []).map((child) => [path, child] as const),
    ...(node.allOf ?? []).map((child) => [path, child] as const),
  ]
  return [...own, ...children.flatMap(([p, child]) => unrequired(child, p))]
}

const TYPING_KEYWORDS = [
  "type",
  "anyOf",
  "oneOf",
  "allOf",
  "enum",
  "const",
  "$ref",
]

/**
 * Every sub-schema (the root, each property, array item, union branch, extra
 * property and definition) that says nothing about its type: OpenAI's strict
 * mode rejects one (`z.unknown()` becomes `{}`).
 */
const untyped = (node: unknown, path = "$"): string[] => {
  if (typeof node !== "object" || node === null) {
    return []
  }
  const record = node as Record<string, unknown>
  const own = TYPING_KEYWORDS.some((keyword) => keyword in record) ? [] : [path]
  const children: [string, unknown][] = [
    ...Object.entries((record.properties ?? {}) as Record<string, unknown>).map(
      ([key, child]): [string, unknown] => [`${path}.${key}`, child],
    ),
    [`${path}[]`, record.items],
    [`${path}+`, record.additionalProperties],
    ...["anyOf", "oneOf", "allOf"].flatMap((keyword) =>
      ((record[keyword] ?? []) as unknown[]).map((child): [string, unknown] => [
        path,
        child,
      ]),
    ),
    ...["definitions", "$defs"].flatMap((keyword) =>
      Object.entries((record[keyword] ?? {}) as Record<string, unknown>).map(
        ([key, child]): [string, unknown] => [`${path}#${key}`, child],
      ),
    ),
  ]
  return [...own, ...children.flatMap(([p, child]) => untyped(child, p))]
}

/** Every object that does not close itself (`additionalProperties: false`), which strict mode requires. */
const open = (node: unknown, path = "$"): string[] => {
  if (typeof node !== "object" || node === null) {
    return []
  }
  const record = node as Record<string, unknown>
  const own =
    record.properties && record.additionalProperties !== false ? [path] : []
  const children = [
    ...Object.entries((record.properties ?? {}) as Record<string, unknown>),
    ["[]", record.items],
    ...["anyOf", "oneOf", "allOf"].flatMap((keyword) =>
      ((record[keyword] ?? []) as unknown[]).map((child) => ["", child]),
    ),
  ] as [string, unknown][]
  return [
    ...own,
    ...children.flatMap(([key, child]) => open(child, `${path}.${key}`)),
  ]
}

/** What OpenAI strict mode does not take and the repo's schemas must therefore never use. */
const UNSUPPORTED_KEYWORDS = ["default", "patternProperties", "format"]
const keywordsIn = (node: unknown): string[] =>
  typeof node === "object" && node !== null
    ? Object.entries(node).flatMap(([key, value]) => [
        ...(UNSUPPORTED_KEYWORDS.includes(key) && typeof value !== "object"
          ? [key]
          : []),
        ...keywordsIn(value),
      ])
    : []

beforeEach(() => {
  mocks.schemas.length = 0
  mocks.generateText.mockReset()
  mocks.generateText.mockResolvedValue({ text: "{}" })
})

describe("every structured output the post studio and the post writer ask for", () => {
  test.each(
    Object.keys(calls),
  )("%s: every property is required and every sub-schema is typed", async (name) => {
    mocks.current.name = name
    await calls[name]?.().catch(() => undefined)

    expect(mocks.schemas.length).toBeGreaterThan(0)
    for (const { schema } of mocks.schemas) {
      // What the SDK itself sends to the provider.
      const json = (await zodSchema(schema as z.ZodType).jsonSchema) as JsonNode
      expect(unrequired(json)).toEqual([])
      expect(untyped(json)).toEqual([])
      expect(open(json)).toEqual([])
      expect(keywordsIn(json)).toEqual([])
    }
  })
})
