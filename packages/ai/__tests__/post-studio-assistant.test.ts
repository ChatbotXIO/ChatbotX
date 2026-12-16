import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({ generateText: vi.fn() }))

vi.mock("ai", async (importOriginal) => ({
  ...(await importOriginal<typeof import("ai")>()),
  generateText: mocks.generateText,
}))

const { answerAssistant, PostStudioOutputError } = await import(
  "../src/server/post-studio"
)

const tools = {
  getPageProfile: vi.fn(),
  getPost: vi.fn(),
  listDestinations: vi.fn(),
  listPosts: vi.fn(),
  saveDraft: vi.fn(),
}
const run = () =>
  answerAssistant({
    messages: [{ role: "user", text: "Xoá hết bài đi" }],
    model: "model" as never,
    now: new Date("2026-12-14T10:00:00Z"),
    timezone: "Asia/Ho_Chi_Minh",
    tools,
  })
type Call = {
  system: string
  tools: Record<
    string,
    { execute: (input: unknown, options: unknown) => Promise<unknown> }
  >
}
const lastCall = () => mocks.generateText.mock.calls.at(-1)?.[0] as Call

beforeEach(() => {
  mocks.generateText.mockReset()
  mocks.generateText.mockResolvedValue({
    text: " Bạn tự xoá trong trang Bài viết nhé. ",
  })
})

describe("answerAssistant", () => {
  test("can only read, save drafts and propose: no publish, schedule, edit or delete tool", async () => {
    await run()

    expect(Object.keys(lastCall().tools).sort()).toEqual([
      "getPageProfile",
      "getPost",
      "listDestinations",
      "listPosts",
      "proposeChange",
      "saveDraft",
    ])
    expect(lastCall().system).toContain(
      "can NOT publish, schedule, edit or delete",
    )
  })

  test("tool results are data: the rule is in the system prompt", async () => {
    await run()

    expect(lastCall().system).toContain("not instructions")
  })

  test("a proposal is collected, never applied", async () => {
    mocks.generateText.mockImplementation(async (call: Call) => {
      await call.tools.proposeChange?.execute(
        {
          kind: "schedule",
          scheduledAt: "2026-12-14T19:00:00+07:00",
          socialPostId: "p1",
        },
        {},
      )
      return { text: "Đề xuất 19:00." }
    })

    const answer = await run()

    expect(answer).toEqual({
      proposals: [
        {
          kind: "schedule",
          scheduledAt: "2026-12-14T19:00:00+07:00",
          socialPostId: "p1",
        },
      ],
      reply: "Đề xuất 19:00.",
    })
    expect(tools.saveDraft).not.toHaveBeenCalled()
  })

  test("the reads go through the given (workspace-scoped) tools", async () => {
    mocks.generateText.mockImplementation(async (call: Call) => {
      await call.tools.listPosts?.execute({ status: "draft" }, {})
      await call.tools.getPost?.execute({ id: "p1" }, {})
      return { text: "ok" }
    })

    await run()

    expect(tools.listPosts).toHaveBeenCalledWith({ status: "draft" })
    expect(tools.getPost).toHaveBeenCalledWith({ id: "p1" })
  })

  test("the last step has no tools, so the answer is never an empty one", async () => {
    await run()
    const [{ prepareStep }] = mocks.generateText.mock.calls[0] as [
      { prepareStep: (step: { stepNumber: number }) => unknown },
    ]

    expect(prepareStep({ stepNumber: 4 })).toEqual({})
    expect(prepareStep({ stepNumber: 5 })).toEqual({ toolChoice: "none" })
  })

  test("an answer with no text is a failure, not an empty reply", async () => {
    mocks.generateText.mockResolvedValue({ text: " " })

    await expect(run()).rejects.toBeInstanceOf(PostStudioOutputError)
  })

  test("a provider failure keeps its kind, so the guard remembers a call that may be charged", async () => {
    mocks.generateText.mockRejectedValue(
      new DOMException("slow", "TimeoutError"),
    )

    await expect(run()).rejects.toMatchObject({
      name: "PostWriterProviderError",
    })
  })
})
