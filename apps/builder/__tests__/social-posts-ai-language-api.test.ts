import { describe, expect, test } from "vitest"
import {
  createAiSeriesRequest,
  updateAiSeriesRequest,
} from "@/features/social-posts/schema/ai-series"
import { pageProfileResource } from "@/features/social-posts-ai/page-profile-schema"
import {
  autoDraftRequest,
  createDraftPostRequest,
  createMediaRequest,
  createPlanRequest,
  draftFromIdeaRequest,
  getStatusResource,
  planResource,
  suggestCarouselRequest,
  suggestIdeasRequest,
  suggestOpeningsRequest,
  writeVideoPromptRequest,
} from "@/features/social-posts-ai/schema"

const idea = {
  brief: "b",
  channelPostId: null,
  claims: [],
  id: "i-1",
  needsInput: null,
  productId: null,
  source: "pageFit",
  title: "t",
}

// Every Posts AI procedure that writes takes the same optional `language`.
const writers = {
  autoDraft: [autoDraftRequest, {}],
  createDraftPost: [createDraftPostRequest, {}],
  createPlan: [createPlanRequest, {}],
  draftFromIdea: [draftFromIdeaRequest, { idea }],
  suggestCarousel: [suggestCarouselRequest, { text: "Post" }],
  suggestIdeas: [suggestIdeasRequest, {}],
  suggestOpenings: [suggestOpeningsRequest, { idea }],
  writeVideoPrompt: [writeVideoPromptRequest, { text: "Post" }],
  createMediaImage: [createMediaRequest, { kind: "image", text: "Post" }],
  createMediaVideo: [
    createMediaRequest,
    {
      kind: "video",
      scenes: [{ text: "a" }, { text: "b" }, { text: "c" }],
    },
  ],
} as const

describe("language on the Posts AI procedures", () => {
  test.each(Object.entries(writers))("%s takes a BCP-47 code, or none", (_, [
    schema,
    base,
  ]) => {
    const withCode = schema.safeParse({ ...base, language: "pt-BR" })
    expect(withCode.success).toBe(true)
    expect((withCode.data as { language?: string }).language).toBe("pt-BR")
    expect(schema.safeParse(base).success).toBe(true)
  })

  test.each(Object.entries(writers))("%s refuses a language name", (_, [
    schema,
    base,
  ]) => {
    expect(schema.safeParse({ ...base, language: "Japanese" }).success).toBe(
      false,
    )
  })

  test("an AI series takes a language on create and clears it with null on update", () => {
    const schedule = { kind: "daily", time: "09:00" }
    expect(
      createAiSeriesRequest.parse({ language: "ja", schedule, topic: "Tips" })
        .language,
    ).toBe("ja")
    expect(
      updateAiSeriesRequest.parse({ id: "1", language: null }).language,
    ).toBeNull()
    // A language alone is a change.
    expect(
      updateAiSeriesRequest.safeParse({ id: "1", language: "th" }).success,
    ).toBe(true)
  })

  test("the readers report the language: plan, page profile, status", () => {
    expect(planResource.shape.language.safeParse(null).success).toBe(true)
    expect(
      pageProfileResource.shape.languages.safeParse(["Vietnamese", "Thai"])
        .success,
    ).toBe(true)
    expect(getStatusResource.shape.pageLanguages.safeParse([]).success).toBe(
      true,
    )
  })
})
