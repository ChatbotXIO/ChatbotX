// @vitest-environment node
import type { ContentSet } from "@chatbotx.io/database/partials"
import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  findFirst: vi.fn(),
  findMany: vi.fn(),
  transaction: vi.fn(),
  lockByIds: vi.fn(),
  setContentSets: vi.fn(),
  listGroup: vi.fn(),
  listOverview: vi.fn(),
}))

vi.mock("@chatbotx.io/database/client", async () => ({
  sql: (await import("drizzle-orm")).sql,
  db: {
    query: {
      messengerMessageTemplateModel: {
        findFirst: mocks.findFirst,
        findMany: mocks.findMany,
      },
    },
    transaction: mocks.transaction,
  },
  and: vi.fn(),
  eq: vi.fn(),
  ilike: vi.fn(),
  inArray: vi.fn(),
}))
vi.mock("@chatbotx.io/database/schema", async () => ({
  messengerMessageTemplateModel: {
    contentSets: (await import("drizzle-orm")).sql.raw(
      '"MessengerMessageTemplate"."contentSets"',
    ),
  },
}))
vi.mock("@chatbotx.io/database/repositories", () => ({
  messengerMessageTemplateRepository: {
    lockByIdsInWorkspace: mocks.lockByIds,
    setContentSets: mocks.setContentSets,
    listGroupOfTemplate: mocks.listGroup,
    listOverview: mocks.listOverview,
  },
}))

const { messengerMessageTemplateService } = await import(
  "../src/messenger-message-template/service"
)

const bodyAndButton = [
  { type: "BODY", text: "Hi {{1}}, order {{2}}" },
  {
    type: "BUTTONS",
    buttons: [{ type: "URL", text: "Track", url: "https://x.io/{{1}}" }],
  },
]
const bodyOnly = [{ type: "BODY", text: "Hi {{1}}" }]

type CopyOverrides = Partial<{
  name: string
  language: string
  components: unknown
  parameterFormat: string
  contentSets: ContentSet[] | null
  status: string
}>

const set = (
  name: string,
  params: Record<string, string>,
  isDefault = false,
): ContentSet => ({ name, isDefault, params })

const copy = (id: string, overrides: CopyOverrides = {}) => ({
  id,
  name: "promo",
  language: "vi",
  status: "APPROVED",
  parameterFormat: "POSITIONAL",
  components: bodyAndButton,
  contentSets: null as ContentSet[] | null,
  integrationMessengerId: `im-${id}`,
  pageName: `Page ${id}`,
  ...overrides,
})

const endsWithT3 = /t-3$/
const source = copy("t-1")

beforeEach(() => {
  vi.clearAllMocks()
  mocks.findFirst.mockResolvedValue(source)
  mocks.transaction.mockImplementation(
    async (run: (tx: unknown) => Promise<unknown>) => await run({ tx: true }),
  )
})

const lockReturns = (...rows: ReturnType<typeof copy>[]) =>
  mocks.lockByIds.mockResolvedValue(rows)

const upsert = (
  props: {
    name?: string
    params?: Record<string, string>
    isDefault?: boolean
    renameFrom?: string
    targetIds?: string[]
    targets?: { templateId: string; params?: Record<string, string> }[]
    id?: string
  } = {},
) =>
  messengerMessageTemplateService.upsertContentSet({
    workspaceId: "ws-1",
    id: props.id ?? "t-1",
    name: props.name ?? "Tết",
    params: props.params ?? { "body.1": "Ann" },
    isDefault: props.isDefault,
    renameFrom: props.renameFrom,
    targets:
      props.targets ?? props.targetIds?.map((templateId) => ({ templateId })),
  })

const written = () =>
  mocks.setContentSets.mock.calls.map(([input]) => input) as {
    ids: string[]
    contentSets: ContentSet[] | null
  }[]

