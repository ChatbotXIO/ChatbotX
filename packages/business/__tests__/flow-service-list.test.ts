// @vitest-environment node

import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  listWithVersions: vi.fn(),
  count: vi.fn(),
  findIntegration: vi.fn(),
  findIntegrationByInbox: vi.fn(),
  listTemplateIds: vi.fn(),
  findMessengerByInbox: vi.fn(),
  listMessengerTemplateIds: vi.fn(),
  filterOptions: [] as unknown[],
}))

vi.mock("@chatbotx.io/database/client", () => ({ db: {}, eq: vi.fn() }))
vi.mock("@chatbotx.io/database/repositories", () => ({
  flowRepository: {
    listWithVersions: mocks.listWithVersions,
    count: mocks.count,
  },
  integrationWhatsappRepository: {
    findByIdForWorkspace: mocks.findIntegration,
    findWorkspaceIntegrationByInboxId: mocks.findIntegrationByInbox,
  },
  whatsappMessageTemplateRepository: {
    listIdsByIntegration: mocks.listTemplateIds,
  },
  integrationMessengerRepository: {
    findWorkspaceIntegrationByInboxId: mocks.findMessengerByInbox,
  },
  messengerMessageTemplateRepository: {
    listIdsByIntegration: mocks.listMessengerTemplateIds,
  },
}))
vi.mock("@chatbotx.io/database/partials", () => ({ rootFolderId: "0" }))
vi.mock("@chatbotx.io/database/schema", () => ({}))
vi.mock("@chatbotx.io/utils", () => ({ createId: vi.fn() }))
vi.mock("@chatbotx.io/flow-config", () => ({
  stepTypes: {
    enum: {
      sendWaTemplateMessage: "sendWaTemplateMessage",
      sendMessengerTemplateMessage: "sendMessengerTemplateMessage",
    },
  },
}))
// The start-node matching itself is covered by the filters' own tests; here a
// flow "matches" when its `match` flag says so, and template filtering keeps
// the flows whose `templateId` is in the bound list.
vi.mock("../src/flow/filters", () => ({
  filterFlowsByStartStepType: (
    flows: { match: boolean }[],
    _stepType: string,
    options?: unknown,
  ) => {
    mocks.filterOptions.push(options)
    return flows.filter((flow) => flow.match)
  },
  filterFlowsByTemplateIds: (
    flows: { templateId: string }[],
    templateIds: string[],
    options?: unknown,
  ) => {
    mocks.filterOptions.push(options)
    return flows.filter((flow) => templateIds.includes(flow.templateId))
  },
}))
vi.mock("../src/base.service", () => ({ BaseService: class {} }))
vi.mock("../src/errors", () => ({
  notFoundException: (message: string) =>
    Object.assign(new Error(message), { code: "notFound" }),
}))
vi.mock("../src/messenger-welcome-message-flow/service", () => ({
  messengerWelcomeMessageFlowService: {
    enqueueSync: vi.fn(),
    enqueueDelete: vi.fn(),
  },
}))

vi.mock("../src/flow-version", () => ({
  assertFlowGraphPublishable: vi.fn(),
  flowVersionService: {},
}))
vi.mock("../src/bot-field/service", () => ({ botFieldService: {} }))
vi.mock("../src/custom-field/service", () => ({ customFieldService: {} }))
vi.mock("../src/folder/service", () => ({ folderService: {} }))
vi.mock("../src/template/installed-resource.service", () => ({
  assertDeletable: vi.fn(),
}))

const { flowService } = await import("../src/flow/service")

const flow = (id: string, match: boolean, templateId = "") => ({
  id,
  match,
  templateId,
  flowVersions: [],
})

beforeEach(() => {
  vi.clearAllMocks()
  mocks.filterOptions.length = 0
})

