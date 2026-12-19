// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { AccountDeletionForm } from "@/features/account-deletion/components/account-deletion-form"
import { getComposerDraftStorage } from "@/features/messages/lib/composer-draft-storage"
import {
  isComposerSessionEnded,
  restartComposerSession,
} from "@/features/messages/store/composer-draft-store"

const mocks = vi.hoisted(() => ({
  signOut: vi.fn<() => Promise<unknown>>(),
  replace: vi.fn(),
}))

vi.mock("@/lib/auth/auth-client", () => ({
  authClient: { signOut: mocks.signOut },
}))
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: mocks.replace }),
}))
vi.mock("next-intl", () => ({
  useTranslations: () =>
    Object.assign((key: string) => key, { rich: () => "" }),
}))
vi.mock("next-safe-action/hooks", () => ({
  useAction: (
    _action: unknown,
    callbacks: { onSuccess: (result: { data: { status: string } }) => void },
  ) => ({
    isPending: false,
    execute: () => callbacks.onSuccess({ data: { status: "success" } }),
  }),
}))
vi.mock("@/features/account-deletion/actions/request-account-deletion", () => ({
  requestAccountDeletion: vi.fn(),
}))

describe("account deletion sign-out", () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    mocks.signOut.mockReset()
    mocks.replace.mockReset()
    restartComposerSession(vi.fn())
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  test("this tab stops composing before the sign-out and the clear is committed after it settled", async () => {
    const answer = Promise.withResolvers<{ error: null }>()
    mocks.signOut.mockReturnValue(answer.promise)
    const clearAll = vi.spyOn(getComposerDraftStorage(), "clearAll")
    act(() => root.render(<AccountDeletionForm />))
    const input = container.querySelector("input")
    const setValue = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )?.set
    act(() => {
      setValue?.call(input, "DELETE")
      input?.dispatchEvent(new Event("input", { bubbles: true }))
    })

    act(() => {
      container
        .querySelector("form")
        ?.dispatchEvent(
          new Event("submit", { bubbles: true, cancelable: true }),
        )
    })

    await vi.waitFor(() => expect(mocks.signOut).toHaveBeenCalledTimes(1))
    expect(isComposerSessionEnded()).toBe(true)
    expect(clearAll).not.toHaveBeenCalled()

    await act(async () => {
      answer.resolve({ error: null })
      await vi.waitFor(() => expect(mocks.replace).toHaveBeenCalled())
    })
    expect(clearAll).toHaveBeenCalledTimes(1)
    expect(mocks.replace).toHaveBeenCalledWith("/account/delete?requested=1")
  })
})
