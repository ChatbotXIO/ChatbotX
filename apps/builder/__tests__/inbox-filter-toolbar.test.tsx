import type { ChannelType } from "@chatbotx.io/database/partials"
import { DirectionProvider } from "@chatbotx.io/ui/components/ui/direction"
import { TooltipProvider } from "@chatbotx.io/ui/components/ui/tooltip"
import { NextIntlClientProvider } from "next-intl"
import { act, type ReactElement } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, describe, expect, test, vi } from "vitest"
import messages from "../messages/en.json"
import {
  buildConversationFilters,
  type InboxUrlFilters,
} from "../src/features/conversations/lib/conversation-filter-url"

// Only the data sources of the source popover are replaced: the toolbar, its
// tooltips and its menus are the real components on the real primitives, so a
// misuse of them (a menu label outside its group, a submenu that never closes)
// fails here instead of in the browser.
vi.mock("@tanstack/react-query", () => ({
  useInfiniteQuery: () => ({ data: undefined, isPending: true }),
  // Conversation Intelligence is on, so the Needs Attention item is shown.
  useQuery: (options: { settings?: boolean }) =>
    options?.settings ? { data: { enabled: true } } : { data: undefined },
}))
const queryOptions = { infiniteOptions: () => ({}), queryOptions: () => ({}) }
vi.mock("@/lib/orpc/query", () => ({
  orpc: {
    channelPostManagementAPIs: {
      privateListPostTopicsAPI: queryOptions,
      privateListManagedChannelPostsAPI: queryOptions,
    },
    tagsAPI: { privateListWorkspaceTagOptionsAPI: queryOptions },
    conversationIntelligenceAPI: {
      getSettings: { queryOptions: () => ({ settings: true }) },
    },
  },
}))
vi.mock("@/hooks/routing", () => ({ useWorkspaceId: () => "ws-1" }))

// jsdom has no ResizeObserver: a stub that lets a test fire the observer by hand.
const resizeCallbacks: (() => void)[] = []
vi.stubGlobal(
  "ResizeObserver",
  class {
    constructor(callback: () => void) {
      resizeCallbacks.push(callback)
    }
    observe() {
      // Layout is not computed in jsdom: the tests fire the callback themselves.
    }
    disconnect() {
      // Nothing was observed.
    }
    unobserve() {
      // Nothing was observed.
    }
  },
)

const { ConversationFilterToolbar } = await import(
  "../src/features/conversations/components/filters/conversation-filter-toolbar"
)

let container: HTMLDivElement | null = null
let root: Root | null = null

afterEach(() => {
  act(() => root?.unmount())
  container?.remove()
  container = null
  root = null
})

const renderToolbar = (
  filters: InboxUrlFilters = {},
  {
    canFilterByContactInfo = true,
    hasAdvancedFilters = false,
    channel,
  }: {
    canFilterByContactInfo?: boolean
    hasAdvancedFilters?: boolean
    channel?: ChannelType
  } = {},
) => {
  const onChange = vi.fn()
  const onClearAll = vi.fn()
  const build = (
    canFilter: boolean,
    direction: "ltr" | "rtl" = "ltr",
  ): ReactElement => (
    <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
      {/* The app's provider: tooltips have no delay, so a pointer would show one at once. */}
      <DirectionProvider direction={direction}>
        <TooltipProvider>
          <ConversationFilterToolbar
            canFilterByContactInfo={canFilter}
            channel={channel}
            filters={filters}
            hasAdvancedFilters={hasAdvancedFilters}
            loadedCount={7}
            onChange={onChange}
            onClearAll={onClearAll}
          />
        </TooltipProvider>
      </DirectionProvider>
    </NextIntlClientProvider>
  )
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
  act(() => root?.render(build(canFilterByContactInfo)))
  return {
    onChange,
    onClearAll,
    /** Renders the same toolbar again with another permission: Phone and Email appear or go. */
    rerender: (canFilter: boolean, direction: "ltr" | "rtl" = "ltr") =>
      act(() => root?.render(build(canFilter, direction))),
  }
}

const item = (label: string): HTMLButtonElement => {
  const found = document.querySelector<HTMLButtonElement>(
    `[aria-label="Quick filters"] [aria-label^="${label}"]`,
  )
  if (!found) {
    throw new Error(`no toolbar item "${label}"`)
  }
  return found
}

const menuOptions = () =>
  Array.from(document.querySelectorAll<HTMLElement>('[role="menuitemradio"]'))

const press = (element: Element, pointerType: "mouse" | "touch" | "") => {
  act(() => {
    element.dispatchEvent(
      Object.assign(new Event("pointerdown", { bubbles: true }), {
        pointerType,
      }),
    )
    element.dispatchEvent(new MouseEvent("click", { bubbles: true }))
  })
}

const key = (element: Element, name: string) =>
  act(() => {
    element.dispatchEvent(
      new KeyboardEvent("keydown", { bubbles: true, key: name }),
    )
  })