describe("copyContentSets", () => {
  const copyTo = (sets: ContentSet[]) =>
    messengerMessageTemplateService.copyContentSets({
      workspaceId: "ws-1",
      id: "t-1",
      sets,
    })

  test("writes sets stored as [other, other, default] together, in one statement", async () => {
    lockReturns(copy("t-1"))

    await expect(
      copyTo([
        set("A", { "body.1": "a" }),
        set("B", { "body.1": "b" }),
        set("C", { "body.1": "c" }, true),
      ]),
    ).resolves.toEqual({ updated: 1, unchanged: 0 })

    expect(written()).toEqual([
      {
        ids: ["t-1"],
        contentSets: [
          set("A", { "body.1": "a" }),
          set("B", { "body.1": "b" }),
          set("C", { "body.1": "c" }, true),
        ],
      },
    ])
  })

  test("the first set is the default when none is flagged, and only one is", async () => {
    lockReturns(copy("t-1"))

    await copyTo([
      set("A", { "body.1": "a" }),
      set("B", { "body.1": "b" }, true),
      set("C", { "body.1": "c" }, true),
    ])

    expect(
      written()[0]?.contentSets?.map((item) => [item.name, item.isDefault]),
    ).toEqual([
      ["A", false],
      ["B", true],
      ["C", false],
    ])
  })

  test("one invalid set writes nothing", async () => {
    lockReturns(copy("t-1"))

    await expect(
      copyTo([set("A", { "body.1": "a" }, true), set("B", { "body.9": "x" })]),
    ).rejects.toMatchObject({ code: "validation", field: "sets" })
    await expect(
      copyTo([set("A", { "body.1": "a" }, true), set("a", { "body.1": "b" })]),
    ).rejects.toMatchObject({ code: "validation", field: "sets" })

    expect(mocks.setContentSets).not.toHaveBeenCalled()
  })
})

