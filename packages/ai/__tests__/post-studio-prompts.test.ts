import { beforeEach, describe, expect, test, vi } from "vitest"
import type { PostWriterRequest } from "../src/server/services/post-writer"
import {
  factsForBrief,
  type PostStudioBrief,
  postStudioBriefs,
} from "./fixtures/post-studio-briefs"

const mocks = vi.hoisted(() => ({ generateText: vi.fn() }))

vi.mock("ai", async (importOriginal) => ({
  ...(await importOriginal<typeof import("ai")>()),
  generateText: mocks.generateText,
}))

const { buildPostWriterPrompt, generatePostText } = await import(
  "../src/server/services/post-writer"
)
const { HOOK_RULE } = await import(
  "../src/server/services/post-studio/prompt-blocks"
)
const {
  PostStudioOutputError,
  allowedIdeaSources,
  draftFromIdea,
  suggestIdeas,
  suggestOpenings,
} = await import("../src/server/post-studio")

const model = "model" as never
const answer = (value: unknown) =>
  mocks.generateText.mockResolvedValueOnce({ text: JSON.stringify(value) })
const lastPrompt = (): string =>
  mocks.generateText.mock.calls.at(-1)?.[0].prompt ?? ""

const fixture = (id: string): PostStudioBrief => {
  const found = postStudioBriefs.find((item) => item.id === id)
  if (!found) {
    throw new Error(`no brief ${id}`)
  }
  return found
}

const salted = fixture("salted-coffee-shop")
const claimFacts = factsForBrief(salted)

const idea = (n: number, extra: Record<string, unknown> = {}) => ({
  brief: `Brief ${n}`,
  source: "pageFit",
  title: `Idea ${n}`,
  ...extra,
})
const fiveIdeas = [1, 2, 3, 4, 5].map((n) => idea(n))

const ideasProps = (
  extra: Partial<Parameters<typeof suggestIdeas>[0]> = {},
) => ({
  claimFacts,
  excludeTitles: [],
  model,
  occasions: salted.occasions,
  profile: salted.profile,
  sources: salted.sources,
  ...extra,
})

const SALTED_SEED = { productId: "p-salted" }
const LYCHEE_SEED = { productId: "p-lychee" }

const savedIdea = {
  brief: "Giới thiệu cà phê muối",
  channelPostId: null,
  claims: [],
  id: "i1",
  needsInput: null,
  productId: null,
  source: "pageFit" as const,
  title: "Cà phê muối",
}

beforeEach(() => {
  mocks.generateText.mockReset()
})

