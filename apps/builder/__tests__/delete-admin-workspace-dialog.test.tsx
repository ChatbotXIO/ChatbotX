// @vitest-environment jsdom

import { NextIntlClientProvider } from "next-intl"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { DeleteAdminWorkspaceDialog } from "@/features/admin-workspaces/delete-admin-workspace-dialog"
import messages from "../messages/en.json"

type ActionOptions = {
  onSuccess: () => void
  onError: (result: { error: { serverError?: string } }) => void
}

const mocks = vi.hoisted(() => ({
  bind: vi.fn(),
  execute: vi.fn(),
  refresh: vi.fn(),
  toastError: vi.fn(),
  options: undefined as unknown,
}))

vi.mock("next-safe-action/hooks", () => ({
  useAction: (_action: unknown, options: unknown) => {
    mocks.options = options
    return { execute: mocks.execute, isPending: false }
  },
}))
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: mocks.refresh }),
}))
vi.mock("sonner", () => ({ toast: { error: mocks.toastError } }))
vi.mock(
  "@/features/admin-workspaces/actions/workspace-deletion.action",
  () => ({
    scheduleAdminWorkspaceDeletionAction: { bind: mocks.bind },
  }),
)

const actionOptions = () => mocks.options as ActionOptions

describe("DeleteAdminWorkspaceDialog", () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    vi.clearAllMocks()
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
    act(() =>
      root.render(
        <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
          <DeleteAdminWorkspaceDialog
            workspace={{ id: "ws-1", name: "Acme Shop" }}
          />
        </NextIntlClientProvider>,
      ),
    )
    openDialog()
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  const dialog = () => document.querySelector('[role="alertdialog"]')

  const button = (label: string, parent: ParentNode = document) =>
    Array.from(parent.querySelectorAll("button")).find(
      (candidate) => candidate.textContent === label,
    ) as HTMLButtonElement

  const openDialog = () => act(() => button("Delete", container).click())

  const nameInput = () => dialog()?.querySelector("input") as HTMLInputElement

  const typeName = (value: string) =>
    act(() => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )?.set?.call(nameInput(), value)
      nameInput().dispatchEvent(new Event("input", { bubbles: true }))
    })

  test("says what is lost and when the plan's slot comes back", () => {
    expect(dialog()?.textContent).toContain(
      "All contacts, settings, and data of this workspace will be permanently deleted",
    )
    expect(dialog()?.textContent).toContain(
      "comes back only when the deletion finishes, after about 24 hours",
    )
    expect(dialog()?.textContent).toContain("Type Acme Shop to confirm.")
  })

  test("enables the confirm button only for the exact name", () => {
    const confirm = () => button("Delete workspace")
    expect(confirm().disabled).toBe(true)

    for (const wrong of ["Acme", "acme shop", "Acme Shop "]) {
      typeName(wrong)
      expect(confirm().disabled).toBe(true)
    }

    typeName("Acme Shop")
    expect(confirm().disabled).toBe(false)
  })

  test("a submit with the wrong name schedules nothing", () => {
    typeName("Acme")
    act(() => dialog()?.querySelector("form")?.requestSubmit())

    expect(mocks.execute).not.toHaveBeenCalled()
  })

  test("confirming runs the action bound to the workspace", () => {
    typeName("Acme Shop")
    act(() => button("Delete workspace").click())

    expect(mocks.bind).toHaveBeenCalledWith(null, "ws-1")
    expect(mocks.execute).toHaveBeenCalledWith()
  })

  test("a success closes the dialog, refreshes the list and forgets the name", async () => {
    typeName("Acme Shop")
    await act(async () => actionOptions().onSuccess())

    expect(mocks.refresh).toHaveBeenCalledTimes(1)
    await vi.waitFor(() => expect(dialog()).toBeNull())

    openDialog()
    expect(nameInput().value).toBe("")
  })

  test("says so when the request never reached the server", () => {
    act(() => actionOptions().onError({ error: {} }))

    expect(mocks.toastError).toHaveBeenCalledWith(
      messages.platformAdmin.workspaces.deletionRequestFailed,
    )
  })

  test("a failure shows the server's message and refreshes the stale row", () => {
    act(() => actionOptions().onError({ error: { serverError: "Too late" } }))

    expect(mocks.toastError).toHaveBeenCalledWith("Too late")
    expect(mocks.refresh).toHaveBeenCalledTimes(1)
  })
})
