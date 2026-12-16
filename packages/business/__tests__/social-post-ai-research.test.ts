import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  getProfile: vi.fn(),
  store: new Map<string, string>(),
}))

vi.mock("@chatbotx.io/redis", async () =>
  (await import("./helpers/post-ai-redis")).fakePostAiRedis(mocks.store),
)
vi.mock("@chatbotx.io/database/client", () => ({ db: {} }))
vi.mock("../src/social-post-ai/studio-shared", () => ({
  deadlineFor: (calls: number) => calls * 15,
  guardOf: ({ choice: _choice, ...guard }: { choice: unknown }) => guard,
  studioProfileOf: mocks.getProfile,
}))

const redis = await import("@chatbotx.io/redis")
const { RESEARCH_UNAVAILABLE_CODE, socialPostResearchService } = await import(
  "../src/social-post-ai/research.service"
)

const FOUND = {
  findings: [{ sourceIds: ["s1"], text: "Salted coffee is trending." }],
  sources: [{ id: "s1", title: "A", url: "https://a.vn" }],
}

const opsOf = (canResearch = true) => ({
  canResearch,
  research: vi.fn(async () => FOUND),
})
const runOf = (ops: ReturnType<typeof opsOf>, key = "k1") => ({
  actorId: "member-1",
  choice: null,
  idempotencyKey: key,
  prepare: async () => ops,
})
const research = (ops: ReturnType<typeof opsOf>, workspaceId = "ws-1") =>
  socialPostResearchService.research({
    publishDestinationId: "d1",
    query: "cà phê muối",
    run: runOf(ops),
    workspaceId,
  })

beforeEach(() => {
  mocks.store.clear()
  ;(redis as unknown as { __resetCounters: () => void }).__resetCounters()
  vi.clearAllMocks()
  mocks.getProfile.mockResolvedValue({ data: { language: null } })
})

describe("socialPostResearchService", () => {
  test("no search without the explicit call", () => {
    const ops = opsOf()

    expect(ops.research).not.toHaveBeenCalled()
  })

  test("an AI without web search answers researchUnavailable and pays nothing", async () => {
    const ops = opsOf(false)

    await expect(research(ops)).rejects.toMatchObject({
      code: RESEARCH_UNAVAILABLE_CODE,
      httpStatusCode: 409,
    })
    expect(ops.research).not.toHaveBeenCalled()
  })

  test("findings keep their source ids and are kept for the workspace", async () => {
    const result = await research(opsOf())

    expect(result).toMatchObject(FOUND)
    await expect(
      socialPostResearchService.find({
        researchId: result.researchId,
        workspaceId: "ws-1",
      }),
    ).resolves.toEqual(result)
  })

  test("an expired or other-workspace researchId is 404", async () => {
    const result = await research(opsOf())

    await expect(
      socialPostResearchService.find({
        researchId: result.researchId,
        workspaceId: "ws-2",
      }),
    ).rejects.toMatchObject({ httpStatusCode: 404 })
    await expect(
      socialPostResearchService.find({
        researchId: "missing",
        workspaceId: "ws-1",
      }),
    ).rejects.toMatchObject({ httpStatusCode: 404 })
  })

  test("the same key replays without a second paid call", async () => {
    const ops = opsOf()

    const first = await research(ops)
    const second = await research(ops)

    expect(second.researchId).toBe(first.researchId)
    expect(ops.research).toHaveBeenCalledTimes(1)
  })
})
