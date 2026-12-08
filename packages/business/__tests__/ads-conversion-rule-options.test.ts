import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  listOptions: vi.fn(),
  findManyByIds: vi.fn(),
  listKeywordOptions: vi.fn(),
  listKeywordLabelsByIds: vi.fn(),
  whatsappList: vi.fn(),
  whatsappLabels: vi.fn(),
  messengerList: vi.fn(),
  messengerLabels: vi.fn(),
}))

vi.mock("../src/tag/service", () => ({
  tagService: {
    listOptions: mocks.listOptions,
    findManyByIds: mocks.findManyByIds,
  },
}))
vi.mock("../src/automated-response/service", () => ({
  automatedResponseService: {
    listKeywordOptions: mocks.listKeywordOptions,
    listKeywordLabelsByIds: mocks.listKeywordLabelsByIds,
  },
}))
vi.mock("../src/whatsapp-message-template/service", () => ({
  whatsappMessageTemplateService: {
    list: mocks.whatsappList,
    listLabelsByIds: mocks.whatsappLabels,
  },
}))
vi.mock("../src/messenger-message-template/service", () => ({
  messengerMessageTemplateService: {
    list: mocks.messengerList,
    listLabelsByIds: mocks.messengerLabels,
  },
}))

const { resolveRuleTriggerLabels, searchRuleOptions } = await import(
  "../src/ads-conversion/rule-options"
)

beforeEach(() => {
  vi.clearAllMocks()
})

describe("searchRuleOptions", () => {
  test("tags are searched by name, one page", async () => {
    mocks.listOptions.mockResolvedValue({
      data: [{ id: "1", name: "VIP", color: null }],
    })

    expect(
      await searchRuleOptions({
        workspaceId: "ws",
        kind: "tags",
        search: "vi",
      }),
    ).toEqual([{ id: "1", name: "VIP" }])
    expect(mocks.listOptions).toHaveBeenCalledWith({
      workspaceId: "ws",
      name: "vi",
      page: 1,
      perPage: 50,
    })
  })

  test("keyword rules are named by their keywords, or by id when they have none", async () => {
    mocks.listKeywordOptions.mockResolvedValue([
      { id: "5", keywords: ["price", "cost"] },
      { id: "6", keywords: [] },
    ])

    expect(
      await searchRuleOptions({ workspaceId: "ws", kind: "keywords" }),
    ).toEqual([
      { id: "5", name: "price, cost" },
      { id: "6", name: "#6" },
    ])
  })

  test("templates are those of the one destination, approved only, narrowed by the search", async () => {
    mocks.whatsappList.mockResolvedValue([
      { id: "1", name: "welcome", language: "en" },
      { id: "2", name: "invoice", language: "vi" },
    ])

    const found = await searchRuleOptions({
      workspaceId: "ws",
      kind: "templates",
      search: "INV",
      template: { channel: "whatsapp", integrationId: "301" },
    })

    expect(found).toEqual([{ id: "2", name: "invoice (vi)" }])
    expect(mocks.whatsappList).toHaveBeenCalledWith({
      where: {
        workspaceId: "ws",
        integrationWhatsappId: "301",
        status: "APPROVED",
      },
    })
    expect(mocks.messengerList).not.toHaveBeenCalled()
  })

  test("a Messenger destination reads Messenger templates", async () => {
    mocks.messengerList.mockResolvedValue([
      { id: "9", name: "hello", language: "en" },
    ])

    expect(
      await searchRuleOptions({
        workspaceId: "ws",
        kind: "templates",
        template: { channel: "messenger", integrationId: "201" },
      }),
    ).toEqual([{ id: "9", name: "hello (en)" }])
  })

  test("templates without a destination are nothing: a template belongs to one", async () => {
    expect(
      await searchRuleOptions({ workspaceId: "ws", kind: "templates" }),
    ).toEqual([])
    expect(mocks.whatsappList).not.toHaveBeenCalled()
  })
})

describe("resolveRuleTriggerLabels", () => {
  test("names the ids of each kind once, whatever the number of rules", async () => {
    mocks.findManyByIds.mockResolvedValue([{ id: "1", name: "VIP" }])
    mocks.listKeywordLabelsByIds.mockResolvedValue([{ id: "5", name: "price" }])
    mocks.whatsappLabels.mockResolvedValue([{ id: "7", name: "welcome (en)" }])
    mocks.messengerLabels.mockResolvedValue([])

    const labels = await resolveRuleTriggerLabels({
      workspaceId: "ws",
      tagIds: ["1", "1"],
      keywordIds: ["5"],
      templateIds: ["7", "7"],
    })

    expect(labels).toEqual({
      tags: [{ id: "1", name: "VIP" }],
      keywords: [{ id: "5", name: "price" }],
      templates: [{ id: "7", name: "welcome (en)" }],
    })
    expect(mocks.findManyByIds).toHaveBeenCalledWith({
      workspaceId: "ws",
      ids: ["1"],
    })
    expect(mocks.whatsappLabels).toHaveBeenCalledWith({
      workspaceId: "ws",
      ids: ["7"],
    })
  })
})
