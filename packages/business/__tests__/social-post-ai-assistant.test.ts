import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  assertRoom: vi.fn(),
  charge: vi.fn(),
  create: vi.fn(),
  defaultSignature: vi.fn(),
  emit: vi.fn(),
  findDestinations: vi.fn(),
  get: vi.fn(),
  list: vi.fn(),
  listDestinations: vi.fn(),
  profile: vi.fn(),
  store: new Map<string, string>(),
  timezone: vi.fn(),
}))

vi.mock("@chatbotx.io/redis", async () =>
  (await import("./helpers/post-ai-redis")).fakePostAiRedis(mocks.store),
)
vi.mock("@chatbotx.io/database/client", () => ({ db: {} }))
vi.mock("../src/social-post-ai/studio-shared", () => ({
  deadlineFor: (calls: number) => calls * 15,
  guardOf: ({ choice: _choice, ...guard }: { choice: unknown }) => guard,
  studioProfileOf: mocks.profile,
}))
vi.mock("../src/social-post-ai/service", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  findWorkspaceDestinations: mocks.findDestinations,
}))
vi.mock("../src/publish-destination/service", () => ({
  publishDestinationService: { list: mocks.listDestinations },
}))
vi.mock("../src/social-post/service", () => ({
  socialPostService: { create: mocks.create, get: mocks.get, list: mocks.list },
}))
vi.mock("../src/message-usage/service", () => ({
  messageUsageService: { assertRoom: mocks.assertRoom, charge: mocks.charge },
}))
vi.mock("../src/social-post-snippet/service", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  socialPostSnippetService: { signatureForNewPost: mocks.defaultSignature },
}))
vi.mock("../src/social-post/notify", () => ({
  emitSocialPostChanged: mocks.emit,
}))
vi.mock("../src/social-post/workspace-timezone", () => ({
  findWorkspaceTimezone: mocks.timezone,
}))

import type {
  AssistantProposalInput,
  AssistantTools as Tools,
} from "../src/social-post-ai/assistant.service"

const redis = await import("@chatbotx.io/redis")
const { ChatbotXException } = await import("../src/errors")
const { socialPostAssistantService } = await import(
  "../src/social-post-ai/assistant.service"
)

const W = "ws-1"
const NOW = new Date("2026-12-14T10:00:00Z")
const UPDATED = new Date("2026-12-14T09:00:00Z")
const post = (id: string) => ({
  id,
  scheduledAt: null,
  status: "draft",
  text: "Cà phê muối",
  updatedAt: UPDATED,
})
type Answer = { proposals: AssistantProposalInput[]; reply: string }

const opsOf = (play: (tools: Tools) => Promise<Answer>) => ({
  assistant: vi.fn((input: { tools: Tools }) => play(input.tools)),
})
const reply = (ops: ReturnType<typeof opsOf>, text = "Hi", key = "k1") =>
  socialPostAssistantService.reply({
    author: { createdById: "member-1", createdVia: "ui" },
    messages: [{ role: "user", text }],
    now: NOW,
    run: {
      actorId: "member-1",
      choice: null,
      idempotencyKey: key,
      prepare: async () => ops,
    },
    workspaceId: W,
  })

beforeEach(() => {
  mocks.store.clear()
  ;(redis as unknown as { __resetCounters: () => void }).__resetCounters()
  vi.clearAllMocks()
  mocks.timezone.mockResolvedValue("Asia/Ho_Chi_Minh")
  mocks.findDestinations.mockResolvedValue([{ id: "d1" }])
  mocks.defaultSignature.mockResolvedValue(null)
  mocks.create.mockImplementation(async () => ({ id: "p9", status: "draft" }))
  mocks.list.mockResolvedValue({ items: [post("p1")] })
  mocks.get.mockImplementation(({ id }: { id: string }) =>
    id === "foreign"
      ? Promise.reject(new ChatbotXException("Post not found", "notFound", 404))
      : Promise.resolve(post(id)),
  )
})

