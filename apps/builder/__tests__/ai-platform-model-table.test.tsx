import type { PlatformAiCatalogEntry } from "@chatbotx.io/business/ai-platform/client"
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
vi.mock("@/features/ai-platform/actions/save-models.action", () => ({
  saveAiPlatformModelsAction: vi.fn(),
}))
vi.mock(
  "@/features/ai-platform/components/providers/price-suggestions-dialog",
  () => ({ PriceSuggestionsDialog: () => null }),
)
vi.mock(
  "@/features/ai-platform/components/providers/suggest-models-dialog",
  () => ({
    SuggestModelsDialog: ({ disabled }: { disabled: boolean }) => (
      <button data-testid="suggest-models" disabled={disabled} type="button" />
    ),
  }),
)
vi.mock("@/features/ai-platform/components/providers/add-model-dialog", () => ({
  AddModelDialog: ({ disabled }: { disabled: boolean }) => (
    <button data-testid="add-model" disabled={disabled} type="button" />
  ),
}))
const { ModelPricingTable } = await import(
  "../src/features/ai-platform/components/providers/model-pricing-table"
)

const entry = (
  model: string,
  position: number,
  extra: Partial<PlatformAiCatalogEntry> = {},
): PlatformAiCatalogEntry => ({
  provider: "openai",
  model,
  name: model,
  providerModel: model,
  capabilities: ["chat"],
  suggestedDefaultFor: [],
  position,
  retiresAt: null,
  ...extra,
})

const tokenPrice = {
  type: "token" as const,
  inputMicroUsdPer1M: 4_000_000,
  outputMicroUsdPer1M: 20_000_000,
}

let root: Root
let container: HTMLDivElement

const render = (
  props: Partial<{
    entries: PlatformAiCatalogEntry[]
    savedModels: React.ComponentProps<typeof ModelPricingTable>["savedModels"]
    savedDefaults: Record<string, string>
    savedDisabledModels: { model: string; pricing: typeof tokenPrice }[]
    pendingDisabledModels: string[]
  }> = {},
) => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
  act(() =>
    root.render(
      <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
        <ModelPricingTable
          entries={
            props.entries ?? [entry("model-one", 0), entry("model-two", 1)]
          }
          expectedVersion="version"
          isActive={false}
          markupBps={3000}
          pendingDisabledModels={props.pendingDisabledModels}
          provider="openai"
          savedDefaults={props.savedDefaults ?? { chat: "model-one" }}
          savedDisabledModels={props.savedDisabledModels ?? []}
          savedModels={
            props.savedModels ?? [{ model: "model-one", pricing: tokenPrice }]
          }
          scopeKind="platform"
        />
      </NextIntlClientProvider>,
    ),
  )
}
beforeEach(() => {
  mocks.execute.mockClear()
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const buttonByText = (text: string) =>
  Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
    (element) => element.textContent === text,
  )

const save = () => act(() => buttonByText("Save models")?.click())

const editInput = (label: string, value: string) => {
  const input = container.querySelector<HTMLInputElement>(
    `[aria-label="${label}"]`,
  )
  if (!input) {
    throw new Error(`Missing input: ${label}`)
  }
  act(() => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )?.set?.call(input, value)
    input.dispatchEvent(new Event("input", { bubbles: true }))
  })
}

test("shows separate USD sell prices and an example with the same credits as runtime billing", () => {
  render()
  const row = container
    .querySelector('[aria-label="Model name: model-one"]')
    ?.closest("tr")
  expect(row?.textContent).toContain("$5.20")
  expect(row?.textContent).toContain("$26.00")
  expect(row?.textContent).toContain("1,000 input tokens: $0.0052")
  expect(row?.textContent).toContain("200 output tokens: $0.0052")
  expect(row?.textContent).toContain("Total $0.0104 → 10.4 credits")
  expect(row?.textContent).not.toContain("1M tokens")
  expect(container.textContent).not.toContain("Provider cost (USD)")
})

test("saves name and provider key as edits, requiring a fresh price but keeping id and default", () => {
  render()
  editInput("Model name: model-one", "New name")
  editInput("Model key: model-one", "provider-new-key")
  save()
  expect(mocks.execute).not.toHaveBeenCalled()
  editInput("New name · Input / 1M", "4")
  editInput("New name · Output / 1M", "20")
  save()
  expect(mocks.execute).toHaveBeenCalledWith(
    expect.objectContaining({
      edits: [
        {
          model: "model-one",
          name: "New name",
          providerModel: "provider-new-key",
        },
      ],
      order: ["model-one", "model-two"],
      removedModels: [],
      defaultModels: { chat: "model-one" },
      models: [{ model: "model-one", pricing: tokenPrice }],
    }),
  )
})

test("per-call sales quotes match the rounded credit debit", () => {
  render({
    savedModels: [
      { model: "model-one", pricing: { type: "perCall", microUsdPerCall: 1 } },
    ],
  })
  expect(container.textContent).toContain("0.002")
  expect(container.textContent).toContain("$0.000002")
})

test("saves editable identity even for a disabled model without a price", () => {
  render()
  editInput("Model name: model-two", "Future model")
  editInput("Model key: model-two", "future-model-key")
  save()
  expect(mocks.execute).toHaveBeenCalledWith(
    expect.objectContaining({
      edits: [
        {
          model: "model-two",
          name: "Future model",
          providerModel: "future-model-key",
        },
      ],
      disabledModels: [],
    }),
  )
})

