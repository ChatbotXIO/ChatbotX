import type { AiPlatformProviderConfig } from "@chatbotx.io/business/ai-platform"
import { NextIntlClientProvider } from "next-intl"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import messages from "../messages/en.json"

vi.mock(
  "@/features/ai-platform/components/providers/model-pricing-table",
  () => ({
    ModelPricingTable: () => null,
  }),
)
vi.mock("@/features/ai-platform/components/providers/api-key-dialog", () => ({
  ApiKeyDialog: () => null,
}))
vi.mock(
  "@/features/ai-platform/components/providers/delete-key-dialog",
  () => ({
    DeleteKeyDialog: () => null,
  }),
)
vi.mock(
  "@/features/ai-platform/components/providers/switch-provider-dialog",
  () => ({
    SwitchProviderDialog: () => <button type="button">Make active</button>,
  }),
)

const mocks = vi.hoisted(() => ({
  execute: vi.fn(),
  refresh: vi.fn(),
  success: vi.fn(),
  error: vi.fn(),
  pending: false,
  callbacks: {} as {
    onSuccess?: () => void
    onError?: (result: { error: { serverError?: string } }) => void
  },
}))
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: mocks.refresh }),
}))
vi.mock("sonner", () => ({
  toast: { success: mocks.success, error: mocks.error },
}))
vi.mock("next-safe-action/hooks", () => ({
  useAction: (_action: unknown, callbacks: typeof mocks.callbacks) => {
    mocks.callbacks = callbacks
    return { execute: mocks.execute, isPending: mocks.pending }
  },
}))
vi.mock("@/features/ai-platform/actions/deactivate-provider.action", () => ({
  deactivateAiPlatformProviderAction: vi.fn(),
}))

const { ProviderDetail } = await import(
  "../src/features/ai-platform/components/providers/provider-detail"
)
const config: AiPlatformProviderConfig = {
  provider: "openai",
  hasKey: true,
  isActive: true,
  keyVersion: "a".repeat(64),
  modelsVersion: "b".repeat(64),
  models: [],
  disabledModels: [],
  defaultModels: {},
  entries: [],
  updatedAt: null,
}
let container: HTMLDivElement
let root: Root
beforeEach(() => {
  vi.clearAllMocks()
  mocks.pending = false
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})
function renderProvider(
  isActive = true,
  scopeKind: "platform" | "reseller" = "platform",
) {
  act(() =>
    root.render(
      <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
        <ProviderDetail
          config={{ ...config, isActive }}
          markupBps={3000}
          onIssuesChange={vi.fn()}
          runningProvider={isActive ? "openai" : undefined}
          scopeKind={scopeKind}
        />
      </NextIntlClientProvider>,
    ),
  )
}
const buttons = (label: string) =>
  Array.from(document.querySelectorAll<HTMLButtonElement>("button")).filter(
    (button) => button.textContent?.trim() === label,
  )

test.each([
  "platform",
  "reseller",
] as const)("an active %s provider offers Deactivate", (scope) => {
  renderProvider(true, scope)
  expect(buttons("Deactivate")).toHaveLength(1)
  expect(buttons("Make active")).toHaveLength(0)
})
test("an inactive provider offers activation instead", () => {
  renderProvider(false)
  expect(buttons("Deactivate")).toHaveLength(0)
  expect(buttons("Make active")).toHaveLength(1)
})

test("cancel preserves the provider; confirmation sends the displayed version", () => {
  renderProvider()
  act(() => buttons("Deactivate")[0]?.click())
  expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain(
    "key, models and prices will be kept",
  )
  expect(mocks.execute).not.toHaveBeenCalled()
  act(() => buttons("Cancel")[0]?.click())
  expect(mocks.execute).not.toHaveBeenCalled()
  act(() => buttons("Deactivate")[0]?.click())
  act(() => buttons("Deactivate").at(-1)?.click())
  expect(mocks.execute).toHaveBeenCalledExactlyOnceWith({
    provider: "openai",
    expectedVersion: config.keyVersion,
  })
})

test("a pending deactivation cannot be submitted twice", () => {
  renderProvider()
  act(() => buttons("Deactivate")[0]?.click())
  mocks.pending = true
  renderProvider()
  expect(buttons("Deactivate").at(-1)?.disabled).toBe(true)
  expect(buttons("Cancel")[0]?.disabled).toBe(true)
  act(() => buttons("Deactivate").at(-1)?.click())
  expect(mocks.execute).not.toHaveBeenCalled()
})

test("success refreshes the server configuration and failure stays in the dialog", () => {
  renderProvider()
  act(() => buttons("Deactivate")[0]?.click())
  act(() =>
    mocks.callbacks.onError?.({
      error: { serverError: "Configuration changed" },
    }),
  )
  expect(mocks.error).toHaveBeenCalledWith("Configuration changed")
  expect(mocks.refresh).not.toHaveBeenCalled()
  expect(document.querySelector('[role="alertdialog"]')).not.toBeNull()
  act(() => mocks.callbacks.onSuccess?.())
  expect(mocks.refresh).toHaveBeenCalledOnce()
  expect(mocks.success).toHaveBeenCalledWith("OpenAI updated successfully")
})
