import { act, type ReactElement } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, describe, expect, test, vi } from "vitest"
import type { InboxUrlFilters } from "../src/features/conversations/lib/conversation-filter-url"
import {
  MAX_ALL_MATCH_VALUES,
  MAX_FILTER_POSTS,
  MAX_FILTER_VALUES,
} from "../src/features/conversations/schema/query"

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key}:${JSON.stringify(values)}` : key,
}))

const { useFilterValueLabelsMock, useInfiniteQueryMock, useQueryMock } =
  vi.hoisted(() => ({
    useFilterValueLabelsMock: vi.fn(),
    useInfiniteQueryMock: vi.fn(),
    useQueryMock: vi.fn(),
  }))
vi.mock("@tanstack/react-query", () => ({
  keepPreviousData: (previous: unknown) => previous,
  useInfiniteQuery: useInfiniteQueryMock,
  useQuery: useQueryMock,
}))
// The names of the ids a filter carries, looked up by id (the contact filter's hook).
vi.mock("@/features/contact-filter/components/use-filter-value-labels", () => ({
  useFilterValueLabels: useFilterValueLabelsMock,
}))
// Each procedure's options carry its name (and the website list its kind), so a
// test can answer every query of the popover differently.
const procedure = (name: string) => ({
  infiniteOptions: (options: {
    input?: (cursor: undefined) => { referenceType?: string }
  }) => ({ name, referenceType: options.input?.(undefined).referenceType }),
  queryOptions: () => ({ name }),
})
vi.mock("@/lib/orpc/query", () => ({
  orpc: {
    channelPostManagementAPIs: {
      privateListPostTopicsAPI: procedure("topics"),
      privateListManagedChannelPostsAPI: procedure("posts"),
    },
    tagsAPI: { privateListWorkspaceTagOptionsAPI: procedure("tags") },
    contactFilterAPI: { listActivityValueOptionsAPI: procedure("ads") },
    conversationsAPI: {
      listWebsiteSourcesAuthenticatedAPI: procedure("website"),
    },
  },
}))
vi.mock("@/hooks/routing", () => ({ useWorkspaceId: () => "ws-1" }))
// What the real hooks return: grouped agents and teams, and no "unassigned".
vi.mock("@/features/users/provider/user-hook", () => ({
  useContactAssigneeMultiSelectOptions: () => ({
    isPending: false,
    groups: [
      {
        heading: "Agents",
        options: [
          { label: "Ann", value: "u_1" },
          { label: "Bob", value: "u_2" },
        ],
      },
      { heading: "Teams", options: [{ label: "Support", value: "t_3" }] },
    ],
  }),
}))
vi.mock("@/features/channel-posts/lib/post-title", () => ({
  formatPostTitle: (post: { caption: string }) => post.caption,
}))
// jsdom has no PointerEvent constructor; Base UI's checkbox dispatches one when
// its label or box is clicked.
if (typeof globalThis.PointerEvent === "undefined") {
  class PointerEventPolyfill extends MouseEvent {
    constructor(type: string, params: MouseEventInit = {}) {
      super(type, params)
    }
  }
  Object.assign(globalThis, { PointerEvent: PointerEventPolyfill })
}

const { SourceFilter } = await import(
  "../src/features/conversations/components/filters/source-filter"
)
const { TagFilter } = await import(
  "../src/features/conversations/components/filters/tag-filter"
)
const { AssigneeSection, OrdersSection } = await import(
  "../src/features/conversations/components/filters/funnel-sections"
)

let container: HTMLDivElement | null = null
let root: Root | null = null

const render = (ui: ReactElement): HTMLDivElement => {
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
  act(() => root?.render(ui))
  return container
}

/** Opens the popover the way a user does; its content mounts in a portal on the body. */
const openPopover = (trigger: Element | null) => {
  click(trigger)
  expect(document.querySelector('[data-slot="popover-content"]')).not.toBeNull()
}

const click = (element: Element | null) => {
  expect(element).not.toBeNull()
  act(() => {
    element?.dispatchEvent(new MouseEvent("click", { bubbles: true }))
  })
}

afterEach(() => {
  act(() => root?.unmount())
  container?.remove()
  container = null
  root = null
  vi.clearAllMocks()
  useFilterValueLabelsMock.mockReset()
})

type QueryState = {
  data?: unknown
  isPending?: boolean
  isError?: boolean
  hasNextPage?: boolean
}

type SourceQueries = {
  /** The ads the Ads tab lists. */
  ads?: QueryState
  /** The pages and the parameters the Website tab lists, by kind. */
  website?: { webPage?: QueryState; webParam?: QueryState }
}

const renderSource = (
  filters: InboxUrlFilters = {},
  items: { id: string; caption: string }[] = [
    { id: "p1", caption: "Post one" },
  ],
  queries: SourceQueries = {},
) => {
  useInfiniteQueryMock.mockImplementation(
    (options: { name: string; referenceType?: "webPage" | "webParam" }) =>
      options.name === "website"
        ? {
            data: { pages: [{ data: [] }] },
            isPending: false,
            isError: false,
            ...queries.website?.[options.referenceType ?? "webPage"],
          }
        : { data: { pages: [{ items }] }, isPending: false, isError: false },
  )
  useQueryMock.mockImplementation((options: { name: string }) =>
    options.name === "ads"
      ? { data: { data: [] }, isPending: false, isError: false, ...queries.ads }
      : { data: { items: [] } },
  )
  const onChange = vi.fn()
  const el = render(<SourceFilter filters={filters} onChange={onChange} />)
  openPopover(el.querySelector("button"))
  return { el: document.body, onChange }
}

const postCard = (
  root: ParentNode,
  caption: string,
): HTMLButtonElement | null =>
  Array.from(root.querySelectorAll<HTMLButtonElement>("button")).find(
    (button) => button.querySelector("p")?.textContent === caption,
  ) ?? null

describe("the source popover", () => {
  test("the source popover keeps a draft until Filter or Filter (exclude)", () => {
    const { el, onChange } = renderSource({})
    click(postCard(el, "Post one"))
    expect(onChange).not.toHaveBeenCalled()
    const buttons = Array.from(el.querySelectorAll("button"))
    click(
      buttons.find(
        (b) => b.textContent === "inboxFilters.source.applyExclude",
      ) ?? null,
    )
    expect(onChange).toHaveBeenLastCalledWith({
      kind: "comment",
      postIds: undefined,
      excludePostIds: ["p1"],
    })
  })
})

describe("the source popover at the post limit", () => {
  test("disables the unselected cards, and unselecting one enables them again", () => {
    const items = Array.from({ length: MAX_FILTER_POSTS + 1 }, (_, index) => ({
      id: String(index + 1),
      caption: `Post ${index + 1}`,
    }))
    const selected = items.slice(0, MAX_FILTER_POSTS).map((post) => post.id)
    const { el } = renderSource({ postIds: selected }, items)
    const extra = `Post ${MAX_FILTER_POSTS + 1}`

    expect(postCard(el, extra)?.disabled).toBe(true)
    expect(postCard(el, "Post 1")?.disabled).toBe(false)

    click(postCard(el, extra))
    expect(el.textContent).toContain(`"count":${MAX_FILTER_POSTS}`)
    click(postCard(el, "Post 1"))

    expect(el.textContent).toContain(`"count":${MAX_FILTER_POSTS - 1}`)
    expect(postCard(el, extra)?.disabled).toBe(false)
  })
})

describe("the source popover's size", () => {
  test("never outgrows the room under the icon, so the apply buttons stay reachable", () => {
    renderSource({})
    const popup = document.querySelector<HTMLElement>(
      '[data-slot="popover-content"]',
    )
    expect(popup?.style.maxHeight).toContain("--available-height")
  })

  test("the apply buttons sit outside every scrolling region, so a short screen scrolls the tab's body instead", () => {
    const { el } = renderSource({})
    const filter = buttonByText(el, "actions.filter")
    expect(filter).not.toBeNull()
    expect(filter?.closest("[class*='overflow-y-auto']")).toBeNull()
    expect(
      el
        .querySelector("[role='tabpanel']")
        ?.querySelector("[class*='overflow-y-auto']"),
    ).not.toBeNull()
  })
})

const DIGIT = /\d/
const PAGE = "https://shop.example.com/pricing"
const PARAM = "utm_campaign=spring"

const buttonByText = (root: ParentNode, text: string) =>
  Array.from(root.querySelectorAll<HTMLButtonElement>("button")).find(
    (button) => button.textContent === text,
  ) ?? null

const tab = (root: ParentNode, id: "posts" | "ads" | "website") =>
  root.querySelector<HTMLButtonElement>(`[role="tab"][id$="-${id}"]`)

/** The checkbox of the row whose text is `text`. */
const rowBox = (root: ParentNode, text: string) =>
  Array.from(root.querySelectorAll("label"))
    .find((label) => label.textContent?.includes(text))
    ?.querySelector('[role="checkbox"]') ?? null

const apply = (root: ParentNode) => click(buttonByText(root, "actions.filter"))

const ADS = {
  data: {
    data: [
      { value: "100", label: "Spring sale (100)" },
      { value: "101", label: "101" },
    ],
  },
}

describe("the source popover's tabs", () => {
  test("Posts, Ads and Website are tabs, arrow keys move between them, and each shows how many values it carries", () => {
    const { el } = renderSource({ kind: "direct", adIds: ["100", "101"] })
    const tabs = Array.from(el.querySelectorAll('[role="tab"]'))

    expect(tabs).toHaveLength(3)
    // It opens on the tab that carries an applied filter, with its count.
    expect(tabs[1]?.getAttribute("aria-selected")).toBe("true")
    expect(tabs[1]?.textContent).toContain("2")
    expect(tabs[0]?.textContent).not.toMatch(DIGIT)

    act(() => (tabs[1] as HTMLElement).focus())
    act(() => {
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { bubbles: true, key: "ArrowRight" }),
      )
    })
    expect(tabs[2]?.getAttribute("aria-selected")).toBe("true")
    expect(document.activeElement).toBe(tabs[2])
    expect(el.querySelector('[role="tabpanel"]')).not.toBeNull()
  })
})

describe("the Posts tab's modes", () => {
  test("Messages from comments applies the chats of the posts, and cannot exclude them", () => {
    const { el, onChange } = renderSource({})
    click(buttonByText(el, "inboxFilters.source.postMode.privateReplyDm"))
    click(postCard(el, "Post one"))

    const exclude = buttonByText(el, "inboxFilters.source.applyExclude")
    expect(exclude?.disabled).toBe(true)
    expect(el.textContent).toContain("inboxFilters.source.noExclude")
    expect(onChange).not.toHaveBeenCalled()

    apply(el)
    expect(onChange).toHaveBeenLastCalledWith({
      kind: "direct",
      postSourceMode: "privateReplyDm",
      postIds: ["p1"],
    })
  })

  test("says what applying turns off: Messages filters in Comments mode, Comments filters in Messages mode", () => {
    const { el } = renderSource({ kind: "direct", adIds: ["100"] })
    click(tab(el, "posts"))
    expect(el.textContent).toContain("inboxFilters.source.replacesMessages")
    click(buttonByText(el, "inboxFilters.source.postMode.privateReplyDm"))
    expect(el.textContent).not.toContain("inboxFilters.source.replacesMessages")
    expect(el.textContent).not.toContain("inboxFilters.source.replacesComments")
    act(() => root?.unmount())
    container?.remove()

    const comments = renderSource({ kind: "comment", orderMarked: true })
    click(
      buttonByText(comments.el, "inboxFilters.source.postMode.privateReplyDm"),
    )
    expect(comments.el.textContent).toContain(
      "inboxFilters.source.replacesComments",
    )
  })
})

describe("the Reviews filter on the Source popover", () => {
  test("every tab says that applying turns the Reviews filter off, and only while it is on", () => {
    for (const name of ["posts", "ads", "website"] as const) {
      const on = renderSource({ kind: "review", recommendation: "positive" })
      click(tab(on.el, name))
      expect(on.el.textContent).toContain("inboxFilters.source.replacesReviews")
      act(() => root?.unmount())
      container?.remove()

      const off = renderSource({ kind: "direct" })
      click(tab(off.el, name))
      expect(off.el.textContent).not.toContain(
        "inboxFilters.source.replacesReviews",
      )
      act(() => root?.unmount())
      container?.remove()
    }
  })
})

describe("the Ads tab", () => {
  const renderAds = (filters: InboxUrlFilters = {}, ads: QueryState = ADS) => {
    const rendered = renderSource(filters, undefined, { ads })
    click(tab(rendered.el, "ads"))
    return rendered
  }

  test("keeps a draft until Filter, then shows messages with the ads picked", () => {
    const { el, onChange } = renderAds({ kind: "comment", orderMarked: true })
    expect(el.textContent).toContain("inboxFilters.source.replacesComments")

    click(rowBox(el, "Spring sale"))
    click(rowBox(el, "101"))
    expect(onChange).not.toHaveBeenCalled()

    click(buttonByText(el, "inboxFilters.source.match.all"))
    click(buttonByText(el, "inboxFilters.source.relation.origin"))
    apply(el)
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({
        kind: "direct",
        orderMarked: undefined,
        adIds: ["100", "101"],
        adProviders: undefined,
        adMatch: "all",
        adRelation: "origin",
      }),
    )
  })

  test("names an ad that is not on the loaded page by looking only that id up", () => {
    useFilterValueLabelsMock.mockReturnValue({
      ads: [{ id: "999", name: "Old ad (999)" }],
    })
    const { el } = renderAds({ kind: "direct", adIds: ["100", "999"] })
    // "100" is on the loaded page, so only "999" is looked up.
    expect(useFilterValueLabelsMock).toHaveBeenLastCalledWith([
      { field: "clickedAd", value: ["999"] },
    ])
    const chips = Array.from(el.querySelectorAll("ul li span[class*=truncate]"))
    expect(chips.map((chip) => chip.textContent)).toEqual([
      "Spring sale (100)",
      "Old ad (999)",
    ])
  })

  test("an ad and a platform are exclusive: only the chosen kind is applied", () => {
    const { el, onChange } = renderAds({ kind: "direct", adIds: ["100"] })
    click(buttonByText(el, "inboxFilters.source.ads.byPlatform"))
    expect(
      el.querySelector('input[aria-label="inboxFilters.source.ads.search"]'),
    ).toBeNull()
    click(rowBox(el, "condition.fields.adProviders.meta"))
    apply(el)
    expect(onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({
        adIds: undefined,
        adProviders: ["meta"],
      }),
    )
  })

  test("a selected ad stays removable when its row is not loaded, and Clear then Filter removes the filter", () => {
    const { el, onChange } = renderAds(
      { kind: "direct", adIds: ["999"] },
      { data: { data: [] } },
    )
    // The ad of a shared link is shown by its id; nothing on the loaded list.
    const chips = el.querySelector("ul")
    expect(chips?.textContent).toContain("999")

    click(el.querySelector('button[aria-label^="inboxFilters.source.remove"]'))
    expect(el.querySelector("ul")).toBeNull()
    // The applied filter is still there until Filter is pressed.
    expect(onChange).not.toHaveBeenCalled()
    apply(el)
    expect(onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ kind: "direct", adIds: undefined }),
    )
  })

  test("'A and B' is refused above ten values, and the full draft says so", () => {
    const ids = Array.from({ length: 11 }, (_, index) => String(index + 1))
    const { el } = renderAds({ kind: "direct", adIds: ids })
    expect(buttonByText(el, "inboxFilters.source.match.all")?.disabled).toBe(
      true,
    )
    expect(el.textContent).toContain("inboxFilters.source.match.allLimit")
  })

  test("going back to more ads than 'A and B' allows turns 'A and B' back to 'A or B'", () => {
    const ids = Array.from({ length: 11 }, (_, index) => String(index + 1))
    const { el, onChange } = renderAds({ kind: "direct", adIds: ids })
    click(buttonByText(el, "inboxFilters.source.ads.byPlatform"))
    click(rowBox(el, "condition.fields.adProviders.meta"))
    click(buttonByText(el, "inboxFilters.source.match.all"))
    click(buttonByText(el, "inboxFilters.source.ads.byAd"))
    apply(el)
    expect(onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ adIds: ids, adMatch: "any" }),
    )
  })

  test("with 'A and B' at its limit the other ads are disabled until one is removed", () => {
    const ids = Array.from({ length: MAX_ALL_MATCH_VALUES }, (_, index) =>
      String(index + 1),
    )
    const { el } = renderAds({ kind: "direct", adIds: ids, adMatch: "all" })
    expect(rowBox(el, "Spring sale")?.hasAttribute("data-disabled")).toBe(true)
    expect(el.textContent).toContain(`"max":${MAX_ALL_MATCH_VALUES}`)
    expect(el.textContent).toContain("inboxFilters.source.valueLimit")
  })

  test("shows a skeleton while loading, an error with a retry, and a short text when there is no ad", () => {
    const loading = renderAds({}, { isPending: true, data: undefined })
    expect(loading.el.querySelector('[role="status"]')).not.toBeNull()
    expect(loading.el.textContent).not.toContain(
      "inboxFilters.source.ads.empty",
    )
    act(() => root?.unmount())
    container?.remove()

    const failed = renderAds({}, { isError: true, data: undefined })
    expect(failed.el.querySelector('[role="alert"]')?.textContent).toContain(
      "inboxFilters.source.loadValuesError",
    )
    expect(buttonByText(failed.el, "actions.retry")).not.toBeNull()
    act(() => root?.unmount())
    container?.remove()

    const none = renderAds({}, { data: { data: [] } })
    expect(none.el.textContent).toContain("inboxFilters.source.ads.empty")
  })
})

describe("the Website tab", () => {
  const WEBSITE: SourceQueries["website"] = {
    webPage: {
      data: {
        pages: [{ data: [{ id: "1", referenceType: "webPage", value: PAGE }] }],
      },
    },
    webParam: {
      data: {
        pages: [
          { data: [{ id: "2", referenceType: "webParam", value: PARAM }] },
        ],
      },
    },
  }
  const renderWebsite = (
    filters: InboxUrlFilters = {},
    website: SourceQueries["website"] = WEBSITE,
  ) => {
    const rendered = renderSource(filters, undefined, { website })
    click(tab(rendered.el, "website"))
    return rendered
  }

  test("a page and a parameter are one set under one match and one relation", () => {
    const { el, onChange } = renderWebsite({})
    click(rowBox(el, PAGE))
    click(buttonByText(el, "inboxFilters.source.website.params"))
    click(rowBox(el, PARAM))
    expect(onChange).not.toHaveBeenCalled()

    click(buttonByText(el, "inboxFilters.source.match.all"))
    click(buttonByText(el, "inboxFilters.source.relation.origin"))
    apply(el)
    expect(onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({
        kind: "direct",
        websiteUrls: [PAGE],
        websiteParams: [PARAM],
        websiteMatch: "all",
        websiteRelation: "origin",
      }),
    )
  })

  test("pages and parameters count together against the limit of 'A and B'", () => {
    const urls = Array.from(
      { length: MAX_ALL_MATCH_VALUES },
      (_, index) => `https://a.example.com/${index}`,
    )
    const { el } = renderWebsite({
      kind: "direct",
      websiteUrls: urls,
      websiteParams: [PARAM],
    })
    expect(buttonByText(el, "inboxFilters.source.match.all")?.disabled).toBe(
      true,
    )
  })

  test("selected values show their full text, loaded or not, and clearing applies an empty filter", () => {
    const { el, onChange } = renderWebsite(
      { kind: "direct", websiteUrls: [PAGE], websiteParams: [PARAM] },
      { webPage: { data: { pages: [{ data: [] }] } } },
    )
    const chips = Array.from(el.querySelectorAll("ul li span[class*=truncate]"))
    expect(chips.map((chip) => chip.textContent)).toEqual([PAGE, PARAM])
    expect(el.querySelector(`ul li [title="${PAGE}"]`)).not.toBeNull()

    click(buttonByText(el, "actions.clear"))
    apply(el)
    expect(onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({
        websiteUrls: undefined,
        websiteParams: undefined,
      }),
    )
  })

  test("disables the pages that no longer fit in one link, and says why", () => {
    const longPage = (id: string) =>
      `https://a.example.com/${id}${"x".repeat(370)}`
    const selected = Array.from({ length: 14 }, (_, index) =>
      longPage(String(index)),
    )
    const SHORT = "https://a.example.com/s"
    const { el } = renderWebsite(
      { kind: "direct", websiteUrls: selected },
      {
        webPage: {
          data: {
            pages: [
              {
                data: [
                  { id: "1", referenceType: "webPage", value: longPage("n") },
                  { id: "2", referenceType: "webPage", value: SHORT },
                ],
              },
            ],
          },
        },
      },
    )
    expect(rowBox(el, longPage("n"))?.hasAttribute("data-disabled")).toBe(true)
    expect(rowBox(el, SHORT)?.hasAttribute("data-disabled")).toBe(false)
    expect(el.textContent).toContain("inboxFilters.source.website.linkLimit")
  })

  test("renders nothing but a skeleton while loading, and a retry when it fails", () => {
    const loading = renderWebsite({}, { webPage: { isPending: true } })
    expect(loading.el.querySelector('[role="status"]')).not.toBeNull()
    expect(loading.el.textContent).not.toContain(
      "inboxFilters.source.website.noPages",
    )
    act(() => root?.unmount())
    container?.remove()

    const failed = renderWebsite({}, { webPage: { isError: true } })
    expect(buttonByText(failed.el, "actions.retry")).not.toBeNull()
  })

  test("says that no page has been recorded yet, in the words of the kind being browsed", () => {
    const { el } = renderWebsite({}, {})
    expect(el.textContent).toContain("inboxFilters.source.website.noPages")
    click(buttonByText(el, "inboxFilters.source.website.params"))
    expect(el.textContent).toContain("inboxFilters.source.website.noParams")
  })
})

