import type { PlatformAiPriceSuggestions } from "@chatbotx.io/business/ai-platform/client"
import { NextIntlClientProvider } from "next-intl"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import messages from "../messages/en.json"

// Base UI redispatches a PointerEvent on checkbox clicks; jsdom omits it.
if (typeof globalThis.PointerEvent === "undefined") {
  Object.assign(globalThis, { PointerEvent: MouseEvent })
}

const mocks = vi.hoisted(() => ({
  execute: vi.fn(),
  callbacks: {} as {
    onSuccess: (result: { data: PlatformAiPriceSuggestions }) => void
    onError: (result: { error: { serverError: string } }) => void
  },
}))
vi.mock("@/features/ai-platform/actions/suggest-prices.action", () => ({
  suggestAiPlatformPricesAction: vi.fn(),
}))
vi.mock("next-safe-action/hooks", () => ({
  useAction: (_action: unknown, callbacks: typeof mocks.callbacks) => {
    mocks.callbacks = callbacks
    return { execute: mocks.execute, isPending: false }
  },
}))

const { PriceSuggestionsDialog } = await import(
  "../src/features/ai-platform/components/providers/price-suggestions-dialog"
)
const result: PlatformAiPriceSuggestions = {
  sourceUrl: "https://models.dev/api.json?type=all",
  sourceName: "models.dev",
  providerPricingUrl: "https://openai.com/api/pricing/",
  fetchedAt: "2026-12-19T10:00:00Z",
  models: ["blank", "custom"].map((model) => ({
    model,
    tiered: false,
    pricing: {
      type: "token",
      inputMicroUsdPer1M: 1_000_000,
      outputMicroUsdPer1M: 2_000_000,
    },
  })),
}