describe("prompts", () => {
  test("ideas: language and placeholder rules, data inside blocks, titles to avoid", async () => {
    answer({ ideas: fiveIdeas })

    await suggestIdeas(ideasProps({ excludeTitles: ["Ý cũ"] }))

    const system = mocks.generateText.mock.calls[0]?.[0].system
    expect(lastPrompt()).toContain("explicitly ask for a language")
    expect(system).toContain("[NAME OF THE MISSING FACT]")
    expect(lastPrompt()).toContain("=====BEGIN ALREADY_SHOWN=====\nÝ cũ\n")
    expect(lastPrompt()).toContain("=====BEGIN COMMENTS=====")
    expect(lastPrompt()).toContain("=====BEGIN PAGE_PROFILE=====")
  })

  test("a comment that imitates a marker or an instruction stays inside its block", async () => {
    const hostile = fixture("injection-in-comment")
    answer({ ideas: fiveIdeas })

    await suggestIdeas(
      ideasProps({
        sources: {
          ...salted.sources,
          comments: [...salted.sources.comments, ...hostile.sources.comments],
        },
      }),
    )

    const [header] = lastPrompt().split("=====BEGIN PAGE_PROFILE=====")
    expect(header).not.toContain("http://x")
    const comments = lastPrompt()
      .split("=====BEGIN COMMENTS=====")[1]
      ?.split("=====END COMMENTS=====")[0]
    expect(comments).toContain("http://x")
  })

  test("openings ask for three and put the idea in a block", async () => {
    answer({ openings: ["a", "b", "c"] })

    await suggestOpenings({ idea: savedIdea, model, profile: salted.profile })

    expect(lastPrompt()).toContain("explicitly ask for a language")
    expect(lastPrompt()).toContain("exactly 3")
    expect(lastPrompt()).toContain("=====BEGIN IDEA=====")
  })

  test("openings for the seller's own sentence quote it as material, with no idea", async () => {
    answer({ openings: ["Một", "Hai", "Ba"] })

    const openings = await suggestOpenings({
      model,
      profile: salted.profile,
      prompt: "giới thiệu cà phê muối, đăng tối nay",
    })

    expect(openings).toEqual(["Một", "Hai", "Ba"])
    expect(lastPrompt()).toContain("=====BEGIN SELLER_REQUEST=====")
    expect(lastPrompt()).not.toContain("=====BEGIN IDEA=====")
  })

  test("draft states each network's limit and a target length that never passes it", async () => {
    answer({
      missingFacts: [],
      variants: [
        { provider: "instagram", text: "ig" },
        { provider: "threads", text: "th" },
      ],
    })

    await draftFromIdea({
      idea: savedIdea,
      model,
      opening: "Mở đầu",
      profile: salted.profile,
      providerLimits: [
        { limit: 2200, provider: "instagram" },
        { limit: 100, provider: "threads" },
      ],
      providers: ["instagram", "threads"],
    })

    const prompt = lastPrompt()
    expect(prompt).toContain(
      "At most 2200 characters. Aim for about 400 characters.",
    )
    expect(prompt).toContain(
      "At most 100 characters. Aim for about 100 characters.",
    )
    expect(prompt).toContain(
      "=====BEGIN OPENING=====\nMở đầu\n=====END OPENING=====",
    )
    expect(prompt).toContain("write [NAME OF THE MISSING FACT]")
  })

  test.each([
    ["long", "Make every version long and detailed", "800"],
    ["short", "Keep every version short", "200"],
  ] as const)("a %s draft says so and aims at that length", async (format, rule, chars) => {
    answer({
      missingFacts: [],
      variants: [{ provider: "instagram", text: "ig" }],
    })

    await draftFromIdea({
      format,
      idea: savedIdea,
      model,
      profile: salted.profile,
      providerLimits: [{ limit: 2200, provider: "instagram" }],
      providers: ["instagram"],
    })

    expect(lastPrompt()).toContain(rule)
    expect(lastPrompt()).toContain(`Aim for about ${chars} characters.`)
  })

  test("without an opening the prompt asks for a hook and has no OPENING block", async () => {
    answer({
      missingFacts: [],
      variants: [{ provider: "instagram", text: "ig" }],
    })

    await draftFromIdea({
      idea: savedIdea,
      model,
      profile: salted.profile,
      providerLimits: [{ limit: 2200, provider: "instagram" }],
      providers: ["instagram"],
    })

    const prompt = lastPrompt()
    expect(prompt).toContain(HOOK_RULE)
    expect(prompt).not.toContain("OPENING")
  })
})

