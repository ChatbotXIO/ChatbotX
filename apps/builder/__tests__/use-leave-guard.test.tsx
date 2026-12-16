// @vitest-environment jsdom

import { NextIntlClientProvider } from "next-intl"
import { act, StrictMode } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import messages from "../messages/en.json"

const h = vi.hoisted(() => ({
  push: vi.fn(),
  refresh: vi.fn(),
  replace: vi.fn(),
}))

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: h.push,
    refresh: h.refresh,
    replace: h.replace,
  }),
}))

import { useLeaveGuard } from "@/hooks/use-leave-guard"

// The English copy of `dialog.leaveGuard` (the typed messages file is generated).
const leaveGuard = {
  leave: "Leave page",
  stay: "Stay",
  title: "Leave page?",
}

let navigate: (href: string) => void = () => undefined

function Harness({ dirty }: { dirty: boolean }) {
  const guard = useLeaveGuard(dirty)
  navigate = guard.navigate
  return (
    <div>
      <a href="/space/1/posts">in-app</a>
      <a href="/space/1/posts" rel="noopener" target="_blank">
        blank
      </a>
      <a href="#section">hash</a>
      <a href={`${window.location.pathname}${window.location.search}`}>
        same page
      </a>
      {/* biome-ignore lint/a11y/useValidAnchor: the bare "#" link is what is tested */}
      <a href="#">bare hash</a>
      {guard.dialog}
    </div>
  )
}

let container: HTMLDivElement
let root: Root

function render(dirty: boolean, { strict = false } = {}) {
  const page = (
    <NextIntlClientProvider locale="en" messages={messages}>
      <Harness dirty={dirty} />
    </NextIntlClientProvider>
  )
  act(() => {
    root.render(strict ? <StrictMode>{page}</StrictMode> : page)
  })
}

const flush = () => act(() => Promise.resolve())

function clickLink(text: string, init: MouseEventInit = {}) {
  const link = Array.from(container.querySelectorAll("a")).find(
    (a) => a.textContent === text,
  )
  // jsdom cannot navigate: swallow the default after the guard had its turn.
  const swallow = (event: Event) => event.preventDefault()
  document.addEventListener("click", swallow)
  act(() => {
    link?.dispatchEvent(
      new MouseEvent("click", {
        bubbles: true,
        button: 0,
        cancelable: true,
        ...init,
      }),
    )
  })
  document.removeEventListener("click", swallow)
}

// Back from the sentinel lands on the page's own entry.
const pressBack = () => {
  window.history.replaceState({}, "")
  act(() => {
    window.dispatchEvent(new PopStateEvent("popstate"))
  })
}

const dialogButton = (label: string) =>
  Array.from(document.body.querySelectorAll("button")).find(
    (b) => b.textContent === label,
  )

const dialogOpen = () => document.body.textContent?.includes(leaveGuard.title)

function press(label: string) {
  act(() => dialogButton(label)?.click())
}

beforeEach(() => {
  // A fresh page: no sentinel left on the entry by an earlier test.
  window.history.replaceState(null, "")
  h.push.mockReset()
  h.replace.mockReset()
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.restoreAllMocks()
})