describe("provider price review dialog", () => {
  let container: HTMLDivElement
  let root: Root
  const onApply = vi.fn()
  const onError = vi.fn()

  const button = (label: string) => {
    const found = Array.from(
      document.querySelectorAll<HTMLButtonElement>("button"),
    ).find((element) => element.textContent?.includes(label))
    if (!found) {
      throw new Error(`Button not found: ${label}`)
    }
    return found
  }
  const open = () => act(() => button("Get provider prices").click())
  const succeed = () => act(() => mocks.callbacks.onSuccess({ data: result }))

  beforeEach(() => {
    vi.clearAllMocks()
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
    act(() =>
      root.render(
        <NextIntlClientProvider
          locale="en"
          messages={messages}
          onError={onError}
          timeZone="UTC"
        >
          <PriceSuggestionsDialog
            onApply={onApply}
            provider="openai"
            rows={[
              {
                model: "blank",
                label: "Blank model",
                embedding: false,
                type: "token",
                input: "",
                output: "",
                perCall: "",
              },
              {
                model: "custom",
                label: "Custom model",
                providerModel: "vendor-model-id",
                embedding: false,
                type: "token",
                input: "9",
                output: "10",
                perCall: "",
              },
              {
                model: "image",
                label: "Image model",
                embedding: false,
                type: "perCall",
                input: "",
                output: "",
                perCall: "0.05",
              },
            ]}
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

  test("retrieval previews prices and their source without applying, then applies only selected rows", () => {
    open()
    expect(mocks.execute).toHaveBeenCalledWith({
      provider: "openai",
      modelOverrides: { custom: { key: "vendor-model-id" } },
    })
    succeed()
    expect(
      document.querySelector('a[href="https://models.dev/api.json?type=all"]'),
    ).not.toBeNull()
    expect(
      document.querySelector('a[href="https://openai.com/api/pricing/"]'),
    ).not.toBeNull()
    expect(onApply).not.toHaveBeenCalled()
    expect(
      document
        .querySelector('[aria-label="Apply price for Blank model"]')
        ?.getAttribute("aria-checked"),
    ).toBe("true")
    expect(
      document
        .querySelector('[aria-label="Apply price for Custom model"]')
        ?.getAttribute("aria-checked"),
    ).toBe("false")
    act(() => button("Apply (1)").click())
    expect(onApply).toHaveBeenCalledWith(expect.any(Array), new Set(["blank"]))
    expect(onError).not.toHaveBeenCalled()
  })

  test("cancel leaves the draft unchanged", () => {
    open()
    succeed()
    act(() => button("Cancel").click())
    expect(onApply).not.toHaveBeenCalled()
  })

  test("shows official source and native audio rates rather than claiming price data is missing", () => {
    open()
    act(() =>
      mocks.callbacks.onSuccess({
        data: {
          ...result,
          sourceName: "OpenAI",
          sourceUrl: "https://developers.openai.com/api/docs/pricing",
          models: [
            {
              model: "custom",
              pricing: null,
              tiered: false,
              referenceRates: [{ kind: "perMinute", microUsd: 6000 }],
            },
          ],
        },
      }),
    )
    const customRow = Array.from(document.querySelectorAll("tr")).find(
      (element) => element.textContent?.includes("Custom model"),
    )
    expect(customRow?.textContent).toContain("$0.006 / minute")
    expect(
      Array.from(customRow?.querySelectorAll("button") ?? []).some(
        (element) =>
          element.getAttribute("aria-label") ===
          messages.aiPlatform.priceSuggestions.manualHint,
      ),
    ).toBe(true)
    expect(customRow?.textContent).not.toContain("No compatible price data")
    expect(document.body.textContent).toContain("Source: OpenAI")
    expect(button("Apply (0)").disabled).toBe(true)
    expect(onApply).not.toHaveBeenCalled()
    expect(onError).not.toHaveBeenCalled()
  })

  test("failure shows a retry action without applying anything", () => {
    open()
    act(() =>
      mocks.callbacks.onError({
        error: { serverError: "Price lookup failed" },
      }),
    )
    expect(document.body.textContent).toContain("Price lookup failed")
    expect(button("Apply (0)").disabled).toBe(true)
    const retry = Array.from(
      document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button'),
    ).find((element) => element.textContent === "Get provider prices")
    if (!retry) {
      throw new Error("Retry button not found")
    }
    act(() => retry.click())
    expect(mocks.execute).toHaveBeenCalledTimes(2)
    succeed()
    expect(document.body.textContent).not.toContain("Price lookup failed")
    expect(onApply).not.toHaveBeenCalled()
  })

  test("select all includes changed prices, supports partial selection and clears all", () => {
    open()
    succeed()
    const selectAll = document.querySelector<HTMLElement>(
      '[aria-label="Select all"]',
    )
    if (!selectAll) {
      throw new Error("Select-all checkbox not found")
    }
    expect(selectAll.getAttribute("aria-checked")).toBe("mixed")
    act(() => selectAll.click())
    expect(selectAll.getAttribute("aria-checked")).toBe("true")
    expect(button("Apply (2)").disabled).toBe(false)
    const rowCheckbox = document.querySelector<HTMLElement>(
      '[aria-label="Apply price for Custom model"]',
    )
    act(() => rowCheckbox?.click())
    expect(selectAll.getAttribute("aria-checked")).toBe("mixed")
    act(() => selectAll.click())
    expect(selectAll.getAttribute("aria-checked")).toBe("true")
    act(() => selectAll.click())
    expect(selectAll.getAttribute("aria-checked")).toBe("false")
    expect(button("Apply (0)").disabled).toBe(true)
    act(() => selectAll.click())
    act(() => button("Apply (2)").click())
    expect(onApply).toHaveBeenCalledWith(
      expect.any(Array),
      new Set(["blank", "custom"]),
    )
  })

  test("select all includes tiered prices after an explicit click and skips unchanged prices", () => {
    open()
    act(() =>
      mocks.callbacks.onSuccess({
        data: {
          ...result,
          models: [
            { ...result.models[0], tiered: true },
            {
              model: "custom",
              tiered: false,
              pricing: {
                type: "token",
                inputMicroUsdPer1M: 9_000_000,
                outputMicroUsdPer1M: 10_000_000,
              },
            },
          ],
        },
      }),
    )
    expect(button("Apply (0)").disabled).toBe(true)
    act(() =>
      document.querySelector<HTMLElement>('[aria-label="Select all"]')?.click(),
    )
    act(() => button("Apply (1)").click())
    expect(onApply).toHaveBeenCalledWith(expect.any(Array), new Set(["blank"]))
  })

  test("changing an existing image call rate to tokens needs an explicit selection", () => {
    open()
    act(() =>
      mocks.callbacks.onSuccess({
        data: {
          ...result,
          models: [
            ...result.models,
            {
              model: "image",
              pricing: {
                type: "token",
                inputMicroUsdPer1M: 8_000_000,
                outputMicroUsdPer1M: 30_000_000,
              },
              tiered: false,
              referenceRates: [
                { kind: "imageInput", microUsd: 8_000_000 },
                { kind: "textInput", microUsd: 5_000_000 },
              ],
            },
          ],
        },
      }),
    )
    const imageCheckbox = document.querySelector<HTMLElement>(
      '[aria-label="Apply price for Image model"]',
    )
    expect(imageCheckbox?.getAttribute("aria-disabled")).not.toBe("true")
    expect(imageCheckbox?.getAttribute("aria-checked")).toBe("false")
    act(() =>
      document.querySelector<HTMLElement>('[aria-label="Select all"]')?.click(),
    )
    expect(imageCheckbox?.getAttribute("aria-checked")).toBe("false")
    act(() => imageCheckbox?.click())
    act(() => button("Apply (3)").click())
    expect(onApply).toHaveBeenCalledWith(
      expect.arrayContaining([
        expect.objectContaining({
          model: "image",
          pricing: {
            type: "token",
            inputMicroUsdPer1M: 8_000_000,
            outputMicroUsdPer1M: 30_000_000,
          },
        }),
      ]),
      new Set(["blank", "custom", "image"]),
    )
  })

  test("select all accepts a missing GPT Transcribe minute rate", () => {
    open()
    act(() =>
      mocks.callbacks.onSuccess({
        data: {
          ...result,
          models: [
            {
              model: "blank",
              pricing: { type: "perMinute", microUsdPerMinute: 4500 },
              tiered: false,
            },
          ],
        },
      }),
    )
    expect(document.body.textContent).toContain("$0.0045 / min")
    act(() =>
      document.querySelector<HTMLElement>('[aria-label="Select all"]')?.click(),
    )
    act(() => button("Apply (1)").click())
    expect(onApply).toHaveBeenCalledWith(expect.any(Array), new Set(["blank"]))
  })
  test("select all skips unavailable prices", () => {
    open()
    act(() =>
      mocks.callbacks.onSuccess({
        data: { ...result, models: [result.models[1]] },
      }),
    )
    act(() =>
      document.querySelector<HTMLElement>('[aria-label="Select all"]')?.click(),
    )
    act(() => button("Apply (1)").click())
    expect(onApply).toHaveBeenCalledWith(expect.any(Array), new Set(["custom"]))
  })
})
