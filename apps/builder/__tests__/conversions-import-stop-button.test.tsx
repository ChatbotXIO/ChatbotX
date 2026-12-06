// @vitest-environment jsdom

import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { makeConversionsAccess } from "./helpers/conversions-access"

const mocks = vi.hoisted(() => ({
  execute: vi.fn(),
  bind: vi.fn(),
}))

vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }))
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }))
vi.mock("next-safe-action/hooks", () => ({
  useAction: () => ({ execute: mocks.execute, isPending: false }),
}))
vi.mock("@/hooks/routing", () => ({ useWorkspaceId: () => "ws-1" }))
vi.mock("@/features/conversions/actions/import", () => ({
  cancelConversionImportAction: { bind: mocks.bind },
}))
vi.mock("@/features/conversions/hooks/use-conversions", () => ({
  useInvalidateImports: () => vi.fn(),
}))
vi.mock("@/components/confirm-dialog", () => ({
  ConfirmDialog: ({
    open,
    onConfirm,
  }: {
    open: boolean
    onConfirm: () => void
  }) =>
    open ? (
      <button data-testid="confirm" onClick={onConfirm} type="button">
        confirm
      </button>
    ) : null,
}))

const { ImportStopButton } = await import(
  "@/features/conversions/components/import-stop-button"
)
const { ConversionsAccessProvider } = await import(
  "@/features/conversions/components/conversions-access-provider"
)

const access = makeConversionsAccess()

describe("stopping an import", () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
    vi.clearAllMocks()
    mocks.bind.mockReturnValue("bound")
  })
  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  const render = (
    status: "pending" | "processing" | "completed",
    overrides: Partial<typeof access> = {},
    dryRun = false,
  ) =>
    act(() =>
      root.render(
        <ConversionsAccessProvider access={{ ...access, ...overrides }}>
          <ImportStopButton
            cancelRequested={false}
            dryRun={dryRun}
            importId="9"
            status={status}
          />
        </ConversionsAccessProvider>,
      ),
    )

  test("an import that has not started stops at once, without a question", () => {
    render("pending")
    act(() => container.querySelector("button")?.click())
    expect(mocks.execute).toHaveBeenCalledWith({ id: "9" })
  })

  test("a running preview sends nothing, so it stops at once too", () => {
    render("processing", {}, true)
    act(() => container.querySelector("button")?.click())
    expect(mocks.execute).toHaveBeenCalledWith({ id: "9" })
  })

  test("a running import asks first and stops only on confirm", () => {
    render("processing")
    act(() => container.querySelector("button")?.click())
    expect(mocks.execute).not.toHaveBeenCalled()
    act(() =>
      container
        .querySelector<HTMLButtonElement>('[data-testid="confirm"]')
        ?.click(),
    )
    expect(mocks.execute).toHaveBeenCalledWith({ id: "9" })
  })

  test("an import that ended has nothing to stop", () => {
    render("completed")
    expect(container.querySelector("button")).toBeNull()
  })

  test("stopping is still allowed on an expired trial", () => {
    render("pending", { isExpired: true })
    expect(container.querySelector("button")?.disabled).toBe(false)
  })

  test("a member without the Conversions permission cannot stop it", () => {
    render("pending", { canSend: false })
    expect(container.querySelector("button")?.disabled).toBe(true)
  })
})
