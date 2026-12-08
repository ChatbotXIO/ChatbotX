// @vitest-environment jsdom

import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { makeConversionsAccess } from "./helpers/conversions-access"

type Options = {
  onSuccess: () => Promise<void>
  onError: () => void
}

const mocks = vi.hoisted(() => ({
  options: null as Options | null,
  execute: vi.fn(),
  bind: vi.fn(),
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
  invalidate: vi.fn().mockResolvedValue(undefined),
  settings: {
    value: {
      isError: false,
      isPending: false,
      data: { orderEventDedup: "oncePerOrder" },
      refetch: vi.fn(),
    } as Record<string, unknown>,
  },
}))

vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }))
vi.mock("sonner", () => ({
  toast: { success: mocks.toastSuccess, error: mocks.toastError },
}))
vi.mock("next-safe-action/hooks", () => ({
  useAction: (_action: unknown, options: Options) => {
    mocks.options = options
    return { execute: mocks.execute, isPending: false }
  },
}))
vi.mock("@/hooks/routing", () => ({ useWorkspaceId: () => "ws-1" }))
vi.mock("@/features/conversions/actions/settings", () => ({
  updateConversionSettingsAction: { bind: mocks.bind },
}))
vi.mock("@/features/conversions/hooks/use-conversions", () => ({
  useInvalidateSettings: () => mocks.invalidate,
}))
vi.mock("@/features/conversions/hooks/use-sources", () => ({
  useConversionSettings: () => mocks.settings.value,
}))

const { ConversionSettingsSection } = await import(
  "@/features/conversions/components/conversion-settings-section"
)
const { ConversionsAccessProvider } = await import(
  "@/features/conversions/components/conversions-access-provider"
)

const access = makeConversionsAccess()

describe("the order de-dup setting", () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
    vi.clearAllMocks()
    mocks.bind.mockReturnValue("bound")
    mocks.invalidate.mockResolvedValue(undefined)
    mocks.settings.value = {
      isError: false,
      isPending: false,
      data: { orderEventDedup: "oncePerOrder" },
      refetch: vi.fn(),
    }
  })
  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  const render = (overrides: Partial<typeof access> = {}) =>
    act(() =>
      root.render(
        <ConversionsAccessProvider access={{ ...access, ...overrides }}>
          <ConversionSettingsSection />
        </ConversionsAccessProvider>,
      ),
    )
  const radio = (value: string) =>
    container.querySelector<HTMLInputElement>(`input[value="${value}"]`)

  test("the current choice is selected and picking the other saves it at once", () => {
    render()
    expect(radio("oncePerOrder")?.checked).toBe(true)

    act(() => radio("perSource")?.click())

    expect(mocks.execute).toHaveBeenCalledWith({ orderEventDedup: "perSource" })
    expect(radio("perSource")?.checked).toBe(true)
  })

  test("a saved choice refreshes only the setting and says so", async () => {
    render()
    act(() => radio("perSource")?.click())

    await act(async () => {
      await mocks.options?.onSuccess()
    })

    expect(mocks.invalidate).toHaveBeenCalledTimes(1)
    expect(mocks.toastSuccess).toHaveBeenCalledWith(
      "conversions.settings.saved",
    )
  })

  test("a refused choice goes back to the saved one and the member is told", () => {
    render()
    act(() => radio("perSource")?.click())

    act(() => mocks.options?.onError())

    expect(radio("oncePerOrder")?.checked).toBe(true)
    expect(mocks.toastError).toHaveBeenCalledWith(
      "conversions.error.actionFailed",
    )
  })

  test("a member without the permission, or on an expired trial, cannot change it", () => {
    render({ canSend: false })
    expect(container.querySelector("fieldset")?.disabled).toBe(true)

    render({ isExpired: true })
    expect(container.querySelector("fieldset")?.disabled).toBe(true)
  })

  test("a failed read shows a retry, not a choice", () => {
    mocks.settings.value = { ...mocks.settings.value, isError: true }
    render()

    expect(container.querySelector("input")).toBeNull()
  })
})