describe("upsertContentSet", () => {
  test("without targets it writes only the template, and its first set is the default", async () => {
    lockReturns(source)

    await expect(
      upsert({ params: { "body.1": "Ann", "button.0": "abc" } }),
    ).resolves.toEqual({ updated: 1, unchanged: 0 })

    expect(mocks.lockByIds).toHaveBeenCalledWith(
      { workspaceId: "ws-1", ids: ["t-1"] },
      { tx: true },
    )
    expect(written()).toEqual([
      {
        ids: ["t-1"],
        contentSets: [set("Tết", { "body.1": "Ann", "button.0": "abc" }, true)],
      },
    ])
  })

  test("a set can be changed on a template whose stored sets have no default", async () => {
    lockReturns(
      copy("t-1", {
        contentSets: [set("A", { "body.1": "a" }), set("B", { "body.1": "b" })],
      }),
    )

    await upsert({ name: "B", params: { "body.1": "bb" } })

    expect(written()[0]?.contentSets).toEqual([
      set("A", { "body.1": "a" }),
      set("B", { "body.1": "bb" }),
    ])
  })

  test("a second set is not the default unless asked", async () => {
    lockReturns(
      copy("t-1", { contentSets: [set("Tết", { "body.1": "A" }, true)] }),
    )

    await upsert({ name: "Trung thu", params: { "body.1": "B" } })

    expect(written()[0]?.contentSets).toEqual([
      set("Tết", { "body.1": "A" }, true),
      set("Trung thu", { "body.1": "B" }),
    ])
  })

  test("making a set the default clears the flag on the others", async () => {
    lockReturns(
      copy("t-1", { contentSets: [set("Tết", { "body.1": "A" }, true)] }),
    )

    await upsert({
      name: "Trung thu",
      params: { "body.1": "B" },
      isDefault: true,
    })

    expect(written()[0]?.contentSets).toEqual([
      set("Tết", { "body.1": "A" }, false),
      set("Trung thu", { "body.1": "B" }, true),
    ])
  })

  test("unsetting the default while other sets exist is a 422 naming the Pages, and writes nothing", async () => {
    lockReturns(
      copy("t-1", {
        contentSets: [
          set("Tết", { "body.1": "A" }, true),
          set("B", { "body.1": "B" }),
        ],
      }),
      copy("t-2", { contentSets: [set("Tết", { "body.1": "A" }, true)] }),
    )

    await expect(
      upsert({
        name: "Tết",
        isDefault: false,
        targetIds: ["t-1", "t-2"],
      }),
    ).rejects.toMatchObject({
      field: "isDefault",
      message: expect.stringContaining("Page t-1"),
    })
    expect(mocks.setContentSets).not.toHaveBeenCalled()
  })

  test("the only set stays the default when it is saved with isDefault false", async () => {
    lockReturns(
      copy("t-1", { contentSets: [set("Tết", { "body.1": "A" }, true)] }),
    )

    await upsert({ name: "Tết", isDefault: false })

    expect(written()[0]?.contentSets).toEqual([
      set("Tết", { "body.1": "Ann" }, true),
    ])
  })

  test("a first set saved with isDefault false is stored as the default", async () => {
    lockReturns(source)

    await upsert({ isDefault: false })

    expect(written()[0]?.contentSets).toEqual([
      set("Tết", { "body.1": "Ann" }, true),
    ])
  })

  test("a renamed only set stays the default when saved with isDefault false", async () => {
    lockReturns(
      copy("t-1", { contentSets: [set("Old", { "body.1": "A" }, true)] }),
    )

    await upsert({ name: "New", renameFrom: "Old", isDefault: false })

    expect(written()[0]?.contentSets).toEqual([
      set("New", { "body.1": "Ann" }, true),
    ])
  })

  test("a set with the same name, ignoring case, is replaced in place", async () => {
    lockReturns(
      copy("t-1", {
        contentSets: [
          set("Tết", { "body.1": "A" }, true),
          set("Khác", { "body.1": "K" }),
        ],
      }),
    )

    await upsert({ name: "tết", params: { "body.1": "New" } })

    expect(written()[0]?.contentSets).toEqual([
      set("tết", { "body.1": "New" }, true),
      set("Khác", { "body.1": "K" }),
    ])
  })

  test("renameFrom renames the set and keeps its place", async () => {
    lockReturns(
      copy("t-1", {
        contentSets: [
          set("Old", { "body.1": "A" }, true),
          set("Khác", { "body.1": "K" }),
        ],
      }),
    )

    await upsert({ name: "New", renameFrom: "old", params: { "body.1": "A" } })

    expect(written()[0]?.contentSets?.map((s) => s.name)).toEqual([
      "New",
      "Khác",
    ])
  })

  test("renaming onto another existing name is refused and writes nothing", async () => {
    lockReturns(
      copy("t-1", {
        contentSets: [
          set("A", { "body.1": "1" }, true),
          set("B", { "body.1": "2" }),
        ],
      }),
    )

    await expect(
      upsert({ name: "b", renameFrom: "A", params: { "body.1": "1" } }),
    ).rejects.toMatchObject({ code: "validation", field: "name" })
    expect(mocks.setContentSets).not.toHaveBeenCalled()
  })

  test("renameFrom that matches no set on a target is a 422 naming the Page, and nothing is written", async () => {
    lockReturns(
      copy("t-1", { contentSets: [set("Old", { "body.1": "A" }, true)] }),
      copy("t-2", { contentSets: [set("Other", { "body.1": "B" }, true)] }),
    )

    await expect(
      upsert({
        name: "New",
        renameFrom: "Old",
        targetIds: ["t-1", "t-2"],
      }),
    ).rejects.toMatchObject({
      field: "renameFrom",
      message: expect.stringContaining("Page t-2"),
    })
    expect(mocks.setContentSets).not.toHaveBeenCalled()
  })

  test("a name typed decomposed (NFD) is the same set as the composed one", async () => {
    lockReturns(
      copy("t-1", {
        contentSets: [set("T\u1ebft", { "body.1": "A" }, true)],
      }),
    )

    await upsert({ name: "Te\u0302\u0301t", params: { "body.1": "New" } })

    expect(written()[0]?.contentSets).toEqual([
      set("T\u1ebft", { "body.1": "New" }, true),
    ])
  })

  test("a template keeps at most 20 sets", async () => {
    const twenty = Array.from({ length: 20 }, (_, index) =>
      set(`set ${index}`, { "body.1": "x" }, index === 0),
    )
    lockReturns(copy("t-1", { contentSets: twenty }))

    await expect(upsert({ name: "one more" })).rejects.toMatchObject({
      code: "validation",
      message: expect.stringContaining("at most 20"),
    })
    // Replacing one of the 20 is still fine.
    lockReturns(copy("t-1", { contentSets: twenty }))
    await expect(upsert({ name: "SET 3" })).resolves.toEqual({
      updated: 1,
      unchanged: 0,
    })
  })

  test("a name is 1 to 50 characters after trimming", async () => {
    lockReturns(source)

    await expect(upsert({ name: "   " })).rejects.toMatchObject({
      field: "name",
    })
    await expect(upsert({ name: "x".repeat(51) })).rejects.toMatchObject({
      field: "name",
    })
  })

  test("an unknown key is a 422 listing the valid keys and writes nothing", async () => {
    lockReturns(source)

    await expect(upsert({ params: { "body.9": "x" } })).rejects.toMatchObject({
      code: "validation",
      message: expect.stringContaining("body.1, body.2, button.0"),
    })
    expect(mocks.setContentSets).not.toHaveBeenCalled()
  })

  test("a set needs at least one non-blank value", async () => {
    lockReturns(source)

    await expect(upsert({ params: { "body.1": "  " } })).rejects.toMatchObject({
      field: "params",
    })
  })

  test("a template outside the workspace is not found", async () => {
    lockReturns()

    await expect(upsert({ id: "foreign" })).rejects.toMatchObject({
      code: "notFound",
    })
  })

  test("targets are the complete set and share one statement when they end the same", async () => {
    lockReturns(source, copy("t-2"), copy("t-3"))

    await expect(upsert({ targetIds: ["t-2", "t-3"] })).resolves.toEqual({
      updated: 2,
      unchanged: 0,
    })

    expect(written()).toHaveLength(1)
    expect(written()[0]?.ids).toEqual(["t-2", "t-3"])
  })

  test("targets that already hold the result are unchanged and not written", async () => {
    lockReturns(
      source,
      copy("t-2", { contentSets: [set("Tết", { "body.1": "Ann" }, true)] }),
      copy("t-3"),
    )

    await expect(upsert({ targetIds: ["t-1", "t-2", "t-3"] })).resolves.toEqual(
      { updated: 2, unchanged: 1 },
    )
    expect(written()[0]?.ids).toEqual(["t-1", "t-3"])
  })

  describe("a Page with its own content", () => {
    test("each target gets the shared values unless it carries its own, in one write per outcome", async () => {
      lockReturns(source, copy("t-2"), copy("t-3"), copy("t-4"))

      await expect(
        upsert({
          params: { "body.1": "Shared" },
          targets: [
            { templateId: "t-1" },
            { templateId: "t-2", params: { "body.1": "Own", "body.2": " " } },
            { templateId: "t-3" },
            { templateId: "t-4", params: { "body.1": "Own" } },
          ],
        }),
      ).resolves.toEqual({ updated: 4, unchanged: 0 })

      const calls = written()
      expect(calls).toHaveLength(2)
      expect(calls.find((call) => call.ids.includes("t-1"))?.ids).toEqual([
        "t-1",
        "t-3",
      ])
      expect(
        calls.find((call) => call.ids.includes("t-2"))?.contentSets?.[0]
          ?.params,
      ).toEqual({ "body.1": "Own" })
    })

    test("a custom Page's unknown key, or no value, refuses the whole save", async () => {
      lockReturns(source, copy("t-2"))

      await expect(
        upsert({
          targets: [
            { templateId: "t-1" },
            { templateId: "t-2", params: { "body.9": "x" } },
          ],
        }),
      ).rejects.toMatchObject({
        field: "targets.1.params",
        message: expect.stringContaining("body.9"),
      })
      await expect(
        upsert({
          targets: [
            { templateId: "t-1" },
            { templateId: "t-2", params: { "body.1": "  " } },
          ],
        }),
      ).rejects.toMatchObject({ field: "targets.1.params" })
      expect(mocks.setContentSets).not.toHaveBeenCalled()
    })

    test("shared values may be empty when every target has its own", async () => {
      lockReturns(source, copy("t-2"))

      await expect(
        upsert({
          params: {},
          targets: [
            { templateId: "t-1", params: { "body.1": "A" } },
            { templateId: "t-2", params: { "body.1": "B" } },
          ],
        }),
      ).resolves.toEqual({ updated: 2, unchanged: 0 })
    })

    test("a template listed twice is refused", async () => {
      await expect(
        upsert({
          targets: [{ templateId: "t-1" }, { templateId: "t-1" }],
        }),
      ).rejects.toMatchObject({ field: "targets" })
    })
  })

  describe("every target must be in the template's group", () => {
    const rejectsWith = async (target: ReturnType<typeof copy>) => {
      lockReturns(source, target)
      await expect(
        upsert({ targetIds: ["t-1", target.id] }),
      ).rejects.toMatchObject({
        code: "validation",
        field: "targets",
        message: expect.stringContaining(target.id),
      })
      expect(mocks.setContentSets).not.toHaveBeenCalled()
    }

    test("a copy with fewer fields (a subset) is refused", async () => {
      await rejectsWith(copy("t-2", { components: bodyOnly }))
    })

    test("a copy with more fields (a superset) is refused", async () => {
      await rejectsWith(
        copy("t-2", {
          components: [
            { type: "BODY", text: "Hi {{1}}, order {{2}} for {{3}}" },
            ...bodyAndButton.slice(1),
          ],
        }),
      )
    })

    test("another language, another name or another format is refused", async () => {
      await rejectsWith(copy("t-2", { language: "en" }))
      await rejectsWith(copy("t-2", { name: "other" }))
      await rejectsWith(copy("t-2", { parameterFormat: "NAMED" }))
    })

    test("a template of another workspace (not returned by the locked read) is refused", async () => {
      lockReturns(source)

      await expect(
        upsert({ targetIds: ["t-1", "foreign"] }),
      ).rejects.toMatchObject({
        field: "targets",
        message: expect.stringContaining("foreign"),
      })
      expect(mocks.setContentSets).not.toHaveBeenCalled()
    })

    test("one bad target among good ones writes nothing and lists only the bad id", async () => {
      lockReturns(source, copy("t-2"), copy("t-3", { language: "en" }))

      await expect(
        upsert({ targetIds: ["t-1", "t-2", "t-3"] }),
      ).rejects.toMatchObject({ message: expect.stringMatching(endsWithT3) })
      expect(mocks.setContentSets).not.toHaveBeenCalled()
    })
  })
})

