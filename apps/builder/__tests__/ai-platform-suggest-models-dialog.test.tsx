import { platformAiSuggestedModels } from "@chatbotx.io/ai/models"
import { NextIntlClientProvider } from "next-intl"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import messages from "../messages/en.json"

if (typeof globalThis.PointerEvent === "undefined") {
  Object.assign(globalThis, { PointerEvent: MouseEvent })
}
const mocks = vi.hoisted(() => ({ execute: vi.fn() }))
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }))
vi.mock("next-safe-action/hooks", () => ({
  useAction: () => ({ execute: mocks.execute, isPending: false }),
}))
vi.mock("@/features/ai-platform/actions/add-suggested-models.action", () => ({
  addAiPlatformSuggestedModelsAction: vi.fn(),
}))
const { SuggestModelsDialog } = await import(
  "../src/features/ai-platform/components/providers/suggest-models-dialog"
)
let container: HTMLDivElement
let root: Root
const existing = platformAiSuggestedModels.openai[0]
if (!existing) {
  throw new Error("Expected an OpenAI suggestion")
}
const button = (label: string) => {
  const found = Array.from(
    document.querySelectorAll<HTMLButtonElement>("button"),
  ).find((element) => element.textContent?.includes(label))
  if (!found) {
    throw new Error(`Missing button: ${label}`)
  }
  return found
}
beforeEach(() => {
  vi.clearAllMocks()
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
  act(() =>
    root.render(
      <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
        <SuggestModelsDialog
          disabled={false}
          entries={[
            {
              ...existing,
              provider: "openai",
              position: 0,
              retiresAt: null,
              suggestedDefaultFor: [],
            },
          ]}
          provider="openai"
          scopeKind="platform"
        />
      </NextIntlClientProvider>,
    ),
  )
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})
test("already-added models are locked and adding sends only new ids in suggestion order", () => {
  act(() => button("Suggest models").click())
  const checkboxes = Array.from(
    document.querySelectorAll<HTMLElement>('[role="checkbox"]'),
  )
  expect(checkboxes[1]?.getAttribute("aria-disabled")).toBe("true")
  act(() => button("Add ").click())
  expect(mocks.execute).toHaveBeenCalledWith({
    provider: "openai",
    models: platformAiSuggestedModels.openai.slice(1).map(({ model }) => model),
  })
})
test("the header checkbox clears the selection and prevents an empty add", () => {
  act(() => button("Suggest models").click())
  const header = document.querySelector<HTMLElement>('[role="checkbox"]')
  act(() => header?.click())
  expect(button("Add ").disabled).toBe(true)
  expect(mocks.execute).not.toHaveBeenCalled()
})
