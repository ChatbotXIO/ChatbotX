// @vitest-environment jsdom
import type { TimeDisplayFormat } from "@chatbotx.io/database/partials"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { WorkspaceDisplaySettingsProvider } from "@/features/workspaces/provider/workspace-display-settings-provider"

const captured = vi.hoisted(() => ({
  datePickerProps: undefined as { hourCycle?: number } | undefined,
}))

vi.mock("next-intl", () => ({
  useLocale: () => "en",
  useFormatter: () => ({ dateTime: () => "" }),
  useTranslations: () => (key: string) => key,
}))
vi.mock("@chatbotx.io/ui/components/ui/dialog", () => ({
  DialogClose: () => null,
}))
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }))
vi.mock("@tanstack/react-query", () => ({
  useQuery: () => ({
    data: [{ id: "tpl-1", name: "offer", language: "en", components: [] }],
  }),
}))
vi.mock("@/lib/orpc/query", () => ({
  orpc: {
    whatsappMessageTemplateAPIs: {
      listWhatsappMessageTemplatesInternalAPI: { queryOptions: () => ({}) },
    },
  },
}))
vi.mock("../../actions/send-whatsapp-template.action", () => ({
  sendWhatsappTemplateAction: { bind: () => vi.fn() },
}))
vi.mock("@next-safe-action/adapter-react-hook-form/hooks", async () => {
  const { useForm } = await import("react-hook-form")
  return {
    useHookFormAction: (
      _action: unknown,
      _resolver: unknown,
      options: { formProps: Record<string, unknown> },
    ) => {
      const form = useForm({
        ...options.formProps,
        defaultValues: { templateId: "tpl-1", inboxId: "inbox-1" },
      })
      return { form, handleSubmitWithAction: vi.fn() }
    },
  }
})
vi.mock(
  "@/features/integration-whatsapp/message-templates/components/template-params-form",
  () => ({
    TemplateParamsForm: (props: {
      datePickerProps?: { hourCycle?: number }
    }) => {
      captured.datePickerProps = props.datePickerProps
      return null
    },
  }),
)

const { WhatsappTemplateSendTab } = await import(
  "../whatsapp-template-send-tab"
)

describe("WhatsappTemplateSendTab clock format", () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    ;(
      globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true
    captured.datePickerProps = undefined
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  test.each([
    ["12-hour", 12],
    ["24-hour", 24],
  ] as const satisfies readonly (readonly [
    TimeDisplayFormat,
    number,
  ])[])("hands the workspace %s clock to the params form", (timeDisplayFormat, hourCycle) => {
    act(() =>
      root.render(
        <WorkspaceDisplaySettingsProvider timeDisplayFormat={timeDisplayFormat}>
          <WhatsappTemplateSendTab
            conversationId="conv-1"
            inboxId="inbox-1"
            onDone={vi.fn()}
            workspaceId="ws-1"
          />
        </WorkspaceDisplaySettingsProvider>,
      ),
    )

    expect(captured.datePickerProps).toEqual({ hourCycle })
  })
})
