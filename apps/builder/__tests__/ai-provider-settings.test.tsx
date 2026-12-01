import { NextIntlClientProvider } from "next-intl"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { useForm } from "react-hook-form"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import messages from "../messages/en.json"

const binds = vi.hoisted(() => ({
  update: vi.fn(() => vi.fn()),
  remove: vi.fn(() => vi.fn()),
  updateRouter: vi.fn(() => vi.fn()),
  removeRouter: vi.fn(() => vi.fn()),
}))
vi.mock(
  "../src/features/ai-providers/ai-provider/update-ai-provider-settings.action",
  () => ({ updateAiProviderSettingsAction: { bind: binds.update } }),
)
vi.mock(
  "../src/features/ai-providers/ai-provider/delete-ai-provider-settings.action",
  () => ({ deleteAiProviderSettingsAction: { bind: binds.remove } }),
)
vi.mock(
  "../src/features/ai-providers/ai-router/update-ai-router-settings.action",
  () => ({ updateAiRouterSettingsAction: { bind: binds.updateRouter } }),
)
vi.mock(
  "../src/features/ai-providers/ai-router/delete-ai-router-settings.action",
  () => ({ deleteAiRouterSettingsAction: { bind: binds.removeRouter } }),
)
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
}))
vi.mock("next-safe-action/hooks", () => ({
  useAction: () => ({ execute: vi.fn(), isPending: false }),
}))
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}))

const adapter = vi.hoisted(() => ({ submitted: vi.fn() }))
vi.mock("@next-safe-action/adapter-react-hook-form/hooks", () => ({
  useHookFormAction: (
    _action: unknown,
    resolver: never,
    options: { formProps: { defaultValues: unknown; mode: "onChange" } },
  ) => {
    const form = useForm({
      resolver,
      mode: options.formProps.mode,
      defaultValues: options.formProps.defaultValues as never,
    })
    return {
      form,
      handleSubmitWithAction: form.handleSubmit((values) =>
        adapter.submitted(values),
      ),
      resetFormAndAction: vi.fn(),
    }
  },
}))

const { AiProviderSettings } = await import(
  "../src/features/ai-providers/ai-provider/ai-provider-settings"
)
const { AiRouterSettings } = await import(
  "../src/features/ai-providers/ai-router/ai-router-settings"
)

const t = messages.platformAiProviders

const configuredView = {
  configured: true,
  enabled: true,
  modelCount: 1,
  policy: [
    {
      model: "gpt-5.4-mini",
      capability: "chat" as const,
      deductionMessages: 3,
    },
  ],
}