describe("the tabs share one draft", () => {
  const WEBSITE: SourceQueries["website"] = {
    webPage: {
      data: {
        pages: [{ data: [{ id: "1", referenceType: "webPage", value: PAGE }] }],
      },
    },
  }
  const renderTabs = (filters: InboxUrlFilters = {}) =>
    renderSource(filters, undefined, { ads: ADS, website: WEBSITE })

  test("the Website's Filter applies the Ads draft too, so no tab's edit is lost", () => {
    const { el, onChange } = renderTabs({})
    click(tab(el, "ads"))
    click(rowBox(el, "Spring sale"))
    click(tab(el, "website"))
    click(rowBox(el, PAGE))
    apply(el)

    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({
        kind: "direct",
        adIds: ["100"],
        websiteUrls: [PAGE],
      }),
    )
  })

  test("the Ads' Filter applies the Website draft too", () => {
    const { el, onChange } = renderTabs({})
    click(tab(el, "website"))
    click(rowBox(el, PAGE))
    click(tab(el, "ads"))
    apply(el)

    expect(onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ kind: "direct", websiteUrls: [PAGE] }),
    )
  })

  test("a tab whose draft is not applied shows a dot with a text for assistive technology, and loses it when the edit is undone", () => {
    const { el } = renderTabs({})
    const notApplied = "inboxFilters.source.notApplied"
    expect(tab(el, "ads")?.textContent).not.toContain(notApplied)

    click(tab(el, "ads"))
    click(rowBox(el, "Spring sale"))
    expect(tab(el, "ads")?.textContent).toContain(notApplied)
    expect(tab(el, "website")?.textContent).not.toContain(notApplied)
    expect(tab(el, "posts")?.textContent).not.toContain(notApplied)

    click(rowBox(el, "Spring sale"))
    expect(tab(el, "ads")?.textContent).not.toContain(notApplied)
  })

  test("the Posts' Filter leaves an unapplied Ads draft unapplied, and the tab still says so", () => {
    const { el, onChange } = renderTabs({})
    click(tab(el, "ads"))
    click(rowBox(el, "Spring sale"))
    click(tab(el, "posts"))
    click(postCard(el, "Post one"))
    apply(el)

    const [applied] = onChange.mock.lastCall as [InboxUrlFilters]
    expect(applied).toMatchObject({ kind: "comment", postIds: ["p1"] })
    expect(applied.adIds).toBeUndefined()
    expect(tab(el, "ads")?.textContent).toContain(
      "inboxFilters.source.notApplied",
    )
  })
})