describe("filter toolbar on the real primitives", () => {
  test("the toolbar lists its items in order, Tags last and inside the scrolling group", () => {
    renderToolbar()
    const toolbar = document.querySelector('[aria-label="Quick filters"]')
    // No roving focus or arrow keys: it is a labelled group of ordinary buttons.
    expect(toolbar?.getAttribute("role")).toBe("group")
    expect(toolbar?.classList.contains("scrollbar-hide")).toBe(true)
    const buttons = Array.from(toolbar?.querySelectorAll("button") ?? [])
    expect(buttons.map((button) => button.getAttribute("aria-label"))).toEqual([
      "All conversations (showing 7)",
      "Unread",
      "Comments",
      "Messages",
      "Reviews",
      "Phone",
      "Email",
      "Unreplied",
      "Date",
      "Source",
      "Tasks: All",
      "Filter by tags",
      "Needs Attention",
    ])
    for (const button of buttons) {
      expect(button.getAttribute("tabindex")).not.toBe("-1")
    }
    // The old labelled "Filter by" button is gone.
    expect(document.body.textContent).not.toContain("Filter by ")
  })

  test("the row spreads its icons evenly, keeps a minimum gap, shrinks them to 24 px and only then scrolls", () => {
    renderToolbar()
    const group = document.querySelector('[aria-label="Quick filters"]')
    const classes = group?.classList
    expect(classes?.contains("flex")).toBe(true)
    expect(classes?.contains("justify-between")).toBe(true)
    expect(classes?.contains("min-w-full")).toBe(true)
    // No gap of its own: `justify-between` spreads the icons when there is room, and 11 icons at 24 px must fit a 1366 px laptop.
    expect(classes?.contains("gap-0.5")).toBe(false)
    expect(classes?.contains("px-0.5")).toBe(true)
    expect(classes?.contains("overflow-x-auto")).toBe(true)
    expect(classes?.contains("flex-wrap")).toBe(false)
    // 32 x 28 px icons that may shrink, but never below 24 px.
    for (const button of Array.from(group?.children ?? [])) {
      expect(button.classList.contains("w-8")).toBe(true)
      expect(button.classList.contains("h-7")).toBe(true)
      expect(button.classList.contains("min-w-6")).toBe(true)
      expect(button.classList.contains("shrink")).toBe(true)
      expect(button.classList.contains("shrink-0")).toBe(false)
      // Tint and hover stop 1 px inside each edge, so touching neighbours keep a seam; the focus ring is inset so the scroller does not clip it.
      expect(button.classList.contains("border-transparent")).toBe(true)
      expect(button.classList.contains("bg-clip-padding")).toBe(true)
      expect(button.classList.contains("focus-visible:ring-inset")).toBe(true)
    }
  })

  describe("the edge fade", () => {
    const group = () =>
      document.querySelector<HTMLElement>(
        '[aria-label="Quick filters"]',
      ) as HTMLElement
    const measure = (metrics: {
      clientWidth: number
      scrollLeft: number
      scrollWidth: number
    }) => {
      for (const [name, value] of Object.entries(metrics)) {
        Object.defineProperty(group(), name, {
          configurable: true,
          value,
        })
      }
      act(() => {
        for (const callback of resizeCallbacks) {
          callback()
        }
      })
    }

    test("scroll padding as wide as the fade keeps a focused icon clear of it", () => {
      renderToolbar()
      expect(group().style.scrollPaddingInline).toBe("1.25rem")
    })

    test("Phone and Email appearing in a row already at its minimum width bring the fade without any resize", async () => {
      const { rerender } = renderToolbar({}, { canFilterByContactInfo: false })
      measure({ clientWidth: 300, scrollWidth: 300, scrollLeft: 0 })
      expect(group().hasAttribute("data-fade-end")).toBe(false)

      // The two icons add to the scrollable width; nothing is resized.
      Object.defineProperty(group(), "scrollWidth", {
        configurable: true,
        value: 348,
      })
      rerender(true)
      await vi.waitFor(() =>
        expect(group().hasAttribute("data-fade-end")).toBe(true),
      )
    })

    test("a language switch flips the fade to the other physical side with no scroll or resize", () => {
      const { rerender } = renderToolbar()
      measure({ clientWidth: 300, scrollLeft: 0, scrollWidth: 390 })
      // Left to right, scrolled to the start: icons are hidden at the right.
      expect(group().style.maskImage.endsWith(", transparent)")).toBe(true)
      expect(
        group().style.maskImage.startsWith("linear-gradient(to right, black"),
      ).toBe(true)

      rerender(true, "rtl")

      // Right to left: the end is the left side.
      expect(
        group().style.maskImage.startsWith(
          "linear-gradient(to right, transparent",
        ),
      ).toBe(true)
      expect(group().style.maskImage.endsWith(", black)")).toBe(true)
    })

    test("a row that fits has no fade", () => {
      renderToolbar()
      measure({ clientWidth: 400, scrollLeft: 0, scrollWidth: 400 })
      expect(group().hasAttribute("data-fade-start")).toBe(false)
      expect(group().hasAttribute("data-fade-end")).toBe(false)
      expect(group().style.maskImage).toBe("")
    })

    test("a row that overflows fades only the side that hides icons, and follows the scroll", () => {
      renderToolbar()
      measure({ clientWidth: 300, scrollLeft: 0, scrollWidth: 390 })
      expect(group().hasAttribute("data-fade-end")).toBe(true)
      expect(group().hasAttribute("data-fade-start")).toBe(false)
      expect(group().style.maskImage).toContain("transparent")

      Object.defineProperty(group(), "scrollLeft", {
        configurable: true,
        value: 90,
      })
      act(() => {
        group().dispatchEvent(new Event("scroll"))
      })
      expect(group().hasAttribute("data-fade-end")).toBe(false)
      expect(group().hasAttribute("data-fade-start")).toBe(true)
    })
  })

  test("a toggle icon shows its tooltip when it takes focus", async () => {
    renderToolbar()
    act(() => item("Unread").focus())
    await vi.waitFor(() =>
      expect(
        document.querySelector('[data-slot="tooltip-content"]')?.textContent,
      ).toBe("Unread"),
    )
  })

  const tooltip = () => document.querySelector('[data-slot="tooltip-content"]')
  const menu = () => document.querySelector('[role="menu"]')

  // jsdom has no PointerEvent: a MouseEvent carrying the mouse's pointerType is what Base UI reads.
  const hover = (target: HTMLElement) => {
    act(() => {
      for (const type of [
        "pointerover",
        "pointerenter",
        "mouseover",
        "mouseenter",
        "pointermove",
        "mousemove",
      ]) {
        const event = new MouseEvent(type, { bubbles: true })
        Object.defineProperty(event, "pointerType", { value: "mouse" })
        target.dispatchEvent(event)
      }
    })
  }

  test("a pointer over an icon with a submenu opens the menu and never the name tooltip", async () => {
    renderToolbar()
    const seenTooltip: boolean[] = []
    const observer = new MutationObserver(() =>
      seenTooltip.push(tooltip() !== null),
    )
    observer.observe(document.body, { childList: true, subtree: true })
    hover(item("Comments"))
    await vi.waitFor(() => expect(menu()).not.toBeNull())
    observer.disconnect()
    expect(seenTooltip).not.toContain(true)
    expect(tooltip()).toBeNull()
  })

  test("keyboard focus on an icon with a submenu shows its name, and a menu opened meanwhile hides it", async () => {
    renderToolbar()
    act(() => item("Comments").focus())
    await vi.waitFor(() => expect(tooltip()?.textContent).toBe("Comments"))
    // The pointer opens the menu while focus stays on the icon.
    hover(item("Comments"))
    await vi.waitFor(() => expect(menu()).not.toBeNull())
    await vi.waitFor(() => expect(tooltip()).toBeNull())
  })

  test("the items that are on say so: toggles by aria-pressed, All while nothing is filtered", () => {
    renderToolbar({
      unread: true,
      kind: "direct",
      replyState: "unreplied",
      postIds: ["1"],
    })
    expect(item("All conversations").getAttribute("aria-pressed")).toBe("false")
    expect(item("Unreplied").getAttribute("aria-pressed")).toBe("true")
    expect(item("Unreplied").getAttribute("aria-current")).toBeNull()
    expect(item("Source").getAttribute("aria-pressed")).toBe("true")
    expect(item("Unread").getAttribute("aria-pressed")).toBe("true")
    expect(item("Messages").getAttribute("aria-pressed")).toBe("true")
    expect(item("Comments").getAttribute("aria-pressed")).toBe("false")
    act(() => root?.unmount())
    container?.remove()
    renderToolbar({})
    expect(item("All conversations").getAttribute("aria-pressed")).toBe("true")
    expect(item("Unreplied").getAttribute("aria-pressed")).toBe("false")
    expect(item("Source").getAttribute("aria-pressed")).toBe("false")
  })

  test("All is not lit while an Advanced filter narrows the list", () => {
    renderToolbar({}, { hasAdvancedFilters: true })
    expect(item("All conversations").getAttribute("aria-pressed")).toBe("false")
  })

  test("Unread and All are plain toggles", () => {
    const { onChange, onClearAll } = renderToolbar({ kind: "comment" })
    press(item("Unread"), "mouse")
    expect(onChange).toHaveBeenLastCalledWith({ kind: "comment", unread: true })
    press(item("All conversations"), "mouse")
    expect(onClearAll).toHaveBeenCalledTimes(1)
  })

  test("a member who may not see phone numbers gets no Phone and Email items", () => {
    renderToolbar({}, { canFilterByContactInfo: false })
    const labels = Array.from(
      document.querySelectorAll('[aria-label="Quick filters"] button'),
    ).map((button) => button.getAttribute("aria-label"))
    expect(labels).toEqual([
      "All conversations (showing 7)",
      "Unread",
      "Comments",
      "Messages",
      "Reviews",
      "Unreplied",
      "Date",
      "Source",
      "Tasks: All",
      "Filter by tags",
      "Needs Attention",
    ])
    // No empty slot is left where Phone and Email would be.
    const group = document.querySelector('[aria-label="Quick filters"]')
    expect(group?.children).toHaveLength(labels.length)
  })

  const openMenu = (label: string) => {
    const trigger = item(label)
    act(() => trigger.focus())
    key(trigger, "ArrowDown")
    return trigger
  }

  test.each([
    [
      "Comments",
      [
        "All",
        "Not yet privately messaged",
        "Marked order created",
        "From livestream",
        "Not from livestream",
      ],
    ],
    ["Reviews", ["All", "Recommends", "Doesn't recommend"]],
    ["Messages", ["All", "AI handling", "AI turned off", "AI handed over"]],
  ])("%s opens a submenu of options", (label, options) => {
    renderToolbar()
    openMenu(label)
    expect(menuOptions().map((option) => option.textContent)).toEqual(options)
  })

  test.each<[number, InboxUrlFilters, InboxUrlFilters]>([
    [1, { privateReplyStatus: "notSent" }, { postLiveState: "live" }],
    [2, { orderMarked: true }, { privateReplyStatus: "notSent" }],
    [3, { postLiveState: "live" }, { orderMarked: true }],
    [4, { postLiveState: "notLive" }, { postLiveState: "live" }],
  ])("the Comments option %i sets only its marker, on the comment kind, replacing the one that was on", (index, expected, wasOn) => {
    const { onChange } = renderToolbar({
      kind: "comment",
      hasPhone: true,
      ...wasOn,
    })
    openMenu("Comments")

    act(() => menuOptions()[index]?.click())

    expect(onChange).toHaveBeenLastCalledWith({
      kind: "comment",
      hasPhone: true,
      privateReplyStatus: undefined,
      orderMarked: undefined,
      postLiveState: undefined,
      aiState: undefined,
      ...expected,
    })
  })

  test("a Comments option from the Messages kind leaves the AI state behind", () => {
    const { onChange } = renderToolbar({ kind: "direct", aiState: "handling" })
    openMenu("Comments")

    act(() => menuOptions()[2]?.click())

    expect(onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({
        kind: "comment",
        orderMarked: true,
        aiState: undefined,
      }),
    )
  })

  test.each([
    [1, "handling"],
    [2, "turnedOff"],
    [3, "handedOver"],
  ])("the Messages option %i sets the provider AI state on the Messages kind, drops the Comments filters and keeps Handled by", (index, providerAiState) => {
    const { onChange } = renderToolbar({
      kind: "comment",
      postLiveState: "live",
      postIds: ["1"],
      botCategory: "human",
    })
    openMenu("Messages")

    act(() => menuOptions()[index]?.click())

    expect(onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({
        kind: "direct",
        providerAiState,
        botCategory: "human",
        postLiveState: undefined,
        postIds: undefined,
      }),
    )
  })

  test("an AI option picked while another is on keeps the Messages kind (the state is assigned after the kind clears it)", () => {
    const { onChange } = renderToolbar({
      kind: "direct",
      providerAiState: "handling",
    })
    openMenu("Messages")

    act(() => menuOptions()[2]?.click())

    expect(onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ kind: "direct", providerAiState: "turnedOff" }),
    )
  })

  test("a Messages option drops the aiState an old link carried, which has no control", () => {
    const { onChange } = renderToolbar({ kind: "direct", aiState: "paused" })
    openMenu("Messages")

    act(() => menuOptions()[1]?.click())

    expect(onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({
        kind: "direct",
        providerAiState: "handling",
        aiState: undefined,
      }),
    )
  })

  test("All keeps the kind and clears its option", () => {
    const { onChange } = renderToolbar({ kind: "comment", orderMarked: true })
    openMenu("Comments")
    expect(
      menuOptions().map((option) => option.getAttribute("aria-checked")),
    ).toEqual(["false", "false", "true", "false", "false"])

    act(() => menuOptions()[0]?.click())

    expect(onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ kind: "comment", orderMarked: undefined }),
    )
  })

  test("picking the AI option that is on turns Messages off, like Comments", () => {
    const { onChange } = renderToolbar({
      kind: "direct",
      providerAiState: "turnedOff",
    })
    openMenu("Messages")

    act(() => menuOptions()[2]?.click())

    expect(onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ kind: undefined, providerAiState: undefined }),
    )
  })

  test("a Comments kind without an option has All selected", () => {
    renderToolbar({ kind: "comment" })
    openMenu("Comments")
    expect(
      menuOptions().map((option) => option.getAttribute("aria-checked")),
    ).toEqual(["true", "false", "false", "false", "false"])
  })

  describe("Messages", () => {
    test("a mouse click on the icon toggles the Messages kind, with no AI state", () => {
      const { onChange } = renderToolbar({ postIds: ["1"], kind: "comment" })
      press(item("Messages"), "mouse")
      expect(onChange).toHaveBeenLastCalledWith(
        expect.objectContaining({
          kind: "direct",
          aiState: undefined,
          postIds: undefined,
        }),
      )
      act(() => root?.unmount())
      container?.remove()

      const second = renderToolbar({
        kind: "direct",
        providerAiState: "handedOver",
      })
      press(item("Messages"), "mouse")
      expect(second.onChange).toHaveBeenLastCalledWith(
        expect.objectContaining({
          kind: undefined,
          providerAiState: undefined,
        }),
      )
    })

    test("a Messages kind without an option has All selected, and the AI state is the one selected", () => {
      renderToolbar({ kind: "direct" })
      openMenu("Messages")
      expect(
        menuOptions().map((option) => option.getAttribute("aria-checked")),
      ).toEqual(["true", "false", "false", "false"])
      act(() => root?.unmount())
      container?.remove()

      renderToolbar({ kind: "direct", providerAiState: "turnedOff" })
      openMenu("Messages")
      expect(
        menuOptions().map((option) => option.getAttribute("aria-checked")),
      ).toEqual(["false", "false", "true", "false"])
    })

    test("a link with only the old aiState lights Messages with All selected, as aiState has no control", () => {
      renderToolbar({ kind: "direct", aiState: "paused" })
      expect(item("Messages").getAttribute("aria-pressed")).toBe("true")
      expect(item("Messages").getAttribute("aria-label")).toBe("Messages: All")
      openMenu("Messages")
      expect(
        menuOptions().map((option) => option.getAttribute("aria-checked")),
      ).toEqual(["true", "false", "false", "false"])
    })

    test("All keeps the Messages kind and clears the AI state, and Comments clears it", () => {
      const { onChange } = renderToolbar({
        kind: "direct",
        aiState: "handling",
        providerAiState: "handling",
      })
      openMenu("Messages")
      act(() => menuOptions()[0]?.click())
      expect(onChange).toHaveBeenLastCalledWith(
        expect.objectContaining({
          kind: "direct",
          aiState: undefined,
          providerAiState: undefined,
        }),
      )
      press(item("Comments"), "mouse")
      expect(onChange).toHaveBeenLastCalledWith(
        expect.objectContaining({
          kind: "comment",
          aiState: undefined,
          providerAiState: undefined,
        }),
      )
    })

    describe("with a funnel channel the provider AI cannot answer", () => {
      const sentTo = (channel: ChannelType, filters: InboxUrlFilters) =>
        buildConversationFilters({ channel }, filters)

      test("an option in the URL is shown as All, like the request that leaves it out (channel chosen after the option)", () => {
        const filters: InboxUrlFilters = {
          kind: "direct",
          providerAiState: "handling",
        }
        renderToolbar(filters, { channel: "instagram" })

        expect(item("Messages").getAttribute("aria-label")).toBe(
          "Messages: All",
        )
        openMenu("Messages")
        expect(
          menuOptions().map((option) => option.getAttribute("aria-checked")),
        ).toEqual(["true", "false", "false", "false"])
        expect(sentTo("instagram", filters).providerAiState).toBeUndefined()
      })

      test("AI turned off is shown as All where the reason is not recorded, and the other options stay", () => {
        const filters: InboxUrlFilters = {
          kind: "direct",
          providerAiState: "turnedOff",
        }
        renderToolbar(filters, { channel: "messenger" })

        expect(item("Messages").getAttribute("aria-label")).toBe(
          "Messages: All",
        )
        expect(sentTo("messenger", filters).providerAiState).toBeUndefined()
        const handedOver: InboxUrlFilters = {
          kind: "direct",
          providerAiState: "handedOver",
        }
        act(() => root?.unmount())
        container?.remove()
        renderToolbar(handedOver, { channel: "messenger" })
        expect(item("Messages").getAttribute("aria-label")).toBe(
          "Messages: AI handed over",
        )
        expect(sentTo("messenger", handedOver).providerAiState).toBe(
          "handedOver",
        )
      })

      test("the options the channel cannot answer are disabled, so the option cannot be picked after the channel", () => {
        const { onChange } = renderToolbar(
          { kind: "direct" },
          {
            channel: "instagram",
          },
        )
        openMenu("Messages")

        const options = menuOptions()
        expect(
          options.map((option) => option.getAttribute("aria-disabled")),
        ).toEqual([null, "true", "true", "true"])
        act(() => options[1]?.click())
        expect(onChange).not.toHaveBeenCalled()
      })

      test("only AI turned off is disabled on a channel that records no agent-off reason", () => {
        renderToolbar({ kind: "direct" }, { channel: "messenger" })
        openMenu("Messages")

        expect(
          menuOptions().map((option) => option.getAttribute("aria-disabled")),
        ).toEqual([null, null, "true", null])
      })

      test("every option is offered with no channel, omnichannel or a channel that records the reason", () => {
        for (const channel of [undefined, "omnichannel", "whatsapp"] as const) {
          renderToolbar({ kind: "direct" }, { channel })
          openMenu("Messages")
          expect(
            menuOptions().map((option) => option.getAttribute("aria-disabled")),
          ).toEqual([null, null, null, null])
          act(() => root?.unmount())
          container?.remove()
        }
      })
    })

    test("the selected option names the item and drives its icon", () => {
      renderToolbar({ kind: "direct", providerAiState: "handedOver" })
      expect(item("Messages").getAttribute("aria-label")).toBe(
        "Messages: AI handed over",
      )
    })
  })

  describe("Tasks", () => {
    test("opens a submenu of All, Open and Closed with All on while the filter is at its default", () => {
      const { onChange } = renderToolbar()
      expect(item("Tasks").getAttribute("aria-pressed")).toBe("false")
      openMenu("Tasks")
      expect(menuOptions().map((option) => option.textContent)).toEqual([
        "All",
        "Open",
        "Closed",
      ])
      expect(
        menuOptions().map((option) => option.getAttribute("aria-checked")),
      ).toEqual(["true", "false", "false"])

      // All is already on: picking it changes nothing instead of toggling to Closed.
      act(() => menuOptions()[0]?.click())
      expect(onChange).toHaveBeenLastCalledWith({ resolution: undefined })
    })

    test.each([
      [1, "open"],
      [2, "closed"],
    ])("option %i sets the resolution to %s and keeps the other filters", (index, resolution) => {
      const { onChange } = renderToolbar({ unread: true })
      openMenu("Tasks")

      act(() => menuOptions()[index]?.click())

      expect(onChange).toHaveBeenLastCalledWith({ unread: true, resolution })
    })

    test("Closed and Open light the item; picking the one that is on goes back to All", () => {
      const { onChange } = renderToolbar({ resolution: "closed" })
      expect(item("Tasks").getAttribute("aria-pressed")).toBe("true")
      openMenu("Tasks")
      expect(
        menuOptions().map((option) => option.getAttribute("aria-checked")),
      ).toEqual(["false", "false", "true"])

      act(() => menuOptions()[2]?.click())

      expect(onChange).toHaveBeenLastCalledWith({ resolution: undefined })
    })

    test("a mouse click on the unlit icon only opens the menu; on the lit icon it goes back to All", () => {
      const { onChange } = renderToolbar()
      press(item("Tasks"), "mouse")
      expect(onChange).not.toHaveBeenCalled()
      act(() => root?.unmount())
      container?.remove()

      for (const resolution of ["open", "closed"] as const) {
        const lit = renderToolbar({ resolution })
        press(item("Tasks"), "mouse")
        expect(lit.onChange).toHaveBeenLastCalledWith({ resolution: undefined })
        act(() => root?.unmount())
        container?.remove()
      }
    })
  })

  describe.each<[string, "hasPhone" | "hasEmail", string, string]>([
    ["Phone", "hasPhone", "Has phone number", "No phone number"],
    ["Email", "hasEmail", "Has email address", "No email address"],
  ])("%s", (label, field, hasLabel, noLabel) => {
    const checked = () =>
      menuOptions().map((option) => option.getAttribute("aria-checked"))

    test("opens a menu of Has and No with Has shown selected while the filter is off", () => {
      renderToolbar()
      const trigger = openMenu(label)
      expect(trigger.getAttribute("aria-pressed")).toBe("false")
      expect(menuOptions().map((option) => option.textContent)).toEqual([
        hasLabel,
        noLabel,
      ])
      expect(checked()).toEqual(["true", "false"])
      expect(
        menuOptions().every((option) =>
          option.querySelector('[aria-hidden="true"]'),
        ),
      ).toBe(true)
    })

    test("picking the default option while off turns the filter on", () => {
      const { onChange } = renderToolbar({ unread: true })
      openMenu(label)
      act(() => menuOptions()[0]?.click())
      expect(onChange).toHaveBeenCalledTimes(1)
      expect(onChange).toHaveBeenLastCalledWith({ unread: true, [field]: true })
    })

    test("picking the other option sets false", () => {
      const { onChange } = renderToolbar()
      openMenu(label)
      act(() => menuOptions()[1]?.click())
      expect(onChange).toHaveBeenLastCalledWith({ [field]: false })
    })

    test.each([
      [true, ["true", "false"], 0],
      [false, ["false", "true"], 1],
    ])("with %s on, the matching option is selected and picking it turns the filter off", (value, marks, index) => {
      const { onChange } = renderToolbar({ [field]: value })
      expect(item(label).getAttribute("aria-pressed")).toBe("true")
      openMenu(label)
      expect(checked()).toEqual(marks)
      act(() => menuOptions()[index]?.click())
      expect(onChange).toHaveBeenLastCalledWith({ [field]: undefined })
    })

    test("with Has on, picking No switches to false without turning off", () => {
      const { onChange } = renderToolbar({ [field]: true })
      openMenu(label)
      act(() => menuOptions()[1]?.click())
      expect(onChange).toHaveBeenLastCalledWith({ [field]: false })
    })

    test("a mouse click on the icon applies the default, and clicks it off again", () => {
      const { onChange } = renderToolbar()
      press(item(label), "mouse")
      expect(onChange).toHaveBeenLastCalledWith({ [field]: true })
      act(() => root?.unmount())
      container?.remove()

      const second = renderToolbar({ [field]: false })
      press(item(label), "mouse")
      expect(second.onChange).toHaveBeenLastCalledWith({ [field]: undefined })
    })

    test("a tap or a key press only opens the menu", () => {
      const { onChange } = renderToolbar()
      press(item(label), "touch")
      expect(onChange).not.toHaveBeenCalled()
    })

    test("Enter and Space on the focused default option turn the filter on", () => {
      for (const name of ["Enter", " "]) {
        const { onChange } = renderToolbar()
        openMenu(label)
        const first = menuOptions()[0] as HTMLElement
        act(() => first.focus())
        key(first, name)
        expect(onChange).toHaveBeenLastCalledWith({ [field]: true })
        act(() => root?.unmount())
        container?.remove()
      }
    })
  })

  test("Phone and Email are independent and keep each other's value", () => {
    const { onChange } = renderToolbar({ hasPhone: false })
    press(item("Email"), "mouse")
    expect(onChange).toHaveBeenLastCalledWith({
      hasPhone: false,
      hasEmail: true,
    })
  })

  describe("the default option while the item is off", () => {
    const checked = () =>
      menuOptions().map((option) => option.getAttribute("aria-checked"))

    test.each<[string, string[], number, InboxUrlFilters]>([
      [
        "Comments",
        ["true", "false", "false", "false", "false"],
        0,
        { kind: "comment" },
      ],
      ["Messages", ["true", "false", "false", "false"], 0, { kind: "direct" }],
      ["Unreplied", ["true", "false", "false"], 0, { replyState: "unreplied" }],
    ])("%s shows its default option selected, and picking it turns the item on", (label, marks, index, expected) => {
      const { onChange } = renderToolbar()
      const trigger = openMenu(label)
      expect(trigger.getAttribute("aria-pressed")).toBe("false")
      expect(checked()).toEqual(marks)

      act(() => menuOptions()[index]?.click())

      expect(onChange).toHaveBeenCalledTimes(1)
      expect(onChange).toHaveBeenLastCalledWith(
        expect.objectContaining(expected),
      )
    })

    test("Tasks shows All selected while off; picking it writes no filter", () => {
      const { onChange } = renderToolbar()
      openMenu("Tasks")
      expect(checked()).toEqual(["true", "false", "false"])
      act(() => menuOptions()[0]?.click())
      expect(onChange).toHaveBeenCalledTimes(1)
      expect(onChange).toHaveBeenLastCalledWith({ resolution: undefined })
    })

    test("every option has a decorative radio mark in front; only the selected one is filled", () => {
      renderToolbar()
      openMenu("Comments")
      const marks = menuOptions().map((option) =>
        option.querySelector('[aria-hidden="true"]'),
      )
      expect(marks.every(Boolean)).toBe(true)
      expect(marks.map((mark) => mark?.querySelector("svg") !== null)).toEqual([
        true,
        false,
        false,
        false,
        false,
      ])
    })

    test("another option is applied while the item is off", () => {
      const { onChange } = renderToolbar()
      openMenu("Messages")
      act(() => menuOptions()[2]?.click())
      expect(onChange).toHaveBeenLastCalledWith(
        expect.objectContaining({
          kind: "direct",
          providerAiState: "turnedOff",
        }),
      )
    })

    test("Enter and Space on a focused default option turn the item on", () => {
      for (const name of ["Enter", " "]) {
        const { onChange } = renderToolbar()
        openMenu("Comments")
        const first = menuOptions()[0] as HTMLElement
        act(() => first.focus())
        key(first, name)
        expect(onChange).toHaveBeenLastCalledWith(
          expect.objectContaining({ kind: "comment" }),
        )
        act(() => root?.unmount())
        container?.remove()
      }
    })

    test("while the item is on, the default option shows as selected only when it is on, and picking the one that is on turns it off", () => {
      const { onChange } = renderToolbar({ kind: "comment" })
      openMenu("Comments")
      expect(checked()).toEqual(["true", "false", "false", "false", "false"])
      act(() => menuOptions()[0]?.click())
      expect(onChange).toHaveBeenLastCalledWith(
        expect.objectContaining({ kind: undefined }),
      )
    })
  })

  test("the Unreplied submenu opens from the keyboard with its options", () => {
    renderToolbar()
    const trigger = item("Unreplied")
    act(() => trigger.focus())

    key(trigger, "ArrowDown")

    expect(menuOptions().map((option) => option.textContent)).toEqual([
      "Newest first",
      "Waiting longest",
      "Read, not replied",
    ])
  })

  test("a mouse click on the icon applies the default option", () => {
    const { onChange } = renderToolbar({})
    press(item("Unreplied"), "mouse")
    expect(onChange).toHaveBeenLastCalledWith({ replyState: "unreplied" })

    press(item("Comments"), "mouse")
    expect(onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ kind: "comment" }),
    )
  })

  test("Comments and Messages exclude each other, and Messages drops the post filters", () => {
    const { onChange } = renderToolbar({ kind: "comment", postIds: ["1"] })
    press(item("Messages"), "mouse")
    expect(onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({
        kind: "direct",
        postIds: undefined,
        excludePostIds: undefined,
      }),
    )
    press(item("Comments"), "mouse")
    expect(onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ kind: undefined }),
    )
  })

  describe("Reviews", () => {
    test("a mouse click on the icon shows every review and a second click turns the kind off", () => {
      const { onChange } = renderToolbar({})
      press(item("Reviews"), "mouse")
      expect(onChange).toHaveBeenLastCalledWith(
        expect.objectContaining({ kind: "review", recommendation: undefined }),
      )
      act(() => root?.unmount())
      container?.remove()
      const second = renderToolbar({
        kind: "review",
        recommendation: "negative",
      })
      press(item("Reviews"), "mouse")
      expect(second.onChange).toHaveBeenLastCalledWith(
        expect.objectContaining({ kind: undefined, recommendation: undefined }),
      )
    })

    test.each<[number, InboxUrlFilters["recommendation"]]>([
      [0, undefined],
      [1, "positive"],
      [2, "negative"],
    ])("the option %i sets the kind and its recommendation", (index, recommendation) => {
      const { onChange } = renderToolbar({ replyState: "unreplied" })
      openMenu("Reviews")

      act(() => menuOptions()[index]?.click())

      expect(onChange).toHaveBeenLastCalledWith(
        expect.objectContaining({
          kind: "review",
          recommendation,
          replyState: "unreplied",
        }),
      )
    })

    test("All clears the recommendation of a review list that has one", () => {
      const { onChange } = renderToolbar({
        kind: "review",
        recommendation: "positive",
      })
      openMenu("Reviews")

      act(() => menuOptions()[0]?.click())

      expect(onChange).toHaveBeenLastCalledWith(
        expect.objectContaining({ kind: "review", recommendation: undefined }),
      )
    })

    test("a review list has All selected until a recommendation is picked", () => {
      renderToolbar({ kind: "review" })
      openMenu("Reviews")
      expect(
        menuOptions().map((option) => option.getAttribute("aria-checked")),
      ).toEqual(["true", "false", "false"])
    })

    test("Reviews leaves no comment, post, source or bot filter behind (the list refuses them)", () => {
      const { onChange } = renderToolbar({
        kind: "comment",
        postIds: ["1"],
        orderMarked: true,
      })
      press(item("Reviews"), "mouse")
      expect(onChange).toHaveBeenLastCalledWith(
        expect.objectContaining({
          kind: "review",
          postIds: undefined,
          excludePostIds: undefined,
          orderMarked: undefined,
          privateReplyStatus: undefined,
          postLiveState: undefined,
        }),
      )
    })

    test("Reviews drops the bot state and the ad and web page filters of the Messages kind", () => {
      const { onChange } = renderToolbar({
        kind: "direct",
        aiState: "handling",
        providerAiState: "handling",
        adProviders: ["meta"],
        websiteUrls: ["https://shop.example/a"],
        postSourceMode: "privateReplyDm",
        postIds: ["7"],
      })
      openMenu("Reviews")
      act(() => menuOptions()[1]?.click())
      expect(onChange).toHaveBeenLastCalledWith(
        expect.objectContaining({
          kind: "review",
          recommendation: "positive",
          aiState: undefined,
          providerAiState: undefined,
          adProviders: undefined,
          websiteUrls: undefined,
          postSourceMode: undefined,
          postIds: undefined,
        }),
      )
    })

    test.each([
      ["Comments", "comment"],
      ["Messages", "direct"],
    ])("%s replaces the Reviews kind and its recommendation", (label, kind) => {
      const { onChange } = renderToolbar({
        kind: "review",
        recommendation: "negative",
      })
      press(item(label), "mouse")
      expect(onChange).toHaveBeenLastCalledWith(
        expect.objectContaining({ kind, recommendation: undefined }),
      )
    })

    test("An AI option replaces the Reviews kind with Messages and clears the recommendation", () => {
      const { onChange } = renderToolbar({
        kind: "review",
        recommendation: "positive",
      })
      openMenu("Messages")
      act(() => menuOptions()[3]?.click())
      expect(onChange).toHaveBeenLastCalledWith(
        expect.objectContaining({
          kind: "direct",
          recommendation: undefined,
          providerAiState: "handedOver",
        }),
      )
    })
  })

  test.each([
    [1, { replyState: "unreplied", order: "waitingLongest" }],
    [2, { replyState: "readNoReply", order: undefined }],
  ])("the Unreplied option %i sets its reply state and order", (index, next) => {
    const { onChange } = renderToolbar({})
    const trigger = item("Unreplied")
    act(() => trigger.focus())
    key(trigger, "ArrowDown")

    act(() => menuOptions()[index]?.click())

    expect(onChange).toHaveBeenLastCalledWith(next)
  })

  test.each([
    "pointercancel",
    "pointerout",
  ])("a mouse press that ends with %s does not make the next key press a toggle", (ending) => {
    const { onChange } = renderToolbar({})
    const trigger = item("Unreplied")
    act(() => {
      trigger.dispatchEvent(
        Object.assign(new Event("pointerdown", { bubbles: true }), {
          pointerType: "mouse",
        }),
      )
      trigger.dispatchEvent(
        Object.assign(new Event(ending, { bubbles: true }), {
          pointerType: "mouse",
          relatedTarget: null,
        }),
      )
    })

    // A keyboard activation is a click without a pointer press.
    act(() => {
      trigger.dispatchEvent(new MouseEvent("click", { bubbles: true }))
    })

    expect(onChange).not.toHaveBeenCalled()
  })

  test("a mouse click on an active icon removes the filter", () => {
    const { onChange } = renderToolbar({ replyState: "unreplied" })
    press(item("Unreplied"), "mouse")
    expect(onChange).toHaveBeenLastCalledWith({
      replyState: undefined,
      order: undefined,
    })
  })

  test("a tap or a key press never toggles the filter; it changes only through a menu option", () => {
    const { onChange } = renderToolbar({})

    press(item("Unreplied"), "touch")
    press(item("Unreplied"), "")
    expect(onChange).not.toHaveBeenCalled()

    const trigger = item("Unreplied")
    act(() => trigger.focus())
    key(trigger, "ArrowDown")
    act(() => menuOptions()[1]?.click())
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onChange).toHaveBeenLastCalledWith({
      replyState: "unreplied",
      order: "waitingLongest",
    })
  })

  test("picking an option closes the submenu and leaves focus on the icon", async () => {
    renderToolbar({})
    const trigger = item("Unreplied")
    act(() => trigger.focus())
    key(trigger, "ArrowDown")
    expect(menuOptions()).toHaveLength(3)

    act(() => menuOptions()[2]?.click())

    await vi.waitFor(() => expect(menuOptions()).toHaveLength(0))
    expect(document.activeElement).toBe(trigger)
  })

  test("picking the option that is already on turns Unreplied off and returns focus to the icon", async () => {
    const { onChange } = renderToolbar({ replyState: "unreplied" })
    const trigger = item("Unreplied")
    act(() => trigger.focus())
    key(trigger, "ArrowDown")

    act(() => menuOptions()[0]?.click())

    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onChange).toHaveBeenLastCalledWith({
      replyState: undefined,
      order: undefined,
    })
    await vi.waitFor(() => expect(menuOptions()).toHaveLength(0))
    expect(document.activeElement).toBe(trigger)
  })

  test("Escape closes the submenu and returns focus to the icon", async () => {
    renderToolbar({})
    const trigger = item("Unreplied")
    act(() => trigger.focus())
    key(trigger, "ArrowDown")
    const [first] = menuOptions()
    expect(first).toBeDefined()

    key(first as HTMLElement, "Escape")

    await vi.waitFor(() => expect(menuOptions()).toHaveLength(0))
    expect(document.activeElement).toBe(trigger)
  })

  test("the menu is not modal: it leaves no backdrop over the neighbouring icons, whose first click acts at once", () => {
    const { onChange } = renderToolbar({})
    const trigger = item("Unreplied")
    act(() => trigger.focus())
    key(trigger, "ArrowDown")
    expect(menuOptions()).toHaveLength(3)

    // A modal Base UI menu renders a full-page backdrop that swallows this click.
    expect(
      document.querySelector('[role="presentation"][data-base-ui-inert]'),
    ).toBeNull()
    press(item("Unread"), "mouse")

    expect(onChange).toHaveBeenLastCalledWith({ unread: true })
  })

  test.each([
    "Source",
    "Filter by tags",
  ])("the %s icon that takes focus is scrolled into view, sideways only", (label) => {
    const scrollIntoView = vi.fn()
    // jsdom has no scrollIntoView.
    Element.prototype.scrollIntoView = scrollIntoView
    try {
      renderToolbar()
      const target = item(label)

      act(() => target.focus())

      expect(scrollIntoView).toHaveBeenCalledTimes(1)
      expect(scrollIntoView.mock.contexts[0]).toBe(target)
      expect(scrollIntoView).toHaveBeenCalledWith({
        block: "nearest",
        inline: "nearest",
      })
    } finally {
      Reflect.deleteProperty(Element.prototype, "scrollIntoView")
    }
  })

  test("the open option is the one that is on", () => {
    renderToolbar({ replyState: "unreplied", order: "waitingLongest" })
    const trigger = item("Unreplied")
    act(() => trigger.focus())
    key(trigger, "ArrowDown")
    expect(
      menuOptions().map((option) => option.getAttribute("aria-checked")),
    ).toEqual(["false", "true", "false"])
  })

  describe("the icon and the name follow the option in effect", () => {
    const iconOf = (button: Element) =>
      Array.from(button.querySelector("svg")?.classList ?? [])
        .find((name) => name.startsWith("lucide-") && name !== "lucide")
        ?.slice("lucide-".length)

    test.each<[string, string, InboxUrlFilters, string, string]>([
      ["Comments", "off", {}, "Comments", "message-square-text"],
      [
        "Comments",
        "all",
        { kind: "comment" },
        "Comments: All",
        "message-square-text",
      ],
      [
        "Comments",
        "not yet privately messaged",
        { kind: "comment", privateReplyStatus: "notSent" },
        "Comments: Not yet privately messaged",
        "message-square-dashed",
      ],
      [
        "Comments",
        "marked order created",
        { kind: "comment", orderMarked: true },
        "Comments: Marked order created",
        "clipboard-check",
      ],
      [
        "Comments",
        "from a livestream",
        { kind: "comment", postLiveState: "live" },
        "Comments: From livestream",
        "video",
      ],
      [
        "Comments",
        "not from a livestream",
        { kind: "comment", postLiveState: "notLive" },
        "Comments: Not from livestream",
        "video-off",
      ],
      ["Messages", "off", {}, "Messages", "message-circle"],
      [
        "Messages",
        "all",
        { kind: "direct" },
        "Messages: All",
        "message-circle",
      ],
      [
        "Messages",
        "ai handling",
        { kind: "direct", providerAiState: "handling" },
        "Messages: AI handling",
        "bot",
      ],
      [
        "Messages",
        "ai turned off",
        { kind: "direct", providerAiState: "turnedOff" },
        "Messages: AI turned off",
        "bot-off",
      ],
      [
        "Messages",
        "ai handed over",
        { kind: "direct", providerAiState: "handedOver" },
        "Messages: AI handed over",
        "headset",
      ],
      ["Reviews", "off", {}, "Reviews", "star"],
      ["Reviews", "all", { kind: "review" }, "Reviews: All", "star"],
      [
        "Reviews",
        "recommends",
        { kind: "review", recommendation: "positive" },
        "Reviews: Recommends",
        "thumbs-up",
      ],
      [
        "Reviews",
        "doesn't recommend",
        { kind: "review", recommendation: "negative" },
        "Reviews: Doesn't recommend",
        "thumbs-down",
      ],
      ["Phone", "off", {}, "Phone", "phone"],
      ["Phone", "has", { hasPhone: true }, "Phone: Has phone number", "phone"],
      [
        "Phone",
        "none",
        { hasPhone: false },
        "Phone: No phone number",
        "phone-off",
      ],
      ["Email", "off", {}, "Email", "at-sign"],
      [
        "Email",
        "has",
        { hasEmail: true },
        "Email: Has email address",
        "at-sign",
      ],
      [
        "Email",
        "none",
        { hasEmail: false },
        "Email: No email address",
        "mail-x",
      ],
      ["Unreplied", "off", {}, "Unreplied", "clock"],
      [
        "Unreplied",
        "newest first",
        { replyState: "unreplied" },
        "Unreplied: Newest first",
        "clock",
      ],
      [
        "Unreplied",
        "waiting longest",
        { replyState: "unreplied", order: "waitingLongest" },
        "Unreplied: Waiting longest",
        "clock-alert",
      ],
      [
        "Unreplied",
        "read, not replied",
        { replyState: "readNoReply" },
        "Unreplied: Read, not replied",
        "mail-open",
      ],
      ["Tasks", "open", { resolution: "open" }, "Tasks: Open", "list-todo"],
      [
        "Tasks",
        "closed",
        { resolution: "closed" },
        "Tasks: Closed",
        "circle-check",
      ],
      ["Tasks", "all", {}, "Tasks: All", "list-checks"],
    ])("%s, %s", (itemName, _state, filters, name, icon) => {
      renderToolbar(filters)
      const button = item(itemName)
      expect(button.getAttribute("aria-label")).toBe(name)
      expect(iconOf(button)).toBe(icon)
    })

    test("the menu heading stays the item's name while the label carries the option", () => {
      renderToolbar({ hasPhone: false })
      openMenu("Phone")
      expect(
        document.querySelector(
          '[role="menu"] [data-slot="dropdown-menu-label"]',
        )?.textContent,
      ).toBe("Phone")
    })

    test("Tasks reads All while unlit, and is lit for Closed and Open", () => {
      renderToolbar()
      expect(item("Tasks").getAttribute("aria-pressed")).toBe("false")
      expect(item("Tasks").getAttribute("aria-label")).toBe("Tasks: All")
      for (const resolution of ["closed", "open"] as const) {
        act(() => root?.unmount())
        container?.remove()
        renderToolbar({ resolution })
        expect(item("Tasks").getAttribute("aria-pressed")).toBe("true")
      }
    })

    test("the keyboard-focus tooltip names the selected option", async () => {
      renderToolbar({ hasPhone: false })
      act(() => item("Phone").focus())
      await vi.waitFor(() =>
        expect(tooltip()?.textContent).toBe("Phone: No phone number"),
      )
    })
  })

  describe("Tags", () => {
    const tabs = () =>
      Array.from(document.querySelectorAll('[role="tab"]')).map(
        (tab) => tab.textContent,
      )

    test("is an icon-only button that opens the tag panel on click", () => {
      renderToolbar()
      const button = item("Filter by tags")
      expect(button.textContent).toBe("")
      expect(button.getAttribute("aria-pressed")).toBe("false")

      act(() => button.click())

      expect(tabs()).toEqual(["Has tags", "Excludes tags", "Tag condition"])
    })

    test("counts included tags, excluded tags and No tags; the condition and other filters add nothing", () => {
      renderToolbar({
        tagIds: ["1", "2"],
        tagMatch: "any",
        excludeTagIds: ["3"],
        assignedIds: ["u_1"],
        hasOrder: true,
      })
      const button = item("Filter by tags")
      expect(button.getAttribute("aria-label")).toBe("Filter by tags (3)")
      expect(button.getAttribute("aria-pressed")).toBe("true")
      expect(button.textContent).toBe("3")
      act(() => root?.unmount())
      container?.remove()

      renderToolbar({ untagged: true })
      expect(item("Filter by tags").getAttribute("aria-label")).toBe(
        "Filter by tags (1)",
      )
    })

    test("orders and assignee alone leave the icon off", () => {
      renderToolbar({ assignedIds: ["u_1"], hasOrder: false })
      const button = item("Filter by tags")
      expect(button.getAttribute("aria-pressed")).toBe("false")
      expect(button.getAttribute("aria-label")).toBe("Filter by tags")
    })

    test("shows its name tooltip on focus while closed and hides it while open", async () => {
      renderToolbar()
      act(() => item("Filter by tags").focus())
      await vi.waitFor(() =>
        expect(tooltip()?.textContent).toBe("Filter by tags"),
      )
      act(() => item("Filter by tags").click())
      await vi.waitFor(() =>
        expect(
          document.querySelector('[data-slot="tooltip-content"][data-open]'),
        ).toBeNull(),
      )
    })

    test("the section tabs carry the tag counts", () => {
      renderToolbar({
        tagIds: ["1"],
        untagged: undefined,
        excludeTagIds: ["2", "3"],
      })
      act(() => item("Filter by tags").click())
      const badges = Array.from(document.querySelectorAll('[role="tab"]')).map(
        (tab) => tab.textContent,
      )
      expect(badges).toEqual(["Has tags1", "Excludes tags2", "Tag condition"])
    })
  })

  test("a menu never exists at the same moment as an open name tooltip", async () => {
    renderToolbar()
    const openTooltip = () =>
      document.querySelector('[data-slot="tooltip-content"][data-open]')
    const together: boolean[] = []
    const observer = new MutationObserver(() => {
      together.push(menu() !== null && openTooltip() !== null)
    })
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
    })
    act(() => item("Comments").focus())
    await vi.waitFor(() => expect(openTooltip()).not.toBeNull())
    hover(item("Comments"))
    await vi.waitFor(() => expect(menu()).not.toBeNull())
    await vi.waitFor(() => expect(openTooltip()).toBeNull())
    observer.disconnect()
    expect(together.length).toBeGreaterThan(0)
    expect(together).not.toContain(true)
  })
})