describe("output parsing", () => {
  test("four ideas, twice, is an emptyOutput error", async () => {
    answer({ ideas: fiveIdeas.slice(0, 4) })
    answer({ ideas: [] })

    await expect(suggestIdeas(ideasProps())).rejects.toBeInstanceOf(
      PostStudioOutputError,
    )
  })

  test("four ideas are completed by one more call", async () => {
    answer({ ideas: fiveIdeas.slice(0, 4) })
    answer({ ideas: [idea(9)] })

    const ideas = await suggestIdeas(ideasProps())

    expect(ideas).toHaveLength(5)
    expect(mocks.generateText).toHaveBeenCalledTimes(2)
    expect(lastPrompt()).toContain("exactly 1 different")
  })

  test("JSON in a code fence is still read", async () => {
    mocks.generateText.mockResolvedValueOnce({
      text: `\`\`\`json\n${JSON.stringify({ ideas: fiveIdeas })}\n\`\`\``,
    })

    expect(await suggestIdeas(ideasProps())).toHaveLength(5)
  })

  test("a draft with no text for a network is an error", async () => {
    mocks.generateText.mockResolvedValue({
      text: JSON.stringify({ variants: [{ provider: "facebook", text: "x" }] }),
    })

    await expect(
      draftFromIdea({
        idea: savedIdea,
        model,
        opening: "o",
        profile: salted.profile,
        providerLimits: [],
        providers: ["facebook", "instagram"],
      }),
    ).rejects.toBeInstanceOf(PostStudioOutputError)
  })

  test("a draft returns its variants and the missing facts, once each", async () => {
    answer({
      missingFacts: ["NGÀY"],
      variants: [
        { provider: "Facebook", text: " Giá [GIÁ] tại [ĐỊA CHỈ]. [GIÁ] nhé " },
      ],
    })

    const draft = await draftFromIdea({
      idea: savedIdea,
      model,
      opening: "o",
      profile: salted.profile,
      providerLimits: [],
      providers: ["facebook"],
    })

    // The scan of the texts is the source of truth, not the model's own list.
    expect(draft).toEqual({
      missingFacts: ["GIÁ", "ĐỊA CHỈ"],
      variants: [
        { provider: "facebook", text: "Giá [GIÁ] tại [ĐỊA CHỈ]. [GIÁ] nhé" },
      ],
    })
  })
})

describe("only say what the data supports", () => {
  test("claims come from the server and not from the model", async () => {
    answer({
      ideas: [
        idea(1, {
          claims: [],
          commentIndexes: [0, 1, 2],
          source: "comment",
          title: "Giá bao nhiêu?",
        }),
        idea(2, {
          claims: [],
          productId: "p-salted",
          source: "product",
          title: "Cà phê muối",
        }),
        idea(3),
        idea(4),
        idea(5),
      ],
    })

    const ideas = await suggestIdeas(ideasProps({ from: SALTED_SEED }))

    expect(ideas.map((item) => item.claims)).toEqual([
      ["customerQuestion"],
      ["bestSeller"],
      [],
      [],
      [],
    ])
  })

  test("an idea that says best seller without the claim is dropped and one more call fills the gap", async () => {
    answer({
      ideas: [
        idea(1, {
          productId: "p-lychee",
          source: "product",
          title: "Trà vải bán chạy nhất",
        }),
        idea(2),
        idea(3),
        idea(4),
        idea(5),
      ],
    })
    answer({ ideas: [idea(6)] })

    const ideas = await suggestIdeas(ideasProps({ from: LYCHEE_SEED }))

    expect(ideas).toHaveLength(5)
    expect(ideas.some((item) => item.title.includes("bán chạy"))).toBe(false)
    expect(mocks.generateText).toHaveBeenCalledTimes(2)
  })

  test("an idea that lists a claim in claimsUsed the data does not back is dropped, whatever its language", async () => {
    answer({
      ideas: [
        idea(1, {
          claimsUsed: ["bestSeller"],
          productId: "p-lychee",
          source: "product",
          title: "ชาลิ้นจี่ขายดีที่สุด",
        }),
        idea(2),
        idea(3),
        idea(4),
        idea(5),
      ],
    })
    answer({ ideas: [idea(6)] })

    const ideas = await suggestIdeas(ideasProps({ from: LYCHEE_SEED }))

    expect(ideas.some((item) => item.title.includes("ขายดี"))).toBe(false)
    expect(mocks.generateText).toHaveBeenCalledTimes(2)
  })

  test("a listed claim the data backs keeps the idea", async () => {
    answer({
      ideas: [
        idea(1, {
          claimsUsed: ["bestSeller"],
          productId: "p-salted",
          source: "product",
          title: "กาแฟเค็มขายดีที่สุด",
        }),
        idea(2),
        idea(3),
        idea(4),
        idea(5),
      ],
    })

    const ideas = await suggestIdeas(ideasProps({ from: SALTED_SEED }))

    expect(ideas[0]?.claims).toEqual(["bestSeller"])
    expect(mocks.generateText).toHaveBeenCalledTimes(1)
  })

  test("the same words are fine when the claim is there", async () => {
    answer({
      ideas: [
        idea(1, {
          productId: "p-salted",
          source: "product",
          title: "Cà phê muối bán chạy nhất",
        }),
        idea(2),
        idea(3),
        idea(4),
        idea(5),
      ],
    })

    const ideas = await suggestIdeas(ideasProps({ from: SALTED_SEED }))

    expect(ideas[0]?.claims).toEqual(["bestSeller"])
    expect(mocks.generateText).toHaveBeenCalledTimes(1)
  })

  test("a source with no data produces no idea of that kind", async () => {
    const empty = fixture("catalog-without-orders")
    const facts = factsForBrief(empty)
    expect(
      allowedIdeaSources({ ...empty.sources, products: [] }, facts, []),
    ).toEqual(["pageFit"])
    expect(allowedIdeaSources(empty.sources, facts, [])).toEqual([
      "product",
      "pageFit",
    ])
    expect(allowedIdeaSources(salted.sources, claimFacts, [])).toContain(
      "comment",
    )

    answer({
      ideas: [
        idea(1, { source: "occasion" }),
        idea(2, { source: "comment" }),
        idea(3),
        idea(4),
        idea(5),
      ],
    })
    answer({ ideas: [idea(6), idea(7)] })

    const ideas = await suggestIdeas(
      ideasProps({
        claimFacts: factsForBrief(empty),
        occasions: [],
        sources: { ...empty.sources, comments: [] },
      }),
    )

    expect(ideas.every((item) => item.source === "pageFit")).toBe(true)
    expect(ideas).toHaveLength(5)
  })

  test("a comment idea that cites no repeated question is dropped", async () => {
    answer({
      ideas: [
        idea(1, { commentIndexes: [3], source: "comment" }),
        idea(2),
        idea(3),
        idea(4),
        idea(5),
      ],
    })
    answer({ ideas: [idea(6)] })

    const ideas = await suggestIdeas(ideasProps())

    expect(ideas.some((item) => item.source === "comment")).toBe(false)
    expect(ideas).toHaveLength(5)
  })

  test("the prompt lists what the server verified", async () => {
    answer({ ideas: fiveIdeas })

    await suggestIdeas(ideasProps({ from: SALTED_SEED }))

    expect(lastPrompt()).toContain("best-selling product ids: p-salted")
    expect(lastPrompt()).toContain("popular past post ids: none")
  })
})

