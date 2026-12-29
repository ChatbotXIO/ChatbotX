import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { useFormContext } from "react-hook-form"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  calls: [] as { action: string; input: unknown }[],
  deleteError: null as string | null,
  loadGroup: vi.fn(),
}))

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key} ${JSON.stringify(values)}` : key,
}))
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }))
vi.mock("next-safe-action/hooks", () => ({
  useAction: (
    action: { name: string },
    options: {
      onSuccess?: (result: { data: unknown }) => void
      onError?: (result: { error: { serverError?: string } }) => void
    },
  ) => ({
    isPending: false,
    execute: (input: unknown) => {
      mocks.calls.push({ action: action.name, input })
      if (action.name === "delete" && mocks.deleteError) {
        options.onError?.({ error: { serverError: mocks.deleteError } })
        return
      }
      options.onSuccess?.({ data: { updated: 1, unchanged: 0 } })
    },
  }),
}))
vi.mock(
  "@/features/integration-messenger/message-templates/actions/content-sets",
  () => ({
    upsertMessengerTemplateContentSetAction: {
      bind: () => ({ name: "upsert" }),
    },
    deleteMessengerTemplateContentSetAction: {
      bind: () => ({ name: "delete" }),
    },
  }),
)
vi.mock("@/lib/orpc/query", () => ({
  orpc: {
    messengerMessageTemplateAPIs: {
      key: () => ["messengerMessageTemplateAPIs"],
      getMessengerTemplateContentSetsGroupInternalAPI: {
        queryOptions: () => ({
          queryKey: ["group"],
          queryFn: mocks.loadGroup,
        }),
      },
    },
  },
}))
vi.mock("@/components/tiptap/tiptap-editor-field", () => ({
  TiptapEditorField: ({ name }: { name: string }) => {
    const { register } = useFormContext()
    return <input aria-label={name} {...register(name)} />
  },
}))
vi.mock(
  "@/features/integration-messenger/message-templates/components/template-preview",
  () => ({ MessengerTemplatePreview: () => <div data-testid="preview" /> }),
)

// jsdom lacks PointerEvent, which the radio and checkbox primitives construct.
if (!window.PointerEvent) {
  window.PointerEvent = MouseEvent as unknown as typeof PointerEvent
}

const { ContentSetsEditor } = await import(
  "@/features/integration-messenger/message-templates/content-sets-editor"
)

const parameters = [
  {
    key: "body.1",
    component: "body" as const,
    kind: "text" as const,
    required: true,
    placeholder: "{{1}}",
  },
  {
    key: "body.2",
    component: "body" as const,
    kind: "text" as const,
    required: true,
    placeholder: "{{2}}",
  },
]
const row = {
  templateId: "t-1",
  name: "order_update",
  language: "vi",
  status: "APPROVED",
  parameterFormat: "POSITIONAL",
  components: [{ type: "BODY", text: "Hi {{1}}, order {{2}}" }],
  parameters,
  pageCount: 3,
  filledCount: 2,
  coverage: "partial" as const,
  setNames: ["Mặc định", "Tết"],
  hasMixedValues: true,
  hasOtherVersions: true,
}

const set = (
  name: string,
  params: Record<string, string>,
  isDefault = false,
) => ({ name, isDefault, params })
const copy = (
  templateId: string,
  contentSets: ReturnType<typeof set>[],
  extra: Partial<{ compatible: boolean; status: string }> = {},
) => ({
  templateId,
  integrationMessengerId: `im-${templateId}`,
  pageName: `Page ${templateId}`,
  status: extra.status ?? "APPROVED",
  contentSets,
  compatible: extra.compatible ?? true,
})

const group = {
  template: { id: "t-1", name: "order_update", language: "vi" },
  parameters,
  copies: [
    copy("t-1", [
      set("Mặc định", { "body.1": "Ann" }, true),
      set("Tết", { "body.1": "Chúc" }),
    ]),
    copy("t-2", [set("Mặc định", { "body.1": "Bo" }, true)]),
    copy("t-3", []),
    copy("t-4", [], { compatible: false }),
  ],
  sets: [
    { name: "Mặc định", pageCount: 2 },
    { name: "Tết", pageCount: 1 },
  ],
}
const emptyGroup = {
  ...group,
  copies: [copy("t-1", []), copy("t-2", [])],
  sets: [],
}

let container: HTMLDivElement
let root: Root
let client: QueryClient

const flush = async () => {
  for (let tick = 0; tick < 4; tick += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
  }
}

const render = async () => {
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
  client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  act(() => {
    root.render(
      <QueryClientProvider client={client}>
        <ContentSetsEditor
          integrationMessenger={{ id: "im-1", workspaceId: "ws-1" }}
          onClose={vi.fn()}
          row={row}
        />
      </QueryClientProvider>,
    )
  })
  await flush()
}

const text = () => document.body.textContent ?? ""
const click = (element: Element | null | undefined) => {
  act(() => (element as HTMLElement).click())
}
const buttonWith = (label: string) =>
  Array.from(document.body.querySelectorAll("button")).find((button) =>
    button.textContent?.includes(label),
  )
const type = (selector: string, value: string) => {
  const input = document.body.querySelector<HTMLInputElement>(selector)
  const setter = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    "value",
  )?.set
  act(() => {
    setter?.call(input, value)
    input?.dispatchEvent(new Event("input", { bubbles: true }))
  })
}
const radioLabelled = (label: string) =>
  Array.from(document.body.querySelectorAll('[role="radio"]')).find((radio) =>
    radio.closest("label")?.textContent?.includes(label),
  )
const saveButton = () =>
  Array.from(document.body.querySelectorAll("button")).find((button) =>
    ["actions.save", "contentSets.saveMany"].some((key) =>
      button.textContent?.includes(key),
    ),
  ) as HTMLButtonElement
const pageRow = (pageName: string) =>
  Array.from(document.body.querySelectorAll("tbody tr")).find((item) =>
    item.textContent?.includes(pageName),
  )
const rowButton = (pageName: string, label: string) =>
  Array.from(pageRow(pageName)?.querySelectorAll("button") ?? []).find(
    (button) => button.getAttribute("aria-label")?.includes(label),
  )
const upserts = () => mocks.calls.filter((call) => call.action === "upsert")

beforeEach(() => {
  vi.clearAllMocks()
  mocks.calls.length = 0
  mocks.deleteError = null
  mocks.loadGroup.mockResolvedValue(group)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  document.body.innerHTML = ""
})

describe("ContentSetsEditor states", () => {
  test("a skeleton while the Pages load, never the empty or error text", async () => {
    mocks.loadGroup.mockReturnValue(new Promise(() => undefined))
    await render()

    expect(
      document.body.querySelector(
        '[data-testid="content-sets-editor-skeleton"]',
      ),
    ).not.toBeNull()
    expect(text()).not.toContain("loadError")
  })

  test("a failed read shows the error with a retry, and Save stays disabled", async () => {
    mocks.loadGroup.mockRejectedValue(new Error("boom"))
    await render()

    expect(text()).toContain("contentSets.loadError")
    expect(saveButton().disabled).toBe(true)

    mocks.loadGroup.mockResolvedValue(group)
    click(buttonWith("contentSets.retry"))
    await flush()

    expect(mocks.loadGroup).toHaveBeenCalledTimes(2)
    expect(text()).toContain("contentSets.contentTitle")
  })
})

describe("the set list", () => {
  test("lists the sets with their coverage and opens on the Page's default set", async () => {
    await render()

    expect(text()).toContain("Mặc định")
    expect(text()).toContain("Tết")
    expect(text()).toContain('contentSets.setCoverage {"pages":2,"total":3}')
    expect(
      document.body.querySelector<HTMLInputElement>('input[name="name"]')
        ?.value,
    ).toBe("Mặc định")
  })

  test("the only default of a template with other sets cannot be unchecked", async () => {
    await render()

    const checkbox = document.body.querySelector('[role="checkbox"]')
    expect(checkbox?.hasAttribute("data-disabled")).toBe(true)
    expect(text()).toContain("contentSets.defaultLocked")
  })

  test("a template with no set starts a first set named Mặc định and set as the default", async () => {
    mocks.loadGroup.mockResolvedValue(emptyGroup)
    await render()

    expect(
      document.body.querySelector<HTMLInputElement>('input[name="name"]')
        ?.value,
    ).toBe("messenger.messageTemplate.contentSets.defaultSetName")
    expect(
      document.body
        .querySelector('[role="checkbox"]')
        ?.getAttribute("aria-checked"),
    ).toBe("true")
    expect(saveButton().disabled).toBe(true)
    expect(text()).toContain("contentSets.needsAValue")

    type('input[name="params.body[0].text"]', "Xin chào")
    click(saveButton())

    expect(upserts()[0]?.input).toEqual({
      name: "messenger.messageTemplate.contentSets.defaultSetName",
      params: { "body.1": "Xin chào" },
      isDefault: undefined,
      renameFrom: undefined,
      targets: [{ templateId: "t-1" }],
    })
  })

  test("a new set named like a set another Page holds differently starts that Page custom, so resetting it is a change", async () => {
    mocks.loadGroup.mockResolvedValue({
      ...emptyGroup,
      copies: [
        copy("t-1", []),
        copy("t-2", [
          set(
            "messenger.messageTemplate.contentSets.defaultSetName",
            { "body.1": "Riêng" },
            true,
          ),
        ]),
      ],
    })
    await render()
    click(radioLabelled("contentSets.scope.many"))
    expect(pageRow("Page t-2")?.textContent).toContain(
      "contentSets.tags.custom",
    )

    click(rowButton("Page t-2", "pages.useShared"))
    click(
      document.body.querySelector(
        '[data-slot="sheet-content"] button[class*="absolute"]',
      ),
    )
    await flush()

    expect(text()).toContain("contentSets.discard.title")
  })

  test("switching sets with unsaved changes asks before discarding them", async () => {
    await render()
    type('input[name="params.body[0].text"]', "edited")

    click(buttonWith("Tết"))
    expect(text()).toContain("contentSets.discard.title")

    click(buttonWith("contentSets.discard.keep"))
    expect(
      document.body.querySelector<HTMLInputElement>('input[name="name"]')
        ?.value,
    ).toBe("Mặc định")

    click(buttonWith("Tết"))
    click(buttonWith("contentSets.discard.confirm"))
    await flush()
    expect(
      document.body.querySelector<HTMLInputElement>('input[name="name"]')
        ?.value,
    ).toBe("Tết")
  })

  test("a refetch of the Pages keeps the edits the user has not saved", async () => {
    await render()
    type('input[name="params.body[0].text"]', "edited")

    await act(async () => {
      await client.invalidateQueries({ queryKey: ["group"] })
    })
    await flush()

    expect(mocks.loadGroup).toHaveBeenCalledTimes(2)
    expect(
      document.body.querySelector<HTMLInputElement>(
        'input[name="params.body[0].text"]',
      )?.value,
    ).toBe("edited")
  })
})

describe("opening a set that lives on several Pages", () => {
  const closeSheet = async () => {
    click(
      document.body.querySelector(
        '[data-slot="sheet-content"] button[class*="absolute"]',
      ),
    )
    await flush()
  }
  const isChecked = (radio: Element | null | undefined) =>
    radio?.getAttribute("aria-checked") === "true"
  const pageChecked = (pageName: string) =>
    pageRow(pageName)
      ?.querySelector('[role="checkbox"]')
      ?.getAttribute("aria-checked")

  test("a set on 2/2 Pages opens on 'choose Pages' with both ticked and nothing to discard", async () => {
    await render()

    expect(isChecked(radioLabelled("contentSets.scope.many"))).toBe(true)
    expect(pageChecked("Page t-1")).toBe("true")
    expect(pageChecked("Page t-2")).toBe("true")
    expect(pageChecked("Page t-3")).toBe("false")
    expect(text()).toContain('"count":2,"shared":1,"custom":1')

    await closeSheet()

    expect(text()).not.toContain("contentSets.discard.title")
  })

  test("a Page holding other values starts custom, so the save keeps them", async () => {
    await render()

    expect(pageRow("Page t-2")?.textContent).toContain(
      "contentSets.tags.custom",
    )
  })

  test("saving right after opening sends every Page that holds the set", async () => {
    await render()

    click(saveButton())

    expect(upserts()[0]?.input).toMatchObject({
      targets: [
        { templateId: "t-1" },
        { templateId: "t-2", params: { "body.1": "Bo" } },
      ],
    })
  })

  test("a set only on this Page opens on 'this Page only'", async () => {
    await render()
    click(buttonWith("Tết"))
    await flush()

    expect(isChecked(radioLabelled("contentSets.scope.one"))).toBe(true)
  })

  test("a new set opens on 'this Page only'", async () => {
    mocks.loadGroup.mockResolvedValue(emptyGroup)
    await render()

    expect(isChecked(radioLabelled("contentSets.scope.one"))).toBe(true)
  })
})

describe("saving a set", () => {
  test("'this Page only' saves the set on this template, with no confirmation", async () => {
    await render()
    click(radioLabelled("contentSets.scope.one"))

    click(saveButton())

    expect(upserts()[0]?.input).toEqual({
      name: "Mặc định",
      params: { "body.1": "Ann" },
      isDefault: undefined,
      renameFrom: undefined,
      targets: [{ templateId: "t-1" }],
    })
  })

  test("the default flag is sent only when the user changed it", async () => {
    await render()
    click(buttonWith("Tết"))
    type('input[name="params.body[0].text"]', "Chúc mừng")
    click(saveButton())
    expect(upserts()[0]?.input).toMatchObject({ isDefault: undefined })
  })

  test("making a set the default saves without asking and tags the Page whose default moves", async () => {
    await render()
    click(buttonWith("Tết"))
    click(radioLabelled("contentSets.scope.many"))
    click(document.body.querySelector('[role="checkbox"]'))

    expect(pageRow("Page t-2")?.textContent).toContain(
      "contentSets.tags.becomesDefault",
    )

    click(saveButton())

    expect(document.body.querySelector('[role="alertdialog"]')).toBeNull()
    expect(upserts()[0]?.input).toMatchObject({ isDefault: true })
  })

  describe("Pages with their own content", () => {
    const inSync = {
      ...group,
      copies: [
        copy("t-1", [set("Tết", { "body.1": "Chúc" })]),
        copy("t-2", [set("Tết", { "body.1": "Chúc" })]),
        copy("t-3", [set("Tết", { "body.1": "Chúc" })]),
      ],
      sets: [{ name: "Tết", pageCount: 3 }],
    }
    const separate = {
      ...inSync,
      copies: [
        copy("t-1", [set("Tết", { "body.1": "Chúc" })]),
        copy("t-2", [set("Tết", { "body.1": "Chúc" })]),
        copy("t-3", [set("Tết", { "body.1": "Riêng" })]),
      ],
    }
    const ownField = (id: string) =>
      document.body.querySelector<HTMLInputElement>(
        `input[name="pages.p${id}.body[0].text"]`,
      )
    const summary = (shared: number, custom: number) =>
      `contentSets.summary.many {"count":3,"shared":${shared},"custom":${custom}}`

    test("a set identical on every Page saves to all of them with the shared values, without asking", async () => {
      mocks.loadGroup.mockResolvedValue(inSync)
      await render()
      click(radioLabelled("contentSets.scope.many"))
      type('input[name="params.body[0].text"]', "Chúc mừng")

      expect(text()).not.toContain("contentSets.tags.custom")
      expect(text()).toContain(summary(3, 0))

      click(saveButton())

      expect(document.body.querySelector('[role="alertdialog"]')).toBeNull()
      expect(upserts()[0]?.input).toMatchObject({
        name: "Tết",
        params: { "body.1": "Chúc mừng" },
        targets: [
          { templateId: "t-1" },
          { templateId: "t-2" },
          { templateId: "t-3" },
        ],
      })
    })

    test("a Page that was edited separately starts collapsed in custom mode and keeps its own values on save", async () => {
      mocks.loadGroup.mockResolvedValue(separate)
      await render()
      click(radioLabelled("contentSets.scope.many"))
      type('input[name="params.body[0].text"]', "Chúc mừng")

      const row = pageRow("Page t-3")
      expect(row?.textContent).toContain("contentSets.tags.custom")
      expect(row?.textContent).toContain("Riêng")
      expect(
        row?.querySelector('[role="img"][aria-label*="pages.customIcon"]'),
      ).not.toBeNull()
      expect(ownField("t-3")).toBeNull()
      expect(text()).toContain(summary(2, 1))

      click(saveButton())

      expect(upserts()[0]?.input).toMatchObject({
        params: { "body.1": "Chúc mừng" },
        targets: [
          { templateId: "t-1" },
          { templateId: "t-2" },
          { templateId: "t-3", params: { "body.1": "Riêng" } },
        ],
      })
    })

    test("editing only a custom Page's own values counts as unsaved when closing", async () => {
      mocks.loadGroup.mockResolvedValue(separate)
      await render()
      click(radioLabelled("contentSets.scope.many"))
      click(rowButton("Page t-3", "pages.editOwn"))
      type('input[name="pages.pt-3.body[0].text"]', "Đổi riêng")

      click(
        document.body.querySelector(
          '[data-slot="sheet-content"] button[class*="absolute"]',
        ),
      )
      await flush()

      expect(text()).toContain("contentSets.discard.title")
    })

    test("a custom Page still shows that saving moves its default", async () => {
      mocks.loadGroup.mockResolvedValue({
        ...separate,
        copies: [
          copy("t-1", [set("Tết", { "body.1": "Chúc" })]),
          copy("t-2", [set("Tết", { "body.1": "Chúc" })]),
          copy("t-3", [
            set("Mặc định", { "body.1": "Mặc" }, true),
            set("Tết", { "body.1": "Riêng" }),
          ]),
        ],
      })
      await render()
      click(radioLabelled("contentSets.scope.many"))
      click(document.body.querySelector('[role="checkbox"]'))

      expect(pageRow("Page t-3")?.textContent).toContain(
        "contentSets.tags.custom",
      )
      expect(pageRow("Page t-3")?.textContent).toContain(
        "contentSets.tags.becomesDefault",
      )
    })

    test("the pencil makes a shared Page custom and opens its fields, the reset icon reverts it", async () => {
      mocks.loadGroup.mockResolvedValue(inSync)
      await render()
      click(radioLabelled("contentSets.scope.many"))

      click(rowButton("Page t-2", "pages.editCustom"))

      expect(ownField("t-2")?.value).toBe("Chúc")
      expect(pageRow("Page t-2")?.textContent).toContain(
        "contentSets.tags.custom",
      )
      expect(
        rowButton("Page t-2", "pages.collapse")?.getAttribute("aria-expanded"),
      ).toBe("true")
      type('input[name="pages.pt-2.body[0].text"]', "Của Trang 2")
      click(saveButton())
      expect(upserts()[0]?.input).toMatchObject({
        targets: [
          { templateId: "t-1" },
          { templateId: "t-2", params: { "body.1": "Của Trang 2" } },
          { templateId: "t-3" },
        ],
      })
    })

    test("the reset icon reverts a custom Page to the shared content", async () => {
      mocks.loadGroup.mockResolvedValue(inSync)
      await render()
      click(radioLabelled("contentSets.scope.many"))
      click(rowButton("Page t-2", "pages.editCustom"))

      click(rowButton("Page t-2", "pages.useShared"))

      expect(ownField("t-2")).toBeNull()
      expect(pageRow("Page t-2")?.textContent).not.toContain(
        "contentSets.tags.custom",
      )
      expect(text()).toContain(summary(3, 0))
    })

    test("choosing a Page's own content and then the shared one again leaves nothing to discard", async () => {
      mocks.loadGroup.mockResolvedValue(inSync)
      await render()
      click(radioLabelled("contentSets.scope.many"))
      click(rowButton("Page t-2", "pages.editCustom"))
      click(rowButton("Page t-2", "pages.useShared"))

      click(buttonWith("contentSets.addSet"))

      expect(text()).not.toContain("contentSets.discard.title")
    })

    test("a custom row collapses and reopens with the pencil and keeps what was typed", async () => {
      mocks.loadGroup.mockResolvedValue(separate)
      await render()
      click(radioLabelled("contentSets.scope.many"))

      click(rowButton("Page t-3", "pages.editOwn"))
      expect(ownField("t-3")?.value).toBe("Riêng")
      type('input[name="pages.pt-3.body[0].text"]', "Đã sửa")

      click(rowButton("Page t-3", "pages.collapse"))
      expect(ownField("t-3")).toBeNull()
      expect(pageRow("Page t-3")?.textContent).toContain("Đã sửa")

      click(rowButton("Page t-3", "pages.editOwn"))
      expect(ownField("t-3")?.value).toBe("Đã sửa")
    })

    test("only one row is open at a time", async () => {
      mocks.loadGroup.mockResolvedValue(separate)
      await render()
      click(radioLabelled("contentSets.scope.many"))

      click(rowButton("Page t-3", "pages.editOwn"))
      click(rowButton("Page t-2", "pages.editCustom"))

      expect(ownField("t-2")).not.toBeNull()
      expect(ownField("t-3")).toBeNull()
    })

    test("reset all puts every Page back to the shared content", async () => {
      mocks.loadGroup.mockResolvedValue(separate)
      await render()
      click(radioLabelled("contentSets.scope.many"))
      click(rowButton("Page t-2", "pages.editCustom"))
      expect(text()).toContain(summary(1, 2))

      click(buttonWith("pages.resetAll"))

      expect(text()).toContain(summary(3, 0))
      expect(ownField("t-2")).toBeNull()
      click(saveButton())
      expect(upserts()[0]?.input).toMatchObject({
        targets: [
          { templateId: "t-1" },
          { templateId: "t-2" },
          { templateId: "t-3" },
        ],
      })
    })

    test("the chips count the Pages and only hide rows, never change the selection", async () => {
      mocks.loadGroup.mockResolvedValue(separate)
      await render()
      click(radioLabelled("contentSets.scope.many"))

      expect(text()).toContain('pages.filters.all {"count":3}')
      expect(text()).toContain('pages.filters.shared {"count":2}')
      expect(text()).toContain('pages.filters.custom {"count":1}')

      click(buttonWith("pages.filters.custom"))

      expect(pageRow("Page t-3")).toBeDefined()
      expect(pageRow("Page t-2")).toBeUndefined()
      click(saveButton())
      expect(
        (upserts()[0]?.input as { targets: unknown[] }).targets,
      ).toHaveLength(3)
    })

    test("an own content left empty blocks saving and says why", async () => {
      mocks.loadGroup.mockResolvedValue(separate)
      await render()
      click(radioLabelled("contentSets.scope.many"))
      click(rowButton("Page t-3", "pages.editOwn"))

      type('input[name="pages.pt-3.body[0].text"]', "")

      expect(saveButton().disabled).toBe(true)
      expect(text()).toContain("pages.customEmpty")
    })

    test("the shared fields start from the default set when this Page has no copy of the set", async () => {
      mocks.loadGroup.mockResolvedValue({
        ...group,
        copies: [
          copy("t-1", [set("Mặc định", { "body.1": "Mặc định của 1" }, true)]),
          copy("t-2", []),
        ],
      })
      await render()
      click(buttonWith("contentSets.addSet"))

      expect(
        document.body.querySelector<HTMLInputElement>(
          'input[name="params.body[0].text"]',
        )?.value,
      ).toBe("Mặc định của 1")
    })
  })

  test("a default locked on another Page can be ticked and unticked again by the user, sending no flag", async () => {
    mocks.loadGroup.mockResolvedValue({
      ...group,
      copies: [
        copy("t-1", [
          set("Mặc định", { "body.1": "Ann" }, true),
          set("Tết", { "body.1": "Chúc" }),
        ]),
        copy("t-2", [
          set("Mặc định", { "body.1": "Bo" }),
          set("Tết", { "body.1": "Chúc" }, true),
        ]),
      ],
    })
    await render()
    click(buttonWith("Tết"))
    click(radioLabelled("contentSets.scope.many"))
    const checkbox = () => document.body.querySelector('[role="checkbox"]')

    click(checkbox())

    expect(checkbox()?.getAttribute("aria-checked")).toBe("true")
    expect(checkbox()?.hasAttribute("data-disabled")).toBe(false)
    expect(text()).not.toContain("contentSets.defaultLocked")

    click(checkbox())
    type('input[name="params.body[0].text"]', "Chúc mừng")
    click(saveButton())

    expect(checkbox()?.getAttribute("aria-checked")).toBe("false")
    expect(upserts()[0]?.input).toMatchObject({ isDefault: undefined })
  })

  test("the save button and the summary follow the chosen scope", async () => {
    mocks.loadGroup.mockResolvedValue({
      ...group,
      copies: [group.copies[0], group.copies[2]],
      sets: [{ name: "Mặc định", pageCount: 1 }],
    })
    await render()
    expect(text()).toContain("contentSets.summary.one")

    click(radioLabelled("contentSets.scope.many"))

    expect(text()).toContain("contentSets.summary.many")
    expect(text()).not.toContain("contentSets.summary.one")
    expect(text()).toContain('contentSets.saveMany {"count":2}')
  })

  test("the name typed for a new set shows in the list instead of New set", async () => {
    await render()
    click(buttonWith("contentSets.addSet"))
    expect(text()).toContain("contentSets.newSet")

    type('input[name="name"]', "Trung thu")

    expect(
      document.body.querySelector("nav li span.border-dashed")?.textContent,
    ).toBe("Trung thu")
  })

  test("renaming offers only the Pages that have the set", async () => {
    await render()
    click(buttonWith("Tết"))
    click(radioLabelled("contentSets.scope.many"))
    type('input[name="name"]', "Tết 2027")

    expect(text()).toContain("contentSets.pages.lacksSet")
    click(saveButton())
    expect(upserts()[0]?.input).toMatchObject({
      renameFrom: "Tết",
      targets: [{ templateId: "t-1" }],
    })
  })

  test("opening the delete dialog and cancelling does not mark the set as changed", async () => {
    await render()
    click(buttonWith("contentSets.deleteSet"))
    click(buttonWith("actions.cancel"))
    await flush()

    click(buttonWith("Tết"))

    expect(text()).not.toContain("contentSets.discard.title")
  })

  test("closing with unsaved edits asks first, and cancel keeps the editor", async () => {
    await render()
    type('input[name="params.body[0].text"]', "edited")

    click(
      document.body.querySelector(
        '[data-slot="sheet-content"] button[class*="absolute"]',
      ),
    )
    await flush()

    expect(text()).toContain("contentSets.discard.title")
  })

  test("renaming sends the old name as renameFrom", async () => {
    await render()
    click(buttonWith("Tết"))
    type('input[name="name"]', "Tết 2027")

    click(saveButton())

    expect(upserts()[0]?.input).toMatchObject({
      name: "Tết 2027",
      renameFrom: "Tết",
    })
  })

  test("a name another set already has, in any case, blocks saving", async () => {
    await render()
    click(buttonWith("Tết"))
    type('input[name="name"]', "mặc định")

    expect(saveButton().disabled).toBe(true)
    expect(text()).toContain("contentSets.setNameTaken")
  })

  test("'choose Pages' is a table of Pages with their content, tag and a disabled, explained incompatible one", async () => {
    await render()
    click(radioLabelled("contentSets.scope.many"))

    const headers = Array.from(document.body.querySelectorAll("th")).map(
      (header) => header.textContent,
    )
    expect(headers).toEqual([
      "",
      "messenger.messageTemplate.contentSets.pages.columnPage",
      "messenger.messageTemplate.contentSets.pages.columnContent",
      "messenger.messageTemplate.contentSets.pages.columnStatus",
      "messenger.messageTemplate.contentSets.pages.columnActions",
    ])
    expect(pageRow("Page t-2")?.textContent).toContain("Bo")
    expect(pageRow("Page t-3")?.textContent).toContain("contentSets.tags.fill")
    const incompatible = Array.from(
      document.body.querySelectorAll('[role="checkbox"]'),
    ).find((box) => box.getAttribute("aria-label") === "Page t-4")
    expect(incompatible?.hasAttribute("data-disabled")).toBe(true)
    expect(text()).toContain("contentSets.pages.differentFields")
  })
})

describe("deleting a set", () => {
  const openDelete = () => click(buttonWith("contentSets.deleteSet"))
  const deletes = () => mocks.calls.filter((call) => call.action === "delete")

  test("offers this Page or every Page that has the set, and warns it cannot be undone", async () => {
    await render()
    click(buttonWith("Tết"))
    openDelete()

    const dialog = document.body.querySelector('[role="alertdialog"]')
    expect(dialog?.textContent).toContain("contentSets.delete.title")
    expect(dialog?.textContent).toContain("contentSets.scope.one")
    expect(dialog?.textContent).toContain('contentSets.delete.all {"count":1}')
    expect(dialog?.textContent).toContain("contentSets.delete.irreversible")
  })

  test("deletes on this Page only by default", async () => {
    await render()
    click(buttonWith("Tết"))
    openDelete()

    click(buttonWith("contentSets.delete.confirmOne"))

    expect(deletes()[0]?.input).toEqual({
      name: "Tết",
      targets: [{ templateId: "t-1" }],
    })
  })

  test("'all Pages' targets exactly the Pages that have the set", async () => {
    await render()
    openDelete()
    click(radioLabelled("contentSets.delete.all"))

    click(buttonWith("contentSets.delete.confirmAll"))

    expect(deletes()[0]?.input).toEqual({
      name: "Mặc định",
      targets: [{ templateId: "t-1" }, { templateId: "t-2" }],
    })
  })

  test("the server's default-set rule is shown in the dialog", async () => {
    mocks.deleteError = "Make another set the default first"
    await render()
    openDelete()

    click(buttonWith("contentSets.delete.confirmOne"))

    expect(
      document.body.querySelector('[role="alertdialog"] [role="alert"]')
        ?.textContent,
    ).toBe("Make another set the default first")
  })
})
