import { NextIntlClientProvider } from "next-intl"
import { act } from "react"
import { createRoot } from "react-dom/client"
import { FormProvider, useForm } from "react-hook-form"
import { expect, test, vi } from "vitest"
import {
  AiAgentPlatformModelField,
  buildAgentPlatformModels,
} from "@/features/ai-agents/components/ai-platform-model-field"
import { AiPlatformModelSelect } from "@/features/ai-platform/components/ai-platform-model-select"
import type { AiPlatformStatusResource } from "@/features/ai-platform/schema/public"
import { AiPlatformStepModel } from "@/features/flows/react-flow/steps/ai-generate-text/components/ai-platform-step-model"
import messages from "../messages/en.json"

vi.mock("@/features/ai-platform/hooks/use-ai-platform-status", () => ({
  useAiPlatformStatus: () => ({ data: status }),
}))

const status: AiPlatformStatusResource = {
  enabled: true,
  autoReply: false,
  free: false,
  available: true,
  defaultModels: { chat: "mini", imageGenerate: "image" },
  models: [
    {
      model: "mini",
      name: "GPT-5.4 Mini",
      capabilities: ["chat"],
      creditPrice: { type: "token", inputPer1M: 900, outputPer1M: 5400 },
    },
    {
      model: "full",
      name: "GPT-5.4",
      capabilities: ["chat"],
      creditPrice: { type: "token", inputPer1M: 3000, outputPer1M: 18_000 },
    },
    {
      model: "image",
      providerModel: "image-v2",
      capabilities: ["imageGenerate"],
      creditPrice: { type: "perCall", perCall: 50 },
    },
  ],
  credits: { limit: 100, used: 0, remaining: 100 },
}

test("adds a chat default automatically and preserves a saved model even when disabled", () => {
  const saved = { kind: "aiPlatform", model: "full" } as const
  const disabled = { ...status, enabled: false }
  expect(buildAgentPlatformModels(status)).toEqual([
    { kind: "aiPlatform", model: "" },
  ])
  expect(buildAgentPlatformModels(disabled)).toEqual([])
  expect(buildAgentPlatformModels({ ...status, defaultModels: {} })).toEqual([])
  expect(buildAgentPlatformModels(disabled, [saved])).toEqual([saved])
  expect(buildAgentPlatformModels(status, [saved])).toEqual([saved])
})

test("the flow picker and node show the effective model name for each capability", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
  const container = document.createElement("div")
  document.body.append(container)
  const root = createRoot(container)
  function StepForm() {
    const form = useForm({ defaultValues: { model: "" } })
    return (
      <FormProvider {...form}>
        <AiPlatformModelSelect capability="chat" name="model" />
        <AiPlatformStepModel capability="chat" model={form.watch("model")} />
        <AiPlatformStepModel capability="imageGenerate" />
      </FormProvider>
    )
  }
  try {
    await act(async () =>
      root.render(
        <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
          <StepForm />
        </NextIntlClientProvider>,
      ),
    )
    const trigger = container.querySelector<HTMLButtonElement>(
      'button[role="combobox"]',
    )
    expect(trigger?.textContent?.trim()).toBe("GPT-5.4 Mini")
    expect(container.querySelector('[title="GPT-5.4 Mini"]')).toBeTruthy()
    expect(container.querySelector('[title="image-v2"]')).toBeTruthy()
    expect(container.textContent).not.toContain("credits")
    await act(async () => trigger?.click())
    const options = Array.from(
      document.querySelectorAll<HTMLElement>('[role="option"]'),
    )
    expect(options.map((item) => item.textContent?.trim())).toEqual([
      "GPT-5.4 Mini",
      "GPT-5.4",
    ])
    await act(async () => options[1]?.click())
    expect(trigger?.textContent?.trim()).toBe("GPT-5.4")
    expect(container.querySelector('[title="GPT-5.4"]')).toBeTruthy()
  } finally {
    act(() => root.unmount())
    container.remove()
    vi.unstubAllGlobals()
  }
})

test("the agent dropdown shows chat names only and stores the selected model id", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
  const container = document.createElement("div")
  document.body.append(container)
  const root = createRoot(container)
  const submit = vi.fn()
  function AgentForm() {
    const form = useForm({
      defaultValues: { models: buildAgentPlatformModels(status) },
    })
    return (
      <FormProvider {...form}>
        <form onSubmit={form.handleSubmit(submit)}>
          <AiAgentPlatformModelField name="models.0.model" status={status} />
        </form>
      </FormProvider>
    )
  }
  try {
    await act(async () =>
      root.render(
        <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
          <AgentForm />
        </NextIntlClientProvider>,
      ),
    )
    expect(container.querySelector('[role="switch"]')).toBeNull()
    expect(container.textContent).toContain("AI Platform Model")
    const trigger = container.querySelector<HTMLButtonElement>(
      '[data-slot="select-trigger"]',
    )
    expect(trigger?.textContent?.trim()).toBe("GPT-5.4 Mini")
    await act(async () => trigger?.click())
    const options = Array.from(
      document.querySelectorAll<HTMLElement>('[role="option"]'),
    )
    expect(options.map((item) => item.textContent?.trim())).toEqual([
      "GPT-5.4 Mini",
      "GPT-5.4",
    ])
    await act(() => {
      options[1]?.dispatchEvent(
        new MouseEvent("pointerdown", { bubbles: true }),
      )
      options[1]?.click()
    })
    expect(trigger?.textContent?.trim()).toBe("GPT-5.4")
    await act(async () => container.querySelector("form")?.requestSubmit())
    expect(submit.mock.calls[0]?.[0]).toEqual({
      models: [{ kind: "aiPlatform", model: "full" }],
    })
  } finally {
    act(() => root.unmount())
    container.remove()
    vi.unstubAllGlobals()
  }
})