describe("useLeaveGuard", () => {
  test("an in-app link opens the dialog; Leave replaces the guard's own history entry", () => {
    render(true)
    clickLink("in-app")
    expect(dialogOpen()).toBe(true)
    expect(h.replace).not.toHaveBeenCalled()
    press(leaveGuard.leave)
    expect(h.replace).toHaveBeenCalledWith("/space/1/posts")
    expect(h.push).not.toHaveBeenCalled()
  })

  test("a link to the page itself opens no dialog and leaves the guard on", () => {
    render(true)
    clickLink("same page")
    expect(dialogOpen()).toBe(false)
    expect(h.replace).not.toHaveBeenCalled()

    clickLink("in-app")
    expect(dialogOpen()).toBe(true)
  })

  test("Stay closes the dialog and does not navigate", async () => {
    render(true)
    clickLink("in-app")
    press(leaveGuard.stay)
    expect(h.push).not.toHaveBeenCalled()
    await vi.waitFor(() => expect(dialogOpen()).toBe(false))
  })

  test.each([
    ["target=_blank", "blank", {}],
    ["ctrl-click", "in-app", { ctrlKey: true }],
    ["meta-click", "in-app", { metaKey: true }],
    ["hash link", "hash", {}],
    ["bare # link", "bare hash", {}],
  ])("ignores a %s link", (_name, text, init) => {
    render(true)
    clickLink(text, init)
    expect(dialogOpen()).toBe(false)
  })

  test("back opens the dialog; Stay restores the entry, Leave goes back", () => {
    const pushState = vi.spyOn(window.history, "pushState")
    const back = vi
      .spyOn(window.history, "back")
      .mockImplementation(() => undefined)
    render(true)
    pushState.mockClear()
    pressBack()
    expect(dialogOpen()).toBe(true)
    press(leaveGuard.stay)
    expect(pushState).toHaveBeenCalledTimes(1)
    expect(back).not.toHaveBeenCalled()

    pressBack()
    press(leaveGuard.leave)
    expect(back).toHaveBeenCalledTimes(1)
  })

  test("beforeunload is prevented only while dirty", () => {
    render(true)
    const dirtyEvent = new Event("beforeunload", { cancelable: true })
    window.dispatchEvent(dirtyEvent)
    expect(dirtyEvent.defaultPrevented).toBe(true)

    render(false)
    const cleanEvent = new Event("beforeunload", { cancelable: true })
    window.dispatchEvent(cleanEvent)
    expect(cleanEvent.defaultPrevented).toBe(false)
  })

  test("a clean page is never intercepted", () => {
    render(false)
    clickLink("in-app")
    act(() => {
      window.dispatchEvent(new PopStateEvent("popstate"))
    })
    expect(dialogOpen()).toBe(false)
  })
  test("Leave after back goes back once and adds no history entry", async () => {
    vi.spyOn(window.history, "back").mockImplementation(() => undefined)
    render(true)
    const pushState = vi.spyOn(window.history, "pushState")
    pressBack()
    press(leaveGuard.leave)
    await vi.waitFor(() => expect(dialogOpen()).toBe(false))
    expect(window.history.back).toHaveBeenCalledTimes(1)
    expect(pushState).not.toHaveBeenCalled()
  })

  test("the sentinel keeps Next's own history state", () => {
    window.history.replaceState({ __NA: true }, "")
    render(true)
    expect(window.history.state).toMatchObject({ __NA: true })
    expect(window.history.state.__leaveGuard).toBeDefined()
  })

  test("under StrictMode a dirty page pushes one sentinel and never goes back", async () => {
    const back = vi
      .spyOn(window.history, "back")
      .mockImplementation(() => undefined)
    const pushState = vi.spyOn(window.history, "pushState")
    render(true, { strict: true })
    await flush()
    expect(pushState).toHaveBeenCalledTimes(1)
    expect(back).not.toHaveBeenCalled()
  })

  test("navigate() after a save replaces the sentinel and lets the exit through", () => {
    render(true)
    navigate("/space/1/posts")
    expect(h.replace).toHaveBeenCalledWith("/space/1/posts")
    expect(h.push).not.toHaveBeenCalled()
    const event = new Event("beforeunload", { cancelable: true })
    window.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(false)
  })

  test("navigate() on a page with no sentinel pushes", () => {
    render(false)
    navigate("/space/1/posts")
    expect(h.push).toHaveBeenCalledWith("/space/1/posts")
    expect(h.replace).not.toHaveBeenCalled()
  })
  test("a page that turns clean never calls back() itself, so a router.refresh() right after is not cancelled", async () => {
    const back = vi
      .spyOn(window.history, "back")
      .mockImplementation(() => undefined)
    render(true)
    render(false)
    h.refresh()
    await flush()
    expect(back).not.toHaveBeenCalled()
    expect(h.refresh).toHaveBeenCalledTimes(1)
  })

  test("Back on a clean page, from its stale sentinel, goes back once more", () => {
    const back = vi
      .spyOn(window.history, "back")
      .mockImplementation(() => undefined)
    render(true)
    render(false)
    // The person pressed Back: the current entry is the page's own again.
    window.history.replaceState({}, "")
    act(() => {
      window.dispatchEvent(new PopStateEvent("popstate"))
    })
    expect(dialogOpen()).toBe(false)
    expect(back).toHaveBeenCalledTimes(1)
    act(() => {
      window.dispatchEvent(new PopStateEvent("popstate"))
    })
    expect(back).toHaveBeenCalledTimes(1)
  })

  test("a popstate that lands on the stale sentinel (Forward) does not go back", () => {
    const back = vi
      .spyOn(window.history, "back")
      .mockImplementation(() => undefined)
    render(true)
    render(false)
    act(() => {
      window.dispatchEvent(new PopStateEvent("popstate"))
    })
    expect(back).not.toHaveBeenCalled()
  })

  test("editing again on a stale sentinel reuses it", () => {
    const pushState = vi.spyOn(window.history, "pushState")
    render(true)
    render(false)
    render(true)
    expect(pushState).toHaveBeenCalledTimes(1)
  })

  test("navigate() on a clean page with a stale sentinel replaces it", () => {
    render(true)
    render(false)
    navigate("/space/1/posts")
    expect(h.replace).toHaveBeenCalledWith("/space/1/posts")
    expect(h.push).not.toHaveBeenCalled()
  })
  test("a new instance takes over a stale sentinel instead of pushing another", () => {
    const pushState = vi.spyOn(window.history, "pushState")
    render(true)
    render(false)
    act(() => root.unmount())
    root = createRoot(container)
    render(true)
    expect(pushState).toHaveBeenCalledTimes(1)
  })
})
