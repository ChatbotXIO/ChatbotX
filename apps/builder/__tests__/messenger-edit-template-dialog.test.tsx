import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { useForm } from "react-hook-form"
import { afterEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  submitted: [] as unknown[],
  onClose: vi.fn(),
  refresh: vi.fn(),
  toastSuccess: vi.fn(),
  boundWith: [] as unknown[],
  invalidate: vi.fn(),
  fail: false,
}))

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key} ${JSON.stringify(values)}` : key,
}))
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: mocks.refresh }),
}))
vi.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({ invalidateQueries: mocks.invalidate }),
}))
vi.mock("@/lib/orpc/query", () => ({
  orpc: { messengerMessageTemplateAPIs: { key: () => ["messengerTemplates"] } },
}))
vi.mock("sonner", () => ({
  toast: { success: mocks.toastSuccess, error: vi.fn() },
}))
vi.mock(
  "@/features/integration-messenger/message-templates/actions/update-message-template",
  () => ({
    updateMessengerMessageTemplateAction: {
      bind: (...args: unknown[]) => {
        mocks.boundWith.push(args.slice(1))
        return () => undefined
      },
    },
  }),
)
// The real form hook, minus the server round trip: submit runs the validator
// and, once valid, hands the parsed values to the test.
vi.mock("@next-safe-action/adapter-react-hook-form/hooks", () => ({
  useHookFormAction: (
    _action: unknown,
    resolver: Parameters<typeof useForm>[0] extends infer P
      ? P extends { resolver?: infer R }
        ? R
        : never
      : never,
    options: {
      formProps: Record<string, unknown>
      actionProps: {
        onSuccess: () => void
        onError: (result: { error: { serverError?: string } }) => void
      }
    },
  ) => {
    const form = useForm({ resolver, ...options.formProps })
    return {
      form,
      handleSubmitWithAction: form.handleSubmit((values) => {
        mocks.submitted.push(values)
        if (mocks.fail) {
          options.actionProps.onError({
            error: { serverError: "Meta said no" },
          })
          return
        }
        options.actionProps.onSuccess()
      }),
    }
  },
}))
vi.mock("@/features/media-library/components/media-library-trigger", () => ({
  MediaLibraryTrigger: () => null,
}))
vi.mock("@/features/mini-apps/components/mini-app-select", () => ({
  MiniAppSelect: () => null,
}))

const { EditMessageTemplateDialog } = await import(
  "@/features/integration-messenger/message-templates/edit-message-template-dialog"
)

const template = {
  id: "t-1",
  name: "order_update",
  language: "vi",
  category: "UTILITY",
  status: "APPROVED",
  parameterFormat: "POSITIONAL",
  integrationMessengerId: "im-1",
  contentSets: null,
  components: [
    { type: "BODY", text: "Hi {{1}}", example: { body_text: [["Ann"]] } },
  ],
}

let container: HTMLDivElement
let root: Root

const render = async (props: { template: typeof template | null }) => {
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
  await act(async () => {
    root.render(
      <EditMessageTemplateDialog
        onClose={mocks.onClose}
        template={props.template}
        workspaceId="ws-1"
      />,
    )
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}
const text = () => document.body.textContent ?? ""
const field = (selector: string) =>
  document.body.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector)
const change = async (element: HTMLElement | null, value: string) => {
  const prototype =
    element instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype
  await act(async () => {
    await Promise.resolve()
    Object.getOwnPropertyDescriptor(prototype, "value")?.set?.call(
      element,
      value,
    )
    element?.dispatchEvent(new Event("input", { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  document.body.innerHTML = ""
  vi.clearAllMocks()
  mocks.submitted.length = 0
  mocks.boundWith.length = 0
  mocks.fail = false
})

describe("EditMessageTemplateDialog", () => {
  test("renders nothing while no template is chosen", async () => {
    await render({ template: null })

    expect(text()).toBe("")
  })

  test("shows the name and language read-only, the re-review warning, and the stored body", async () => {
    await render({ template })

    expect(text()).toContain("order_update")
    expect(text()).toContain("vi")
    expect(text()).toContain("messenger.messageTemplate.edit.warningTitle")
    expect(text()).toContain("messenger.messageTemplate.edit.warning")
    expect(field('[name="name"]')).toBeNull()
    expect(field('[name="language"]')).toBeNull()
    expect(
      (field('[name="body"]') as HTMLTextAreaElement | HTMLInputElement).value,
    ).toBe("Hi {{1}}")
    expect(
      (field('[name="bodyVariables.0.example"]') as HTMLInputElement).value,
    ).toBe("Ann")
  })

  test("saving sends only the component fields, to this template", async () => {
    await render({ template })
    await change(field('[name="bodyVariables.0.example"]'), "Bo")
    const submit = Array.from(document.body.querySelectorAll("button")).find(
      (button) => button.textContent === "actions.confirm",
    )

    await act(async () => {
      submit?.click()
      await new Promise((resolve) => setTimeout(resolve, 0))
    })

    expect(mocks.boundWith).toEqual([["ws-1", "t-1"]])
    expect(mocks.submitted).toEqual([
      expect.objectContaining({
        headerType: "none",
        body: "Hi {{1}}",
        bodyVariables: [{ key: "{{1}}", example: "Bo" }],
        buttons: [],
      }),
    ])
    expect(mocks.submitted[0]).not.toHaveProperty("name")
    expect(mocks.submitted[0]).not.toHaveProperty("language")
    expect(mocks.toastSuccess).toHaveBeenCalled()
    expect(mocks.onClose).toHaveBeenCalled()
    expect(mocks.refresh).toHaveBeenCalled()
    expect(mocks.invalidate).toHaveBeenCalledWith({
      queryKey: ["messengerTemplates"],
    })
  })

  test("a failed save still drops the cached lists, as Meta may have taken the edit", async () => {
    mocks.fail = true
    await render({ template })
    await change(field('[name="bodyVariables.0.example"]'), "Bo")
    const submit = Array.from(document.body.querySelectorAll("button")).find(
      (button) => button.textContent === "actions.confirm",
    )

    await act(async () => {
      submit?.click()
      await new Promise((resolve) => setTimeout(resolve, 0))
    })

    expect(mocks.onClose).not.toHaveBeenCalled()
    expect(mocks.invalidate).toHaveBeenCalledWith({
      queryKey: ["messengerTemplates"],
    })
    expect(mocks.refresh).toHaveBeenCalled()
  })

  test("a stored image link that fails to load falls back to a placeholder with a hint", async () => {
    await render({
      template: {
        ...template,
        components: [
          {
            type: "HEADER",
            format: "IMAGE",
            example: { header_handle: ["https://scontent.fbcdn.net/old.jpg"] },
          },
          { type: "BODY", text: "Hi {{1}}", example: { body_text: [["Ann"]] } },
        ] as never,
      },
    })
    const image = document.body.querySelector("img")
    expect(image?.getAttribute("src")).toBe(
      "https://scontent.fbcdn.net/old.jpg",
    )

    act(() => {
      image?.dispatchEvent(new Event("error"))
    })

    expect(document.body.querySelector("img")).toBeNull()
    expect(text()).toContain("messenger.messageTemplate.create.imageKept")
  })

  test("Confirm stays disabled until something changes", async () => {
    await render({ template })
    const submit = () =>
      Array.from(document.body.querySelectorAll("button")).find(
        (button) => button.textContent === "actions.confirm",
      ) as HTMLButtonElement

    expect(submit().disabled).toBe(true)

    await change(field('[name="bodyVariables.0.example"]'), "Bo")

    expect(submit().disabled).toBe(false)
  })
})
