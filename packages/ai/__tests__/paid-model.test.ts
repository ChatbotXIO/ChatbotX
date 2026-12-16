import { APICallError } from "ai"
import { MockLanguageModelV4 } from "ai/test"
import { describe, expect, test, vi } from "vitest"
import { reportingPaidCalls, suggestIdeas } from "../src/server/post-studio"
import { factsForBrief, postStudioBriefs } from "./fixtures/post-studio-briefs"

const salted = postStudioBriefs[0]
const ideasProps = (model: Parameters<typeof suggestIdeas>[0]["model"]) => ({
  claimFacts: factsForBrief(salted),
  excludeTitles: [],
  model,
  occasions: salted.occasions,
  profile: salted.profile,
  sources: salted.sources,
})

const answered = (text: string) => ({
  content: [{ text, type: "text" as const }],
  finishReason: { raw: "stop", unified: "stop" as const },
  usage: {
    inputTokens: { cacheRead: 0, cacheWrite: 0, noCache: 1, total: 1 },
    outputTokens: { reasoning: 0, text: 1, total: 1 },
  },
  warnings: [],
})

describe("reportingPaidCalls", () => {
  test("reports every provider call that answered, one per call and not per studio operation", async () => {
    const paid = vi.fn()
    // First call: an answer that does not hold 5 ideas. Second: a 429.
    const model = new MockLanguageModelV4({
      doGenerate: vi
        .fn()
        .mockResolvedValueOnce(answered('{"ideas":[]}'))
        .mockRejectedValueOnce(
          new APICallError({
            message: "slow down",
            requestBodyValues: {},
            statusCode: 429,
            url: "https://api.example.com",
          }),
        ),
    })

    await expect(
      suggestIdeas(ideasProps(reportingPaidCalls(model, paid))),
    ).rejects.toBeDefined()

    expect(model.doGenerateCalls).toHaveLength(2)
    expect(paid).toHaveBeenCalledTimes(1)
  })

  test("a call that fails at the provider is not reported", async () => {
    const paid = vi.fn()
    const model = new MockLanguageModelV4({
      doGenerate: vi.fn().mockRejectedValue(new Error("down")),
    })

    await expect(
      suggestIdeas(ideasProps(reportingPaidCalls(model, paid))),
    ).rejects.toBeDefined()

    expect(paid).not.toHaveBeenCalled()
  })
})