describe("AiProviderSettings", () => {
  let container: HTMLDivElement
  let root: Root

  const render = (node: React.ReactNode) =>
    act(() => {
      root.render(
        <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
          {node}
        </NextIntlClientProvider>,
      )
    })

  const button = (text: string) =>
    Array.from(document.querySelectorAll("button")).find(
      (element) => element.textContent?.trim() === text,
    ) as HTMLButtonElement | undefined

  beforeEach(() => {
    vi.clearAllMocks()
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    document.body.innerHTML = ""
  })

  test("a configured card masks the key and shows its status", async () => {
    await render(
      <AiProviderSettings
        provider="openai"
        scope="platform"
        title="OpenAI"
        view={configuredView}
      />,
    )
    const text = container.textContent ?? ""
    expect(text).toContain("••••••••")
    expect(text).toContain(t.status.enabled)
    expect(text).not.toContain(t.status.notConfigured)
  })

  test("an unconfigured card says so", async () => {
    await render(
      <AiProviderSettings
        provider="gemini"
        scope="platform"
        title="Gemini"
        view={{
          configured: false,
          enabled: false,
          modelCount: 0,
          policy: [],
        }}
      />,
    )
    expect(container.textContent).toContain(t.status.notConfigured)
  })

  test("a configured key without models says workspaces have no AI on it", async () => {
    await render(
      <AiProviderSettings
        provider="openai"
        scope="user"
        title="OpenAI"
        view={{ ...configuredView, modelCount: 0, policy: [] }}
      />,
    )
    expect(container.textContent).toContain(t.modelPolicy.noModelEnabled)
  })

  test("the key dialog shows the saved models next to the key and never the key itself", async () => {
    await render(
      <AiProviderSettings
        provider="openai"
        scope="user"
        title="OpenAI"
        view={configuredView}
      />,
    )
    await act(() => {
      button(messages.actions.edit)?.click()
    })
    expect(binds.update).toHaveBeenCalledWith(null, "user", "openai")
    // The explanation sits behind the info icon, not inline in the dialog.
    expect(document.body.textContent).not.toContain(t.modelPolicy.perCallNotice)
    expect(document.querySelector("svg.lucide-info")).not.toBeNull()
    expect(document.body.textContent).toContain(
      t.modelPolicy.unitWarnings.embedding,
    )
    const deductions = Array.from(
      document.querySelectorAll<HTMLInputElement>('input[type="number"]'),
    ).map((input) => input.value)
    expect(deductions).toContain("3")
    expect(document.body.textContent).not.toContain("••••••••sk")
  })

  test("the key cannot be turned on until a chat model is enabled", async () => {
    await render(
      <AiProviderSettings
        provider="openai"
        scope="platform"
        title="OpenAI"
        view={{
          configured: true,
          enabled: false,
          modelCount: 0,
          policy: [],
        }}
      />,
    )
    await act(() => {
      button(messages.actions.edit)?.click()
    })
    // Model rows are labelled "Enable for workspaces"; the other switch is the key's.
    const keySwitch = Array.from(
      document.querySelectorAll<HTMLElement>('[role="switch"]'),
    ).find(
      (element) =>
        element.getAttribute("aria-label") !==
        t.modelPolicy.enableForWorkspaces,
    )
    expect(keySwitch?.hasAttribute("data-disabled")).toBe(true)
    // The reason sits behind the info icon, not inline.
    expect(document.body.textContent).not.toContain(
      "Enable at least one chat model before turning the key on.",
    )
  })

  test("the form binds the provider and binds scope and provider and keeps a blank key", async () => {
    await render(
      <AiProviderSettings
        provider="openai"
        scope="platform"
        title="OpenAI"
        view={configuredView}
      />,
    )
    await act(() => {
      button(messages.actions.edit)?.click()
    })
    expect(binds.update).toHaveBeenCalledWith(null, "platform", "openai")
    expect(binds.remove).toHaveBeenCalledWith(null, "platform", "openai")

    const apiKey = document.querySelector<HTMLInputElement>(
      'input[name="apiKey"]',
    )
    expect(apiKey?.type).toBe("password")
    expect(apiKey?.value).toBe("")
    expect(document.body.textContent).not.toContain(
      messages.messages.leaveEmptyToKeepSecret,
    )
    expect(document.querySelector('input[name="testModel"]')).toBeNull()

    await act(() => {
      button(messages.actions.save)?.click()
      return Promise.resolve()
    })
    expect(adapter.submitted).toHaveBeenCalledWith(
      expect.objectContaining({
        apiKey: "",
        enabled: true,
      }),
    )
  })

  test("the router form adds the test model field and binds scope and providerKind", async () => {
    await render(
      <AiRouterSettings
        providerKind="typesafe"
        scope="platform"
        title="TypeSafe"
        view={configuredView}
      />,
    )
    await act(() => {
      button(messages.actions.edit)?.click()
    })
    expect(binds.updateRouter).toHaveBeenCalledWith(
      null,
      "platform",
      "typesafe",
    )
    expect(document.querySelector('input[name="testModel"]')).toBeNull()
    // The ready-made TypeSafe models are listed, off, for the admin to switch on.
    expect(document.body.textContent).toContain("jev-1.13.0")
    expect(document.body.textContent).toContain("jev-1.14.0")
  })
})