describe("deleteContentSet", () => {
  test("deletes the set by name on a subset of Pages and leaves the others", async () => {
    lockReturns(
      copy("t-1", {
        contentSets: [
          set("B", { "body.1": "B" }, true),
          set("Tết", { "body.1": "A" }),
        ],
      }),
      copy("t-2", { contentSets: [set("tết", { "body.1": "A" }, true)] }),
      copy("t-3", { contentSets: [set("B", { "body.1": "B" }, true)] }),
    )

    await expect(
      messengerMessageTemplateService.deleteContentSet({
        workspaceId: "ws-1",
        id: "t-1",
        name: "TẾT",
        targets: [
          { templateId: "t-1" },
          { templateId: "t-2" },
          { templateId: "t-3" },
        ],
      }),
    ).resolves.toEqual({ updated: 2, unchanged: 1 })

    const calls = written()
    expect(calls).toContainEqual({
      ids: ["t-1"],
      contentSets: [set("B", { "body.1": "B" }, true)],
    })
    expect(calls).toContainEqual({ ids: ["t-2"], contentSets: null })
    expect(calls.flatMap((call) => call.ids)).not.toContain("t-3")
  })

  test("the default set cannot be deleted while other sets exist, and nothing is written", async () => {
    lockReturns(
      copy("t-1", {
        contentSets: [
          set("Tết", { "body.1": "A" }, true),
          set("B", { "body.1": "B" }),
        ],
      }),
      copy("t-2", { contentSets: [set("Tết", { "body.1": "A" }, true)] }),
    )

    await expect(
      messengerMessageTemplateService.deleteContentSet({
        workspaceId: "ws-1",
        id: "t-1",
        name: "Tết",
        targets: [{ templateId: "t-1" }, { templateId: "t-2" }],
      }),
    ).rejects.toMatchObject({
      code: "validation",
      field: "name",
      message: expect.stringContaining("Page t-1"),
    })
    expect(mocks.setContentSets).not.toHaveBeenCalled()
  })

  test("the last remaining set may be deleted even when it is the default", async () => {
    lockReturns(
      copy("t-1", { contentSets: [set("Tết", { "body.1": "A" }, true)] }),
    )

    await expect(
      messengerMessageTemplateService.deleteContentSet({
        workspaceId: "ws-1",
        id: "t-1",
        name: "Tết",
      }),
    ).resolves.toEqual({ updated: 1, unchanged: 0 })
    expect(written()).toEqual([{ ids: ["t-1"], contentSets: null }])
  })

  test("a template listed twice in targets is refused, nothing is written", async () => {
    await expect(
      messengerMessageTemplateService.deleteContentSet({
        workspaceId: "ws-1",
        id: "t-1",
        name: "Tết",
        targets: [{ templateId: "t-1" }, { templateId: "t-1" }],
      }),
    ).rejects.toMatchObject({ code: "validation", field: "targets" })
    expect(mocks.setContentSets).not.toHaveBeenCalled()
  })

  test("targets outside the group are refused like a write", async () => {
    lockReturns(source, copy("t-2", { language: "en" }))

    await expect(
      messengerMessageTemplateService.deleteContentSet({
        workspaceId: "ws-1",
        id: "t-1",
        name: "Tết",
        targets: [{ templateId: "t-1" }, { templateId: "t-2" }],
      }),
    ).rejects.toMatchObject({ field: "targets" })
    expect(mocks.setContentSets).not.toHaveBeenCalled()
  })
})