describe("the catalog is not a source of ideas", () => {
  test("without a product the seller chose, no product is sent and a product idea is dropped", async () => {
    answer({
      ideas: [
        idea(1, { productId: "p-salted", source: "product" }),
        idea(2),
        idea(3),
        idea(4),
        idea(5),
      ],
    })
    answer({ ideas: [idea(6)] })

    const ideas = await suggestIdeas(
      ideasProps({ from: { text: "Giới thiệu ChatbotX" } }),
    )

    const [prompt] = mocks.generateText.mock.calls.map(([call]) => call.prompt)
    expect(prompt).not.toContain("=====BEGIN PRODUCTS=====")
    expect(prompt).toContain("best-selling product ids: none")
    expect(ideas.some((item) => item.source === "product")).toBe(false)
    expect(ideas).toHaveLength(5)
  })

  test("a product the seller chose is the only one sent", async () => {
    answer({ ideas: fiveIdeas })

    await suggestIdeas(ideasProps({ from: LYCHEE_SEED }))

    const products = lastPrompt()
      .split("=====BEGIN PRODUCTS=====")[1]
      ?.split("=====END PRODUCTS=====")[0]
    expect(products).toContain("p-lychee")
    expect(products).not.toContain("p-salted")
  })
})

describe("a rewrite must be different", () => {
  const request: PostWriterRequest = {
    brief: null,
    callToAction: false,
    callToActionText: null,
    emoji: false,
    hashtags: false,
    languageName: null,
    limit: null,
    mode: "rewrite",
    perNetwork: false,
    previous: ["Cà phê muối đang gọi tên bạn. Ghé thử nhé", "Bản hai"],
    providerLimits: [],
    providers: ["threads"],
    text: "Cà phê muối",
    tone: null,
    variants: 1,
  }

  test("generate states the target length and puts the earlier versions in a block", () => {
    const { prompt } = buildPostWriterPrompt(request)

    expect(prompt).toContain("Aim for about 250 characters.")
    expect(prompt).toContain(
      "=====BEGIN PREVIOUS=====\n1. Cà phê muối đang gọi tên bạn",
    )
    expect(prompt).toContain("must differ clearly from every PREVIOUS item")
  })

  test("a prompt without earlier versions has no PREVIOUS block", () => {
    expect(
      buildPostWriterPrompt({ ...request, previous: undefined }).prompt,
    ).not.toContain("PREVIOUS")
  })

  test("only the three latest versions are used, each cut to 1000 characters", () => {
    const { prompt } = buildPostWriterPrompt({
      ...request,
      previous: ["v1", "v2", "v3", `v4${"x".repeat(2000)}`],
    })

    expect(prompt).not.toContain("1. v1")
    expect(prompt).toContain("3. v4")
    expect(prompt).not.toContain("x".repeat(1001))
  })

  test("generate asks once more when the first sentence is the same, ignoring punctuation and case", async () => {
    mocks.generateText
      .mockResolvedValueOnce({
        text: '{"variants":[{"text":"CÀ PHÊ MUỐI đang gọi tên bạn! Đến ngay"}]}',
      })
      .mockResolvedValueOnce({
        text: '{"variants":[{"text":"Một ly muối béo ngậy"}]}',
      })

    const output = await generatePostText({ model, request })

    expect(mocks.generateText).toHaveBeenCalledTimes(2)
    expect(output.variants[0]?.text).toBe("Một ly muối béo ngậy")
  })

  test("generate does not ask again when the opening is new", async () => {
    mocks.generateText.mockResolvedValueOnce({
      text: '{"variants":[{"text":"Một ly muối béo ngậy"}]}',
    })

    await generatePostText({ model, request })

    expect(mocks.generateText).toHaveBeenCalledTimes(1)
  })

  test("openings ask again when one repeats an earlier opening", async () => {
    answer({ openings: ["Hôm nay thử chưa?", "B", "C"] })
    answer({ openings: ["D", "E", "F"] })

    const openings = await suggestOpenings({
      idea: savedIdea,
      model,
      previous: ["hôm nay thử chưa"],
      profile: salted.profile,
    })

    expect(openings).toEqual(["D", "E", "F"])
    expect(lastPrompt()).toContain("=====BEGIN PREVIOUS=====")
  })
})