test("moving a model changes the saved order", () => {
  render()
  act(() =>
    container
      .querySelector<HTMLButtonElement>('[aria-label="Move model-two up"]')
      ?.click(),
  )
  save()
  expect(mocks.execute).toHaveBeenCalledWith(
    expect.objectContaining({ order: ["model-two", "model-one"], edits: [] }),
  )
})

test("the first and last model of a group cannot move past the ends", () => {
  render()
  expect(
    container.querySelector<HTMLButtonElement>(
      '[aria-label="Move model-one up"]',
    )?.disabled,
  ).toBe(true)
  expect(
    container.querySelector<HTMLButtonElement>(
      '[aria-label="Move model-two down"]',
    )?.disabled,
  ).toBe(true)
})

const confirmRemove = (model: string) => {
  act(() =>
    container
      .querySelector<HTMLButtonElement>(`[aria-label="Remove ${model}?"]`)
      ?.click(),
  )
  const confirm = Array.from(
    document.querySelectorAll<HTMLButtonElement>('[role="alertdialog"] button'),
  ).find((element) => element.textContent === "Remove")
  expect(confirm).toBeDefined()
  act(() => confirm?.click())
}

test("a disabled model without a saved default can be removed", () => {
  render({ savedModels: [], savedDefaults: {} })
  confirmRemove("model-one")
  expect(
    container.querySelector('[aria-label="Restore model-one"]'),
  ).not.toBeNull()
  save()
  expect(mocks.execute).toHaveBeenCalledWith(
    expect.objectContaining({
      removedModels: ["model-one"],
      order: ["model-two"],
      models: [],
      disabledModels: [],
      defaultModels: {},
    }),
  )
})

test("a pending removal can be restored without enabling the model", () => {
  render({ savedModels: [], savedDefaults: {} })
  confirmRemove("model-one")
  act(() =>
    container
      .querySelector<HTMLButtonElement>('[aria-label="Restore model-one"]')
      ?.click(),
  )
  expect(
    container
      .querySelector('[role="switch"][aria-label="model-one"]')
      ?.getAttribute("aria-checked"),
  ).toBe("false")
  save()
  expect(mocks.execute).not.toHaveBeenCalled()
})

const switchOn = (model: string) =>
  act(() =>
    container
      .querySelector<HTMLButtonElement>(
        `[role="switch"][aria-label="${model}"]`,
      )
      ?.click(),
  )

test("the first model switched on becomes the default of the capability it was suggested for", () => {
  render({
    entries: [entry("model-two", 0, { suggestedDefaultFor: ["chat"] })],
    savedModels: [],
    savedDefaults: {},
  })
  switchOn("model-two")
  editInput("model-two · Input / 1M", "4")
  editInput("model-two · Output / 1M", "20")
  save()
  expect(mocks.execute).toHaveBeenCalledWith(
    expect.objectContaining({
      models: [{ model: "model-two", pricing: tokenPrice }],
      defaultModels: { chat: "model-two" },
    }),
  )
})

test("a model suggested as default does not take over a capability another model already serves", () => {
  render({
    entries: [
      entry("model-one", 0),
      entry("model-two", 1, { suggestedDefaultFor: ["chat"] }),
    ],
  })
  switchOn("model-two")
  editInput("model-two · Input / 1M", "4")
  editInput("model-two · Output / 1M", "20")
  save()
  expect(mocks.execute).toHaveBeenCalledWith(
    expect.objectContaining({ defaultModels: { chat: "model-one" } }),
  )
})

test("an empty list asks the admin to add models", () => {
  render({ entries: [], savedModels: [], savedDefaults: {} })
  expect(container.textContent).toContain("No models yet")
})

test("an enabled model must be switched off and saved before deletion", () => {
  render()
  const remove = container.querySelector<HTMLButtonElement>(
    '[aria-label="Remove model-one?"]',
  )
  expect(remove?.disabled).toBe(true)
  const toggle = container.querySelector<HTMLButtonElement>('[role="switch"]')
  act(() => toggle?.click())
  expect(remove?.disabled).toBe(true)
})

test("a retired model offers Save for its automatic OFF state before deletion", () => {
  render({
    entries: [entry("model-one", 0, { retiresAt: "2020-01-01" })],
    savedModels: [],
    savedDisabledModels: [{ model: "model-one", pricing: tokenPrice }],
    savedDefaults: {},
    pendingDisabledModels: ["model-one"],
  })
  expect(
    container.querySelector<HTMLButtonElement>(
      '[aria-label="Remove model-one?"]',
    )?.disabled,
  ).toBe(true)
  expect(
    container.querySelector<HTMLButtonElement>('[data-testid="add-model"]')
      ?.disabled,
  ).toBe(false)
  expect(
    container.querySelector<HTMLButtonElement>('[data-testid="suggest-models"]')
      ?.disabled,
  ).toBe(false)
  save()
  expect(mocks.execute).toHaveBeenCalledWith(
    expect.objectContaining({
      models: [],
      defaultModels: {},
      removedModels: [],
      disabledModels: [{ model: "model-one", pricing: tokenPrice }],
    }),
  )
})

test("a disabled transcription model retains the per-minute draft on save", () => {
  render({
    entries: [
      entry("model-one", 0),
      entry("gpt-transcribe", 1, { capabilities: ["speechToText"] }),
    ],
  })
  editInput("gpt-transcribe · USD / min", "0.0045")
  expect(container.textContent).toContain("5.85 credits")
  save()
  expect(mocks.execute).toHaveBeenCalledWith(
    expect.objectContaining({
      disabledModels: [
        {
          model: "gpt-transcribe",
          pricing: { type: "perMinute", microUsdPerMinute: 4500 },
        },
      ],
    }),
  )
})