describe("listContentSetsGroup", () => {
  test("reads the group in one repository query, with sets and coverage", async () => {
    mocks.listGroup.mockResolvedValue([
      copy("t-1", { contentSets: [set("Tết", { "body.1": "A" }, true)] }),
      copy("t-2", {
        contentSets: [set("Te\u0302\u0301t", { "body.1": "B" }, true)],
      }),
      copy("t-3", {
        components: bodyOnly,
        contentSets: [set("Other", { "body.1": "x" })],
      }),
    ])

    const group = await messengerMessageTemplateService.listContentSetsGroup({
      workspaceId: "ws-1",
      id: "t-1",
    })

    expect(mocks.listGroup).toHaveBeenCalledTimes(1)
    expect(mocks.findFirst).not.toHaveBeenCalled()
    expect(group.template).toEqual({ id: "t-1", name: "promo", language: "vi" })
    expect(group.copies.map((c) => [c.templateId, c.compatible])).toEqual([
      ["t-1", true],
      ["t-2", true],
      ["t-3", false],
    ])
    expect(group.sets).toEqual([{ name: "Tết", pageCount: 2 }])
  })

  test("a template outside the workspace is not found", async () => {
    mocks.listGroup.mockResolvedValue([])

    await expect(
      messengerMessageTemplateService.listContentSetsGroup({
        workspaceId: "ws-1",
        id: "foreign",
      }),
    ).rejects.toMatchObject({ code: "notFound" })
  })
})

