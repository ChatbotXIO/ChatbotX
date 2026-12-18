// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { SignOut } from "@/features/auth/sign-out"
import { getComposerDraftStorage } from "@/features/messages/lib/composer-draft-storage"
import {
  isComposerSessionEnded,
  restartComposerSession,
} from "@/features/messages/store/composer-draft-store"

type SignOutResult = { error: { message: string } | null }

const mocks = vi.hoisted(() => ({
  signOut: vi.fn<() => Promise<unknown>>(),
  push: vi.fn(),
}))

vi.mock("@/lib/auth/auth-client", () => ({
  authClient: { signOut: mocks.signOut },
}))
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: mocks.push }),
}))
vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}))

describe("sign-out", () => {
  let container: HTMLDivElement
  let root: Root
  const reload = vi.fn<() => void>()

  const click = async (element: Element | undefined) => {
    if (!element) {
      throw new Error("Expected an element to click")
    }
    await act(async () => {
      element.dispatchEvent(
        new MouseEvent("click", { bubbles: true, cancelable: true }),
      )
      await Promise.resolve()
    })
  }
  const confirmSignOut = async () => {
    await click(
      container.querySelector("[data-slot='dialog-trigger']") ?? undefined,
    )
    const buttons = Array.from(document.body.querySelectorAll("button"))
    // The dialog's button comes after the trigger of the same label.
    await click(
      buttons
        .filter((button) => button.textContent === "actions.signOut")
        .at(-1),
    )
  }

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    mocks.signOut.mockReset()
    mocks.push.mockReset()
    reload.mockReset()
    restartComposerSession(reload)
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
    act(() => root.render(<SignOut />))
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    document.body.replaceChildren()
  })

  test("this tab stops composing before the sign-out, and the clear is committed only after it settled", async () => {
    const answer = Promise.withResolvers<SignOutResult>()
    mocks.signOut.mockReturnValue(answer.promise)
    const clearAll = vi.spyOn(getComposerDraftStorage(), "clearAll")

    await confirmSignOut()

    expect(mocks.signOut).toHaveBeenCalledTimes(1)
    expect(isComposerSessionEnded()).toBe(true)
    expect(clearAll).not.toHaveBeenCalled()

    await act(async () => {
      answer.resolve({ error: null })
      await vi.waitFor(() => expect(mocks.push).toHaveBeenCalled())
    })
    expect(clearAll).toHaveBeenCalledTimes(1)
    expect(mocks.push).toHaveBeenCalledWith("/auth/sign-in")
    expect(reload).not.toHaveBeenCalled()
  })

  test("a failed sign-out still clears after it settled, then reloads this tab", async () => {
    mocks.signOut.mockResolvedValue({ error: { message: "offline" } })
    const clearAll = vi.spyOn(getComposerDraftStorage(), "clearAll")
    const reloadPage = vi.fn()
    Object.defineProperty(window, "location", {
      configurable: true,
      value: { ...window.location, reload: reloadPage },
    })

    await confirmSignOut()
    await vi.waitFor(() => expect(reloadPage).toHaveBeenCalledTimes(1))

    expect(clearAll).toHaveBeenCalledTimes(1)
    expect(mocks.push).not.toHaveBeenCalled()
  })
})
