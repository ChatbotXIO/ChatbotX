import type { TimeDisplayFormat } from "@chatbotx.io/database/partials"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import type { WorkspaceResource } from "@/features/workspaces/schema/resource"
import { UpdateWorkspaceAdvancedForm } from "@/features/workspaces/update-workspace-advanced-form"

const { executeMock, refreshMock, successMock } = vi.hoisted(() => ({
  executeMock: vi.fn(),
  refreshMock: vi.fn(),
  successMock: vi.fn(),
}))

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}))

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: refreshMock }),
}))

vi.mock("sonner", () => ({
  toast: { error: vi.fn(), success: successMock },
}))

vi.mock("@/features/flows/provider/flow-hook", () => ({
  useFlowSelectOptions: () => [],
}))

vi.mock("@/features/pipelines/lib/use-invalidate-pipelines", () => ({
  useInvalidatePipelines: () => vi.fn(),
}))

vi.mock("@/features/workspaces/actions/update-workspace-action", () => ({
  updateWorkspaceAdvancedAction: { bind: () => vi.fn() },
}))

// Real react-hook-form + the real zod resolver; only the server round-trip is
// replaced. A successful submit runs the component's own `onSuccess`.
vi.mock("@next-safe-action/adapter-react-hook-form/hooks", async () => {
  const { useForm } = await import("react-hook-form")
  return {
    useHookFormAction: (
      _action: unknown,
      resolver: never,
      options: {
        formProps: Record<string, unknown>
        actionProps: { onSuccess: () => void }
      },
    ) => {
      const form = useForm({ resolver, ...options.formProps })
      return {
        form,
        handleSubmitWithAction: form.handleSubmit((values) => {
          executeMock(values)
          options.actionProps.onSuccess()
        }),
      }
    },
  }
})

Object.assign(globalThis, {
  ResizeObserver: class {
    observe = vi.fn()
    unobserve = vi.fn()
    disconnect = vi.fn()
  },
})
Element.prototype.scrollIntoView ??= () => undefined
if (typeof globalThis.PointerEvent === "undefined") {
  class PointerEventPolyfill extends MouseEvent {}
  Object.assign(globalThis, { PointerEvent: PointerEventPolyfill })
}

const workspace = {
  id: "1",
  defaultReply: null,
  defaultReplyFrequency: "allTime",
  targetCountry: null,
  language: "en",
  timezone: "Etc/UTC",
  brandColor: "#112233",
  developmentMode: false,
  capiLimitedDataUse: false,
  timeDisplayFormat: "24-hour",
} as unknown as WorkspaceResource

describe("UpdateWorkspaceAdvancedForm time format", () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    vi.clearAllMocks()
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  const render = (timeDisplayFormat: TimeDisplayFormat = "24-hour") =>
    act(() => {
      root.render(
        <UpdateWorkspaceAdvancedForm
          workspace={{ ...workspace, timeDisplayFormat }}
        />,
      )
    })

  // The form also holds other comboboxes (default reply, country, language,
  // timezone); the time-format one is the trigger showing its option label.
  const trigger = () =>
    Array.from(
      container.querySelectorAll<HTMLElement>("button[role='combobox']"),
    ).find((el) => el.textContent?.includes("fields.timeDisplayFormat"))

  const openCombobox = async () => {
    await act(async () => {
      trigger()?.dispatchEvent(new MouseEvent("click", { bubbles: true }))
      await Promise.resolve()
    })
  }

  const option = (label: string) =>
    Array.from(
      document.querySelectorAll<HTMLElement>('[role="option"], [cmdk-item]'),
    ).find((el) => el.textContent?.includes(label))

  test("shows the stored value in the trigger", () => {
    render("12-hour")

    expect(trigger()?.textContent).toContain(
      "fields.timeDisplayFormat.options.12-hour",
    )
  })

  test("saving the 12-hour choice sends it and refreshes the router", async () => {
    render("24-hour")
    await openCombobox()

    await act(async () => {
      option("fields.timeDisplayFormat.options.12-hour")?.click()
      await Promise.resolve()
    })
    await act(async () => {
      container
        .querySelector("form")
        ?.dispatchEvent(
          new Event("submit", { bubbles: true, cancelable: true }),
        )
      await new Promise((resolve) => setTimeout(resolve, 0))
    })

    expect(executeMock).toHaveBeenCalledWith(
      expect.objectContaining({ timeDisplayFormat: "12-hour" }),
    )
    expect(refreshMock).toHaveBeenCalledTimes(1)
    expect(successMock).toHaveBeenCalledTimes(1)
  })
})
