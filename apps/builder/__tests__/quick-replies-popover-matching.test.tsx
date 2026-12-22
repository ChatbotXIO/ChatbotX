import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}))

vi.mock("next/navigation", () => ({
  useParams: () => ({ workspaceId: "ws-1" }),
}))

const createReply = (shortcut: string, text: string) => ({
  id: shortcut,
  shortcut,
  text,
  images: [],
})

// Oldest first, as the API returns them.
const savedReplies = [
  createReply("/my", "Chào bạn, bên mình có lớp online và offline"),
  createReply("/camon", "Cảm ơn bạn"),
  createReply("online", "Lịch học"),
  createReply("onl", "Online bên mình là học tương tác trực tiếp"),
  createReply("/Offline", "Địa chỉ trung tâm"),
]

const { mockUseSavedReplies } = vi.hoisted(() => ({
  mockUseSavedReplies: vi.fn(),
}))

vi.mock("@/features/saved-replies/provider/saved-reply-hook", () => ({
  useSavedReplies: mockUseSavedReplies,
}))

const { QuickRepliesPopover } = await import(
  "@/features/saved-replies/quick-replies-popover"
)

// jsdom does not implement scrollIntoView.
Element.prototype.scrollIntoView = vi.fn()

let container: HTMLDivElement | null = null
let root: Root | null = null
const onSelect = vi.fn()
/** Stands in for the composer, which sends the message on Enter. */
const onComposerKeyDown = vi.fn()

const type = (inputValue: string) => {
  if (!root) {
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
  }
  act(() => {
    root?.render(
      <QuickRepliesPopover inputValue={inputValue} onSelect={onSelect}>
        <textarea onKeyDown={onComposerKeyDown} />
      </QuickRepliesPopover>,
    )
  })
}

const press = (key: string) => {
  act(() => {
    container
      ?.querySelector("textarea")
      ?.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key }))
  })
}

const shownShortcuts = () =>
  Array.from(
    document.querySelectorAll("button p:first-child"),
    (element) => element.textContent,
  )

beforeEach(() => {
  mockUseSavedReplies.mockReturnValue({ data: savedReplies, isLoading: false })
})

afterEach(() => {
  act(() => root?.unmount())
  container?.remove()
  container = null
  root = null
  onSelect.mockReset()
  onComposerKeyDown.mockReset()
})

describe("QuickRepliesPopover matching", () => {
  test("lists every saved reply for a bare slash", () => {
    type("/")

    expect(shownShortcuts()).toEqual(savedReplies.map((r) => r.shortcut))
  })

  test("matches only the start of the shortcut, never its middle or the text", () => {
    type("/on")

    expect(shownShortcuts()).toEqual(["online", "onl"])
  })

  test("puts the exact shortcut first so Enter picks it", () => {
    type("/onl")

    expect(shownShortcuts()).toEqual(["onl", "online"])
    press("Enter")
    expect(onSelect).toHaveBeenCalledWith(
      savedReplies[3],
      expect.objectContaining({ start: 0, end: 4 }),
    )
  })

  test("ignores case and a slash saved in the shortcut", () => {
    type("/off")

    expect(shownShortcuts()).toEqual(["/Offline"])
  })

  test("selects the first match again when the keyword changes", () => {
    type("/o")
    press("ArrowDown")
    type("/on")
    press("Enter")

    expect(onSelect).toHaveBeenCalledWith(savedReplies[2], expect.anything())
  })
  test("keeps Enter from the composer when no shortcut matches", () => {
    type("/chao")
    press("Enter")

    expect(onComposerKeyDown).not.toHaveBeenCalled()
    expect(onSelect).not.toHaveBeenCalled()
  })

  test("keeps Enter from the composer while the replies are loading", () => {
    mockUseSavedReplies.mockReturnValue({ data: undefined, isLoading: true })
    type("/onl")
    press("Enter")

    expect(onComposerKeyDown).not.toHaveBeenCalled()
  })

  test("gives Enter back to the composer after Escape", () => {
    type("/chao")
    press("Escape")
    press("Enter")

    expect(onComposerKeyDown).toHaveBeenCalledOnce()
  })
  test("inserts the selected reply on Tab, and leaves Tab alone on a miss", () => {
    type("/onl")
    press("Tab")
    expect(onSelect).toHaveBeenCalledOnce()

    type("/chao")
    press("Tab")
    expect(onSelect).toHaveBeenCalledOnce()
    expect(onComposerKeyDown).toHaveBeenCalledOnce()
  })

  test("stays closed after Escape until the shortcut changes", () => {
    type("/on")
    press("Escape")
    press("Enter")
    expect(onComposerKeyDown).toHaveBeenCalledOnce()
    expect(onSelect).not.toHaveBeenCalled()

    type("/onl")
    press("Enter")
    expect(onSelect).toHaveBeenCalledOnce()
  })

  test("names the shortcut that matched nothing", () => {
    type("/chao")

    expect(document.body.textContent).toContain("messages.noSavedReplyMatches")
  })

  test("hands over the range of a shortcut typed inside a message", () => {
    type("Dạ chị ơi /onl")
    press("Enter")

    expect(onSelect).toHaveBeenCalledWith(
      savedReplies[3],
      expect.objectContaining({ start: 10, end: 14 }),
    )
  })

  test("leaves Enter alone for a slash inside a message that matches nothing", () => {
    type("Giá 500k /tháng")
    press("Enter")

    expect(onComposerKeyDown).toHaveBeenCalledOnce()
  })
})