const tagRows = () => ({
  data: { pages: [{ data: [{ id: "t1", name: "VIP", color: null }] }] },
  isPending: false,
  isError: false,
  isSuccess: true,
  hasNextPage: false,
})

describe("TagFilter", () => {
  const renderTags = (filters: InboxUrlFilters) => {
    useInfiniteQueryMock.mockReturnValue(tagRows())
    const onChange = vi.fn()
    const el = render(<TagFilter filters={filters} onChange={onChange} />)
    return { el: document.body, onChange, trigger: el.querySelector("button") }
  }
  const openTags = (filters: InboxUrlFilters) => {
    const rendered = renderTags(filters)
    openPopover(rendered.trigger)
    return rendered
  }

  test("the icon counts included tags, excluded tags and No tags, and the condition and the other filters add nothing", () => {
    const { trigger } = renderTags({
      tagIds: ["1", "2"],
      tagMatch: "any",
      excludeTagIds: ["3"],
      assignedIds: ["u_1"],
      hasOrder: true,
    })
    expect(trigger?.getAttribute("aria-label")).toBe(
      'inboxFilters.rail.tagsActive:{"count":3}',
    )
    expect(trigger?.textContent).toBe("3")
  })

  test("No tags counts as one condition", () => {
    const { trigger } = renderTags({ untagged: true })
    expect(trigger?.textContent).toBe("1")
  })

  test("offers only the tag sections: no Orders and no Assignee", () => {
    const { el } = openTags({})
    expect(
      Array.from(el.querySelectorAll('[role="tab"]')).map((tab) =>
        tab.id.split("-").at(-1),
      ),
    ).toEqual(["tagsInclude", "tagsExclude", "tagMatch"])
  })

  test("ticking an included tag that is excluded moves it across", () => {
    const { el, onChange } = openTags({ excludeTagIds: ["t1"] })
    // The first checkbox is "No tags"; the second is the VIP tag.
    click(el.querySelectorAll('[role="checkbox"]')[1])
    expect(onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ tagIds: ["t1"], excludeTagIds: undefined }),
    )
  })

  test("a full list of tags disables the unticked ones and says why", () => {
    const full = Array.from({ length: MAX_FILTER_VALUES }, (_, i) =>
      String(i + 100),
    )
    const { el } = openTags({ tagIds: full })
    // The first checkbox is "No tags"; the second is the unticked VIP tag.
    expect(
      el
        .querySelectorAll('[role="checkbox"]')[1]
        ?.hasAttribute("data-disabled"),
    ).toBe(true)
    expect(el.textContent).toContain("inboxFilters.filterBy.limit")
  })

  test("clicking an option row's text toggles it exactly once", () => {
    const { el, onChange } = openTags({})
    const tagText = Array.from(el.querySelectorAll("label span")).find(
      (span) => span.textContent === "VIP",
    )
    click(tagText ?? null)
    expect(onChange).toHaveBeenCalledTimes(1)
  })

  test("the section tabs follow ArrowDown and End, with focus on the selected tab", () => {
    const { el } = openTags({})
    const tabs = () =>
      Array.from(el.querySelectorAll<HTMLElement>('[role="tab"]'))
    const pressKey = (name: string) =>
      act(() => {
        document.activeElement?.dispatchEvent(
          new KeyboardEvent("keydown", { bubbles: true, key: name }),
        )
      })
    act(() => tabs()[0]?.focus())

    pressKey("ArrowDown")
    expect(tabs()[1]?.getAttribute("aria-selected")).toBe("true")
    expect(document.activeElement).toBe(tabs()[1])

    pressKey("End")
    expect(tabs().at(-1)?.getAttribute("aria-selected")).toBe("true")
    expect(document.activeElement).toBe(tabs().at(-1))
  })
})

