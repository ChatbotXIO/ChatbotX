import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  enqueueIntegrationJob: vi.fn(),
  getJob: vi.fn(),
}))

vi.mock("@chatbotx.io/worker-config", () => ({
  IntegrationJobAction: { sendMetaCapiEvent: "sendMetaCapiEvent" },
  enqueueIntegrationJob: mocks.enqueueIntegrationJob,
  integrationQueue: { getJob: mocks.getJob },
}))

const { enqueueSend, isSendJobLive, sendJobId } = await import(
  "../src/meta-conversions/send-queue"
)

describe("sendJobId", () => {
  test("encodes event and generation without ':'", () => {
    expect(sendJobId("evt-1", 3)).toBe("meta-capi-send-evt-1-a3")
    expect(sendJobId("evt-1", 0)).not.toContain(":")
  })

  test("generation 0 keeps the id of jobs queued before generations existed", () => {
    expect(sendJobId("evt-1", 0)).toBe("meta-capi-send-evt-1")
    expect(sendJobId("evt-1", 1)).toBe("meta-capi-send-evt-1-a1")
  })
})

describe("enqueueSend", () => {
  beforeEach(() => vi.clearAllMocks())

  test("generation 0 reuses the legacy id so a live pre-deploy job deduplicates it", async () => {
    await enqueueSend({ id: "evt-1", workspaceId: "ws-1" }, 0)

    expect(mocks.enqueueIntegrationJob).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ attempt: 0 }),
      }),
      { jobId: "meta-capi-send-evt-1" },
    )
  })

  test("enqueues the generation's job with its deterministic jobId", async () => {
    await enqueueSend({ id: "evt-1", workspaceId: "ws-1" }, 2)

    expect(mocks.enqueueIntegrationJob).toHaveBeenCalledWith(
      {
        type: "sendMetaCapiEvent",
        data: { metaCapiEventId: "evt-1", workspaceId: "ws-1", attempt: 2 },
      },
      { jobId: "meta-capi-send-evt-1-a2" },
    )
  })
})

describe("isSendJobLive", () => {
  beforeEach(() => vi.clearAllMocks())

  test("looks the job up by its generation id", async () => {
    mocks.getJob.mockResolvedValue(undefined)

    await isSendJobLive("evt-1", 4)

    expect(mocks.getJob).toHaveBeenCalledWith("meta-capi-send-evt-1-a4")
  })

  test("is false when the job does not exist", async () => {
    mocks.getJob.mockResolvedValue(undefined)

    expect(await isSendJobLive("evt-1", 0)).toBe(false)
  })

  test.each([
    "waiting",
    "delayed",
    "active",
    "prioritized",
    "waiting-children",
  ])("is true for a %s job", async (state) => {
    mocks.getJob.mockResolvedValue({ getState: async () => state })

    expect(await isSendJobLive("evt-1", 0)).toBe(true)
  })

  test.each([
    "completed",
    "failed",
    "unknown",
  ])("is false for a retained %s job", async (state) => {
    mocks.getJob.mockResolvedValue({ getState: async () => state })

    expect(await isSendJobLive("evt-1", 0)).toBe(false)
  })

  test("generation 0 looks up the legacy job id", async () => {
    mocks.getJob.mockImplementation(async (id: string) =>
      id === "meta-capi-send-evt-1"
        ? { getState: async () => "active" }
        : undefined,
    )

    expect(await isSendJobLive("evt-1", 0)).toBe(true)
  })
})