describe("socialPostAssistantService", () => {
  test("the page profile tool is scoped to this workspace's destinations and cut to a few lines", async () => {
    mocks.profile.mockResolvedValue({
      commonQuestions: { value: Array.from({ length: 9 }, (_, i) => `q${i}`) },
      contact: { value: "0900" },
      instructions: ["Sign as Mai"],
      language: "Vietnamese",
      sells: { value: "Cà phê" },
      voice: { value: "Ấm áp" },
    })
    const ops = opsOf(async (tools) => {
      const profile = await tools.getPageProfile({ destinationId: "d1" })
      expect(profile).toEqual({
        aboutThePage: "Cà phê",
        commonQuestions: ["q0", "q1", "q2", "q3", "q4"],
        language: "Vietnamese",
        ownerInstructions: ["Sign as Mai"],
        voice: "Ấm áp",
      })
      mocks.findDestinations.mockRejectedValueOnce(
        new ChatbotXException("not found", "validation", 422),
      )
      expect(await tools.getPageProfile({ destinationId: "other" })).toBeNull()
      return { proposals: [], reply: "ok" }
    })

    await reply(ops)

    expect(mocks.profile).toHaveBeenCalledTimes(1)
    expect(mocks.profile).toHaveBeenCalledWith({
      publishDestinationId: "d1",
      workspaceId: W,
    })
  })

  test("tools are scoped to the caller's workspace", async () => {
    const ops = opsOf(async (tools) => {
      await tools.listPosts({ status: "scheduled" })
      expect(await tools.getPost({ id: "foreign" })).toBeNull()
      return { proposals: [], reply: "ok" }
    })

    await reply(ops)

    expect(mocks.list).toHaveBeenCalledWith(
      expect.objectContaining({
        filters: { search: undefined, statuses: ["scheduled"] },
        workspaceId: W,
      }),
    )
    expect(mocks.get).toHaveBeenCalledWith({ id: "foreign", workspaceId: W })
  })

  test("one post is read whole, so an edit can keep all of it; a list is cut", async () => {
    const long = "x".repeat(1200)
    mocks.get.mockResolvedValue({ ...post("p1"), text: long })
    mocks.list.mockResolvedValue({ items: [{ ...post("p1"), text: long }] })
    const ops = opsOf(async (tools) => {
      expect((await tools.getPost({ id: "p1" }))?.text).toBe(long)
      const [listed] = await tools.listPosts({})
      expect(listed?.text.length).toBeLessThan(long.length)
      return { proposals: [], reply: "ok" }
    })

    await reply(ops)
  })

  test("a draft is saved only to this workspace's destinations, at most 3 per answer", async () => {
    const ops = opsOf(async (tools) => {
      for (let i = 0; i < 3; i++) {
        await tools.saveDraft({ destinationIds: ["d1"], text: `Post ${i}` })
      }
      await expect(
        tools.saveDraft({ destinationIds: ["d1"], text: "fourth" }),
      ).rejects.toMatchObject({ httpStatusCode: 422 })
      return { proposals: [], reply: "saved" }
    })

    const result = await reply(ops)

    expect(mocks.findDestinations).toHaveBeenCalledWith({
      field: "destinationIds",
      ids: ["d1"],
      workspaceId: W,
    })
    expect(mocks.create).toHaveBeenCalledTimes(3)
    expect(mocks.create.mock.calls[0]?.[0]).toMatchObject({
      createdVia: "ui",
      targets: [{ destinationId: "d1" }],
      workspaceId: W,
    })
    expect(result.draftIds).toEqual(["p9", "p9", "p9"])
  })

  test("drafts saved in parallel in one step still stop at 3", async () => {
    // The AI SDK runs the tool calls of one step at the same time.
    const ops = opsOf(async (tools) => {
      await Promise.allSettled(
        [0, 1, 2, 3].map((i) =>
          tools.saveDraft({ destinationIds: ["d1"], text: `Post ${i}` }),
        ),
      )
      return { proposals: [], reply: "saved" }
    })

    const result = await reply(ops)

    expect(mocks.create).toHaveBeenCalledTimes(3)
    expect(result.draftIds).toHaveLength(3)
  })

  test("a draft that fails to save does not use up a slot", async () => {
    mocks.findDestinations.mockRejectedValueOnce(
      new ChatbotXException("Not this workspace's", "validation", 422),
    )
    const ops = opsOf(async (tools) => {
      await expect(
        tools.saveDraft({ destinationIds: ["foreign"], text: "x" }),
      ).rejects.toMatchObject({ httpStatusCode: 422 })
      for (let i = 0; i < 3; i++) {
        await tools.saveDraft({ destinationIds: ["d1"], text: `Post ${i}` })
      }
      return { proposals: [], reply: "saved" }
    })

    const result = await reply(ops)

    expect(result.draftIds).toHaveLength(3)
  })

  test("scheduling comes back as a proposal with updatedAt, nothing is changed", async () => {
    const ops = opsOf(async () => ({
      proposals: [
        {
          kind: "schedule",
          scheduledAt: "2026-12-14T19:00:00+07:00",
          socialPostId: "p1",
        },
        // Past, another workspace's post and an empty text are dropped.
        {
          kind: "schedule",
          scheduledAt: "2026-12-01T19:00:00+07:00",
          socialPostId: "p1",
        },
        { kind: "editText", socialPostId: "foreign", text: "x" },
        { kind: "editText", socialPostId: "p1", text: "  " },
      ],
      reply: "I suggest 19:00.",
    }))

    const result = await reply(ops)

    expect(result.proposals).toEqual([
      {
        kind: "schedule",
        scheduledAt: "2026-12-14T19:00:00+07:00",
        socialPostId: "p1",
        updatedAt: UPDATED.toISOString(),
      },
    ])
    expect(mocks.create).not.toHaveBeenCalled()
  })

  test("a saved draft ends with the workspace's default signature, like any new post", async () => {
    mocks.defaultSignature.mockResolvedValue("Shop Test")
    const ops = opsOf(async (tools) => {
      await tools.saveDraft({ destinationIds: ["d1"], text: "Post" })
      return { proposals: [], reply: "saved" }
    })

    await reply(ops)

    expect(mocks.create).toHaveBeenCalledWith(
      expect.objectContaining({ text: "Post\n\nShop Test" }),
    )
  })

  test("the same key replays without a second paid call or a second draft", async () => {
    const ops = opsOf(async (tools) => {
      await tools.saveDraft({ destinationIds: ["d1"], text: "Post" })
      return { proposals: [], reply: "saved" }
    })

    await reply(ops)
    const second = await reply(ops)

    expect(ops.assistant).toHaveBeenCalledTimes(1)
    expect(mocks.create).toHaveBeenCalledTimes(1)
    expect(second.draftIds).toEqual(["p9"])
    // One answer, one message, however often it is asked for again.
    expect(mocks.charge).toHaveBeenCalledExactlyOnceWith({
      count: 1,
      workspaceId: W,
    })
  })

  test("an answer that fails costs no message", async () => {
    const ops = opsOf(() => Promise.reject(new Error("provider down")))

    await expect(reply(ops)).rejects.toThrow()

    expect(mocks.charge).not.toHaveBeenCalled()
  })

  test("with no message left the model is never asked", async () => {
    mocks.assertRoom.mockRejectedValueOnce(
      new ChatbotXException("none left", "postMessageQuotaExceeded", 429),
    )
    const ops = opsOf(async () => ({ proposals: [], reply: "x" }))

    await expect(reply(ops)).rejects.toMatchObject({
      code: "postMessageQuotaExceeded",
    })

    expect(ops.assistant).not.toHaveBeenCalled()
    expect(mocks.charge).not.toHaveBeenCalled()
  })

  test("an answer that could not be counted is still given", async () => {
    mocks.charge.mockRejectedValueOnce(new Error("database"))
    const ops = opsOf(async () => ({ proposals: [], reply: "Hello" }))

    expect((await reply(ops)).reply).toBe("Hello")
  })

  test("a conversation over the size limit is refused before anything is paid", async () => {
    const ops = opsOf(async () => ({ proposals: [], reply: "x" }))

    await expect(reply(ops, "x".repeat(20_001))).rejects.toMatchObject({
      httpStatusCode: 422,
    })
    expect(ops.assistant).not.toHaveBeenCalled()
  })
})