describe("listContentSetsOverview", () => {
  const overviewRow = (
    id: string,
    overrides: Record<string, unknown> = {},
  ) => ({
    id,
    name: "promo",
    language: "vi",
    status: "APPROVED",
    parameterFormat: "POSITIONAL",
    components: bodyAndButton,
    pages: 3,
    filled: 2,
    coverage: "partial",
    fillable: true,
    otherVersions: true,
    groupSets: [
      set("Tết", { "body.1": "A" }, true),
      set("tết", { "body.1": "B" }, true),
    ],
    ...overrides,
  })
  const counts = { all: 5, none: 1, partial: 2, full: 1 }

  const overview = (
    props: {
      search?: string
      filter?: "all" | "none" | "partial" | "full"
      page?: number
      perPage?: number
    } = {},
  ) =>
    messengerMessageTemplateService.listContentSetsOverview({
      workspaceId: "ws-1",
      integrationMessengerId: "im-1",
      ...props,
    })

  test("filters, searches and paginates in one SQL call, with no per-row read", async () => {
    mocks.listOverview.mockResolvedValue({
      rows: [overviewRow("t-1")],
      matching: 25,
      counts,
    })

    const result = await overview({
      filter: "partial",
      search: "pro_mo",
      page: 2,
      perPage: 10,
    })

    expect(mocks.listOverview).toHaveBeenCalledTimes(1)
    expect(mocks.listOverview).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      integrationMessengerId: "im-1",
      filter: "partial",
      searchPattern: "%pro\\_mo%",
      limit: 10,
      offset: 10,
    })
    expect(result.pageCount).toBe(3)
    expect(result.counts).toEqual(counts)
  })

  test("coverage, set names and mixed values are the SQL row's", async () => {
    mocks.listOverview.mockResolvedValue({
      rows: [
        overviewRow("t-1"),
        overviewRow("t-9", {
          name: "solo",
          pages: 1,
          filled: 0,
          coverage: "none",
          otherVersions: false,
          groupSets: [],
        }),
      ],
      matching: 2,
      counts,
    })

    const result = await overview()

    expect(result.rows[0]).toMatchObject({
      templateId: "t-1",
      pageCount: 3,
      filledCount: 2,
      coverage: "partial",
      setNames: ["Tết"],
      hasMixedValues: true,
      hasOtherVersions: true,
    })
    expect(result.rows[1]).toMatchObject({
      templateId: "t-9",
      coverage: "none",
      setNames: [],
      hasMixedValues: false,
      hasOtherVersions: false,
    })
  })

  test("the same values under one set name on every Page are not mixed, in any key order or case", async () => {
    mocks.listOverview.mockResolvedValue({
      rows: [
        overviewRow("t-1", {
          groupSets: [
            set("Tết", { "body.1": "A", "body.2": "B" }, true),
            set("TẾT", { "body.2": "B", "body.1": "A" }, true),
          ],
        }),
      ],
      matching: 1,
      counts,
    })

    expect(await overview()).toMatchObject({
      rows: [{ setNames: ["Tết"], hasMixedValues: false }],
    })
  })

  test("a Page without the set, or with the field blank, does not make a field mixed", async () => {
    mocks.listOverview.mockResolvedValue({
      rows: [
        overviewRow("t-1", {
          groupSets: [
            set("Tết", { "body.1": "Ann" }),
            set("Tết", { "body.1": " " }),
            set("Other", { "body.1": "Zed" }),
          ],
        }),
      ],
      matching: 1,
      counts,
    })

    expect((await overview()).rows[0]?.hasMixedValues).toBe(false)
  })

  test("set names keep the order of their first copy", async () => {
    mocks.listOverview.mockResolvedValue({
      rows: [
        overviewRow("t-1", {
          groupSets: [
            set("Trung thu", { "body.1": "A" }),
            set("Tết", { "body.1": "A" }, true),
            set("trung thu", { "body.1": "A" }),
          ],
        }),
      ],
      matching: 1,
      counts,
    })

    expect((await overview()).rows[0]?.setNames).toEqual(["Trung thu", "Tết"])
  })

  test("an empty page still reports one page", async () => {
    mocks.listOverview.mockResolvedValue({ rows: [], matching: 0, counts })

    expect((await overview()).pageCount).toBe(1)
  })
})