describe("the funnel's Assignee and Orders fields", () => {
  const renderSections = (filters: InboxUrlFilters) => {
    useInfiniteQueryMock.mockReturnValue(tagRows())
    const onChange = vi.fn()
    render(
      <>
        <AssigneeSection filters={filters} onChange={onChange} />
        <OrdersSection filters={filters} onChange={onChange} />
      </>,
    )
    // The select-like trigger under the field's label.
    const field = (name: "assignee" | "orders") =>
      Array.from(
        document.querySelectorAll<HTMLButtonElement>(
          '[data-slot="popover-trigger"]',
        ),
      ).find(
        (trigger) =>
          document.getElementById(
            trigger.getAttribute("aria-labelledby")?.split(" ")[0] ?? "",
          )?.textContent === `inboxFilters.filterBy.${name}`,
      ) ?? null
    return { el: document.body, field, onChange }
  }

  test("with nothing chosen each field shows its no-filter value and mounts its list only when opened", () => {
    const { el, field } = renderSections({})
    expect(field("assignee")?.textContent).toContain(
      "inboxFilters.rail.optionAll",
    )
    expect(field("orders")?.textContent).toContain(
      "inboxFilters.filterBy.orderAny",
    )
    expect(el.querySelector("input")).toBeNull()
    expect(el.querySelector('[role="radiogroup"]')).toBeNull()

    click(field("assignee"))
    expect(field("assignee")?.getAttribute("aria-expanded")).toBe("true")
    expect(el.querySelector("input")).not.toBeNull()
  })

  test("a field's accessible name is its label; the whole choice is its description only when the +N cuts the list", () => {
    const { field } = renderSections({
      assignedIds: ["unassigned", "u_1", "u_2"],
    })
    const description = (trigger: HTMLElement | null) =>
      document.getElementById(trigger?.getAttribute("aria-describedby") ?? "")
        ?.textContent
    expect(description(field("assignee"))).toBe(
      "inboxFilters.filterBy.unassigned, Ann, Bob",
    )
    // A short choice is read in full by the name, so it has no description to read twice.
    expect(field("orders")?.hasAttribute("aria-describedby")).toBe(false)
    // The name is the label followed by the visible text, "+N" included (WCAG 2.5.3).
    const name = (trigger: HTMLElement | null) =>
      (trigger?.getAttribute("aria-labelledby") ?? "")
        .split(" ")
        .map((id) => document.getElementById(id)?.textContent)
        .join(" ")
    expect(name(field("assignee"))).toBe(
      "inboxFilters.filterBy.assignee inboxFilters.filterBy.unassigned, Ann +1",
    )
    expect(name(field("orders"))).toBe(
      "inboxFilters.filterBy.orders inboxFilters.filterBy.orderAny",
    )
    // The label points at the trigger, so clicking it activates the trigger.
    const label = document.getElementById(
      field("assignee")?.getAttribute("aria-labelledby")?.split(" ")[0] ?? "",
    )
    expect(label?.getAttribute("for")).toBe(field("assignee")?.id)
  })

  test("an excluded order status reads as ≠ <status>, and an id not loaded as …", () => {
    const { field } = renderSections({
      assignedIds: ["u_999"],
      excludeOrderStatuses: ["cancelled"],
    })
    expect(field("assignee")?.textContent?.startsWith("…")).toBe(true)
    expect(
      field("orders")?.textContent?.startsWith("≠ orders.statuses.cancelled"),
    ).toBe(true)
  })

  test("a field names what is chosen: two names, then +N", () => {
    const { field } = renderSections({
      assignedIds: ["unassigned", "u_1", "u_2"],
      hasOrder: true,
      orderStatuses: ["pending"],
      excludeOrderStatuses: ["cancelled"],
    })
    const visible = (trigger: HTMLElement | null) =>
      trigger?.querySelector(".truncate")?.textContent
    expect(visible(field("assignee"))).toBe(
      "inboxFilters.filterBy.unassigned, Ann",
    )
    expect(field("assignee")?.textContent).toContain("+1")
    expect(visible(field("orders"))).toBe(
      "inboxFilters.filterBy.orderHas, orders.statuses.pending",
    )
  })

  test("Assignee offers Unassigned first, then agents and teams, and filters them by search", () => {
    const { el, field, onChange } = renderSections({})
    click(field("assignee"))
    const labels = () =>
      Array.from(el.querySelectorAll('[role="checkbox"]')).map(
        (box) => box.closest("label")?.textContent,
      )
    expect(labels()).toEqual([
      "inboxFilters.filterBy.unassigned",
      "Ann",
      "Bob",
      "Support",
    ])

    click(el.querySelectorAll('[role="checkbox"]')[0])
    expect(onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ assignedIds: ["unassigned"] }),
    )

    const search = el.querySelector<HTMLInputElement>("input")
    act(() => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )?.set?.call(search, "supp")
      search?.dispatchEvent(new Event("input", { bubbles: true }))
    })
    expect(labels()).toEqual(["Support"])
  })

  test("a full list of assignees disables the unticked ones and says why", () => {
    const full = Array.from(
      { length: MAX_FILTER_VALUES },
      (_, i) => `u_${i + 10}`,
    )
    const { el, field } = renderSections({ assignedIds: full })
    click(field("assignee"))
    expect(
      el.querySelectorAll('[role="checkbox"][data-disabled]').length,
    ).toBeGreaterThan(0)
    expect(el.textContent).toContain("inboxFilters.filterBy.limit")
  })

  test("No order disables the statuses an order must have", () => {
    const { el, field } = renderSections({ hasOrder: false })
    click(field("orders"))
    const disabled = el.querySelectorAll(
      'fieldset:first-of-type [role="checkbox"][data-disabled]',
    )
    expect(disabled.length).toBe(5)
  })

  test("an order condition is written to the URL filters at once", () => {
    const { el, field, onChange } = renderSections({})
    click(field("orders"))
    // Any, Has an order, No order: the second is "Has an order".
    click(el.querySelectorAll('[role="radio"]')[1] ?? null)
    expect(onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ hasOrder: true }),
    )
  })
})