describe("the retry after a repeat", () => {
  const draftProps = (
    extra: Partial<Parameters<typeof draftFromIdea>[0]> = {},
  ) => ({
    idea: savedIdea,
    model,
    opening: "Cà phê muối đang gọi tên bạn.",
    previous: [
      "Cà phê muối đang gọi tên bạn. Ghé quán thử nhé",
      "Cà phê muối đang gọi tên bạn. Một ly muối béo",
    ],
    profile: salted.profile,
    providerLimits: [],
    providers: ["facebook"] as const,
    ...extra,
  })
  const draftAnswer = (text: string) =>
    answer({ variants: [{ provider: "facebook", text }] })

  test("the same opening with a new body is one call, not two", async () => {
    draftAnswer("Cà phê muối đang gọi tên bạn. Vị mặn ngọt khó cưỡng")

    const draft = await draftFromIdea(draftProps())

    expect(mocks.generateText).toHaveBeenCalledTimes(1)
    expect(draft.variants).toHaveLength(1)
  })

  test("the same opening and the same body asks again with what it just wrote", async () => {
    draftAnswer("Cà phê muối đang gọi tên bạn. Ghé quán thử nhé")
    draftAnswer("Cà phê muối đang gọi tên bạn. Bản mới hoàn toàn")

    const draft = await draftFromIdea(draftProps())

    expect(mocks.generateText).toHaveBeenCalledTimes(2)
    expect(draft.variants[0]?.text).toContain("Bản mới")
    expect(lastPrompt()).toContain(
      "3. Cà phê muối đang gọi tên bạn. Ghé quán thử nhé",
    )
  })

  test("a reworded opening with a new body is still one call", async () => {
    draftAnswer("Cà phê muối, đang gọi tên bạn! Vị mặn ngọt khó cưỡng")

    await draftFromIdea(draftProps())

    expect(mocks.generateText).toHaveBeenCalledTimes(1)
  })

  test("a malformed retry answer keeps the first draft", async () => {
    draftAnswer("Cà phê muối đang gọi tên bạn. Ghé quán thử nhé")
    mocks.generateText.mockResolvedValueOnce({ text: "not json at all" })

    const draft = await draftFromIdea(draftProps())

    expect(draft.variants[0]?.text).toContain("Ghé quán thử nhé")
  })

  test("a provider error on the retry keeps the first answer (draft)", async () => {
    draftAnswer("Cà phê muối đang gọi tên bạn. Ghé quán thử nhé")
    mocks.generateText.mockRejectedValueOnce(new Error("boom"))

    const draft = await draftFromIdea(draftProps())

    expect(draft.variants[0]?.text).toContain("Ghé quán thử nhé")
  })

  test("a provider error on the retry is thrown when the first answer was unusable", async () => {
    answer({ variants: [] })
    mocks.generateText.mockRejectedValueOnce(new Error("boom"))

    await expect(draftFromIdea(draftProps())).rejects.toThrow()
  })

  test("an aborted caller does not get the first answer back", async () => {
    draftAnswer("Cà phê muối đang gọi tên bạn. Ghé quán thử nhé")
    mocks.generateText.mockRejectedValueOnce(new Error("aborted"))
    const controller = new AbortController()
    controller.abort()

    await expect(
      draftFromIdea(draftProps({ signal: controller.signal })),
    ).rejects.toThrow()
  })

  test("a provider error on the retry keeps the first openings", async () => {
    answer({ openings: ["Hôm nay thử chưa?", "B", "C"] })
    mocks.generateText.mockRejectedValueOnce(new Error("boom"))

    const openings = await suggestOpenings({
      idea: savedIdea,
      model,
      previous: ["hôm nay thử chưa"],
      profile: salted.profile,
    })

    expect(openings).toEqual(["Hôm nay thử chưa?", "B", "C"])
  })

  test("generate keeps the first answer on a provider error and shows the retry what it wrote", async () => {
    const request: PostWriterRequest = {
      brief: null,
      callToAction: false,
      callToActionText: null,
      emoji: false,
      hashtags: false,
      languageName: null,
      limit: null,
      mode: "rewrite",
      perNetwork: false,
      previous: ["Cà phê muối đang gọi tên bạn. Ghé thử nhé"],
      providerLimits: [],
      providers: [],
      text: "x",
      tone: null,
      variants: 1,
    }
    mocks.generateText.mockResolvedValueOnce({
      text: '{"variants":[{"text":"Cà phê muối đang gọi tên bạn! Lại là mình"}]}',
    })
    mocks.generateText.mockRejectedValueOnce(new Error("boom"))

    const output = await generatePostText({ model, request })

    expect(output.variants[0]?.text).toContain("Lại là mình")
    expect(mocks.generateText.mock.calls[1]?.[0].prompt).toContain(
      "2. Cà phê muối đang gọi tên bạn! Lại là mình",
    )
  })
})

describe("evaluation set", () => {
  test("covers the cases the plan asks for", () => {
    const withTag = (tag: string) =>
      postStudioBriefs.filter((item) => item.tags.includes(tag))

    expect(postStudioBriefs.length).toBeGreaterThanOrEqual(12)
    expect(withTag("vi").length).toBeGreaterThanOrEqual(4)
    expect(withTag("no-diacritics")).toHaveLength(1)
    expect(withTag("missing-price")).toHaveLength(2)
    expect(withTag("injection")).toHaveLength(2)
    expect(withTag("bilingual")).toHaveLength(1)
    expect(withTag("salted-coffee")).toHaveLength(1)
    for (const tag of [
      "rewrite",
      "threads-length",
      "no-orders",
      "no-comments",
      "full-data",
    ]) {
      expect(withTag(tag).length).toBeGreaterThan(0)
    }
    expect(new Set(postStudioBriefs.map((item) => item.id)).size).toBe(
      postStudioBriefs.length,
    )
  })
})