describe("flowService.list", () => {
  test("pages in SQL and counts with the repository without startType", async () => {
    mocks.listWithVersions.mockResolvedValue([flow("1", true)])
    mocks.count.mockResolvedValue(45)

    const result = await flowService.list({
      workspaceId: "ws-1",
      page: 2,
      perPage: 20,
    })

    expect(mocks.listWithVersions).toHaveBeenCalledWith(
      expect.objectContaining({ page: 2, perPage: 20 }),
    )
    expect(result.pageCount).toBe(3)
  })

  test("with startType, filters every matching flow and pages afterwards", async () => {
    mocks.listWithVersions.mockResolvedValue([
      flow("1", true),
      flow("2", false),
      flow("3", true),
      flow("4", true),
    ])

    const result = await flowService.list({
      workspaceId: "ws-1",
      page: 2,
      perPage: 2,
      startType: "sendMessengerTemplateMessage",
    })

    expect(mocks.listWithVersions).toHaveBeenCalledWith(
      expect.objectContaining({ page: null, perPage: null }),
    )
    expect(mocks.count).not.toHaveBeenCalled()
    expect(result.data.map((item) => item.id)).toEqual(["4"])
    expect(result.pageCount).toBe(2)
  })

  test("a WhatsApp template filter needs a channel of this workspace", async () => {
    mocks.listWithVersions.mockResolvedValue([flow("1", true, "t-1")])
    mocks.findIntegration.mockResolvedValue(null)

    await expect(
      flowService.list({
        workspaceId: "ws-1",
        startType: "sendWaTemplateMessage",
        integrationWhatsappId: "99",
      }),
    ).rejects.toMatchObject({ code: "notFound" })
    expect(mocks.findIntegration).toHaveBeenCalledWith({
      id: "99",
      workspaceId: "ws-1",
    })
    expect(mocks.listTemplateIds).not.toHaveBeenCalled()
  })

  test("keeps the flows whose template belongs to the channel", async () => {
    mocks.listWithVersions.mockResolvedValue([
      flow("1", true, "t-1"),
      flow("2", true, "t-2"),
    ])
    mocks.findIntegration.mockResolvedValue({ id: "42" })
    mocks.listTemplateIds.mockResolvedValue(["t-2"])

    const result = await flowService.list({
      workspaceId: "ws-1",
      startType: "sendWaTemplateMessage",
      integrationWhatsappId: "42",
    })

    expect(result.data.map((item) => item.id)).toEqual(["2"])
  })

  test("a WhatsApp template filter without a channel lists every channel", async () => {
    mocks.listWithVersions.mockResolvedValue([
      flow("1", true, "t-1"),
      flow("2", true, "t-2"),
      flow("3", false, "t-3"),
    ])

    const result = await flowService.list({
      workspaceId: "ws-1",
      startType: "sendWaTemplateMessage",
    })

    expect(result.data.map((item) => item.id)).toEqual(["1", "2"])
    expect(mocks.findIntegration).not.toHaveBeenCalled()
    expect(mocks.listTemplateIds).not.toHaveBeenCalled()
  })

  test("resolves the channel from an inbox id", async () => {
    mocks.listWithVersions.mockResolvedValue([
      flow("1", true, "t-1"),
      flow("2", true, "t-2"),
    ])
    mocks.findIntegrationByInbox.mockResolvedValue({ id: "42", wabaId: "w" })
    mocks.listTemplateIds.mockResolvedValue(["t-2"])

    const result = await flowService.list({
      workspaceId: "ws-1",
      startType: "sendWaTemplateMessage",
      inboxId: "7",
    })

    expect(mocks.findIntegrationByInbox).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      inboxId: "7",
    })
    expect(mocks.listTemplateIds).toHaveBeenCalledWith({
      integrationWhatsappId: "42",
      status: undefined,
    })
    expect(result.data.map((item) => item.id)).toEqual(["2"])
  })

  test("an inbox outside the workspace or not on WhatsApp matches nothing", async () => {
    mocks.listWithVersions.mockResolvedValue([flow("1", true, "t-1")])
    mocks.findIntegrationByInbox.mockResolvedValue(null)

    const result = await flowService.list({
      workspaceId: "ws-1",
      startType: "sendWaTemplateMessage",
      inboxId: "7",
    })

    expect(result.data).toEqual([])
    expect(mocks.listTemplateIds).not.toHaveBeenCalled()
  })

  test("an explicit integration id wins over the inbox id", async () => {
    mocks.listWithVersions.mockResolvedValue([flow("1", true, "t-1")])
    mocks.findIntegration.mockResolvedValue({ id: "42" })
    mocks.listTemplateIds.mockResolvedValue(["t-1"])

    await flowService.list({
      workspaceId: "ws-1",
      startType: "sendWaTemplateMessage",
      integrationWhatsappId: "42",
      inboxId: "7",
    })

    expect(mocks.findIntegrationByInbox).not.toHaveBeenCalled()
  })

  test("sendableWhenClosed forces active flows and reaches both filters", async () => {
    mocks.findIntegrationByInbox.mockResolvedValue({ id: "wa-1" })
    mocks.listTemplateIds.mockResolvedValue(["t1"])
    mocks.listWithVersions.mockResolvedValue([flow("1", true, "t1")])

    const result = await flowService.list({
      workspaceId: "ws-1",
      startType: "sendWaTemplateMessage",
      inboxId: "inbox-1",
      sendableWhenClosed: true,
    })

    expect(mocks.listWithVersions).toHaveBeenCalledWith(
      expect.objectContaining({ active: true, publishedOnly: true }),
    )
    expect(mocks.filterOptions).toEqual([
      { sendableWhenClosed: true },
      { sendableWhenClosed: true },
    ])
    expect(mocks.listTemplateIds).toHaveBeenCalledWith({
      integrationWhatsappId: "wa-1",
      status: "APPROVED",
    })
    expect(result.data.map((item) => item.id)).toEqual(["1"])
  })

  describe("Messenger with an inbox id", () => {
    test("keeps the flows whose template belongs to the page", async () => {
      mocks.listWithVersions.mockResolvedValue([
        flow("1", true, "t-1"),
        flow("2", true, "t-2"),
      ])
      mocks.findMessengerByInbox.mockResolvedValue({ id: "5" })
      mocks.listMessengerTemplateIds.mockResolvedValue(["t-2"])

      const result = await flowService.list({
        workspaceId: "ws-1",
        startType: "sendMessengerTemplateMessage",
        inboxId: "7",
      })

      expect(mocks.findMessengerByInbox).toHaveBeenCalledWith({
        workspaceId: "ws-1",
        inboxId: "7",
      })
      expect(mocks.listMessengerTemplateIds).toHaveBeenCalledWith({
        integrationMessengerId: "5",
        status: undefined,
      })
      expect(result.data.map((item) => item.id)).toEqual(["2"])
    })

    test("an inbox that is not a Messenger page matches nothing", async () => {
      mocks.listWithVersions.mockResolvedValue([flow("1", true, "t-1")])
      mocks.findMessengerByInbox.mockResolvedValue(null)

      const result = await flowService.list({
        workspaceId: "ws-1",
        startType: "sendMessengerTemplateMessage",
        inboxId: "7",
      })

      expect(result.data).toEqual([])
      expect(mocks.listMessengerTemplateIds).not.toHaveBeenCalled()
    })

    test("asks for APPROVED templates only with sendableWhenClosed", async () => {
      mocks.listWithVersions.mockResolvedValue([flow("1", true, "t-1")])
      mocks.findMessengerByInbox.mockResolvedValue({ id: "5" })
      mocks.listMessengerTemplateIds.mockResolvedValue(["t-1"])

      await flowService.list({
        workspaceId: "ws-1",
        startType: "sendMessengerTemplateMessage",
        inboxId: "7",
        sendableWhenClosed: true,
      })

      expect(mocks.listMessengerTemplateIds).toHaveBeenCalledWith({
        integrationMessengerId: "5",
        status: "APPROVED",
      })
    })
  })

  test("Messenger without an inbox id is not scoped to a page", async () => {
    mocks.listWithVersions.mockResolvedValue([
      flow("1", true, "t-1"),
      flow("2", false, "t-2"),
    ])

    const result = await flowService.list({
      workspaceId: "ws-1",
      startType: "sendMessengerTemplateMessage",
    })

    expect(result.data.map((item) => item.id)).toEqual(["1"])
    expect(mocks.findMessengerByInbox).not.toHaveBeenCalled()
    expect(mocks.listMessengerTemplateIds).not.toHaveBeenCalled()
  })

  test("without sendableWhenClosed, active is not forced", async () => {
    mocks.listWithVersions.mockResolvedValue([])
    await flowService.list({
      workspaceId: "ws-1",
      startType: "sendMessengerTemplateMessage",
    })
    expect(mocks.listWithVersions).toHaveBeenCalledWith(
      expect.not.objectContaining({ active: true }),
    )
    expect(mocks.listWithVersions).toHaveBeenCalledWith(
      expect.not.objectContaining({ publishedOnly: true }),
    )
    expect(mocks.filterOptions).toEqual([{ sendableWhenClosed: false }])
  })
})
