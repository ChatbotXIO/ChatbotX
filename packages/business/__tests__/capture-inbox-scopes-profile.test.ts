import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  captureGrantedScopes: vi.fn(),
  enqueueRefresh: vi.fn(),
  findBindingsByInbox: vi.fn(),
  getForAiAction: vi.fn(),
  requestBuild: vi.fn(),
}))

vi.mock("@chatbotx.io/database/client", () => ({ db: {} }))
vi.mock("@chatbotx.io/database/repositories", () => ({
  publishDestinationRepository: {
    captureGrantedScopes: mocks.captureGrantedScopes,
    findBindingsByInbox: mocks.findBindingsByInbox,
  },
  publishDestinationStateRepository: {},
}))
vi.mock("../src/publish-destination/avatar", () => ({
  AVATAR_CONNECT_ENQUEUE_DELAY_MS: 10_000,
  isAvatarStale: () => false,
  publishDestinationAvatarService: { enqueueRefresh: mocks.enqueueRefresh },
}))
vi.mock("../src/publish-destination/avatar-url", () => ({}))
vi.mock("../src/platform/settings", () => ({}))
vi.mock("../src/social-post-ai/page-profile.service", () => ({
  publishDestinationProfileService: {
    getForAiAction: mocks.getForAiAction,
    requestBuild: mocks.requestBuild,
  },
}))

const { publishDestinationService } = await import(
  "../src/publish-destination/service"
)

const INPUT = {
  grantedScopes: ["pages_manage_posts"],
  inboxId: "i1",
  publisherKey: "facebook",
  workspaceId: "w1",
} as const

beforeEach(() => {
  vi.clearAllMocks()
})

describe("captureInboxScopes", () => {
  test("connecting or reconnecting a page queues no profile build: AI runs only on an explicit action", async () => {
    mocks.findBindingsByInbox.mockResolvedValue([{ id: "d1" }])

    await publishDestinationService.captureInboxScopes(INPUT)

    expect(mocks.enqueueRefresh).toHaveBeenCalledTimes(1)
    expect(mocks.requestBuild).not.toHaveBeenCalled()
    expect(mocks.getForAiAction).not.toHaveBeenCalled()
  })
})