describe("syncFromMeta", () => {
  test("prunes every set's values in the same upsert, with no extra query per row", async () => {
    const { PgDialect } = await import("drizzle-orm/pg-core")
    const upserts: {
      set: { contentSets: unknown; parameterSignature: string }
    }[] = []
    mocks.transaction.mockImplementation(
      async (run: (tx: unknown) => Promise<unknown>) =>
        await run({
          insert: () => ({
            values: () => ({
              onConflictDoUpdate: (config: {
                set: { contentSets: unknown }
              }) => {
                upserts.push(config)
                return Promise.resolve()
              },
            }),
          }),
        }),
    )

    await messengerMessageTemplateService.syncFromMeta({
      integrationMessengerId: "im-1",
      isPartialSync: true,
      templates: [
        {
          id: "meta-1",
          name: "promo",
          language: "vi",
          category: "UTILITY",
          status: "APPROVED",
          components: bodyOnly,
        },
      ],
    })

    expect(upserts).toHaveLength(1)
    // The signature is rewritten with the components, by the one function.
    expect(upserts[0]?.set.parameterSignature).toBe(
      JSON.stringify([
        "POSITIONAL",
        [["body.1", "body", "text", true, "{{1}}"]],
      ]),
    )
    const query = new PgDialect().sqlToQuery(
      upserts[0]?.set.contentSets as never,
    )
    expect(query.params).toContain("body.1")
    expect(query.params).not.toContain("body.2")
  })
})

describe("findEditableForWorkspace", () => {
  test.each([
    "APPROVED",
    "REJECTED",
    "PAUSED",
  ])("a %s template can be edited", async (status) => {
    mocks.findFirst.mockResolvedValue({
      id: "t-1",
      status,
      components: bodyOnly,
      contentSets: null,
    })

    await expect(
      messengerMessageTemplateService.findEditableForWorkspace({
        id: "t-1",
        workspaceId: "ws-1",
      }),
    ).resolves.toMatchObject({ id: "t-1", status })
  })

  test("a PENDING template (under review) is a 422", async () => {
    mocks.findFirst.mockResolvedValue({
      id: "t-1",
      status: "PENDING",
      components: bodyOnly,
      contentSets: null,
    })

    await expect(
      messengerMessageTemplateService.findEditableForWorkspace({
        id: "t-1",
        workspaceId: "ws-1",
      }),
    ).rejects.toMatchObject({ code: "validation", field: "status" })
  })

  test("a template of another workspace is a 404", async () => {
    mocks.findFirst.mockResolvedValue(undefined)

    await expect(
      messengerMessageTemplateService.findEditableForWorkspace({
        id: "t-1",
        workspaceId: "ws-1",
      }),
    ).rejects.toMatchObject({ code: "notFound" })
  })
})
