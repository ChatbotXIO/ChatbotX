// @vitest-environment jsdom

import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { useForm } from "react-hook-form"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

type FormValues = {
  conditions: Array<{ type: string }>
  actions: Array<{ type: string }>
}

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}))
vi.mock("next/navigation", () => ({ useRouter: () => ({}) }))
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }))
vi.mock("@hookform/resolvers/zod", () => ({ zodResolver: () => undefined }))
vi.mock("@next-safe-action/adapter-react-hook-form/hooks", () => ({
  useHookFormAction: (
    _action: unknown,
    _resolver: unknown,
    options: { formProps: { defaultValues: FormValues } },
  ) => ({
    form: useForm<FormValues>({
      defaultValues: options.formProps.defaultValues,
    }),
    handleSubmitWithAction: vi.fn(),
  }),
}))
vi.mock("@/features/triggers/actions/update-trigger-action", () => ({
  updateTriggerAction: { bind: () => vi.fn() },
}))
vi.mock("@/features/triggers/schema/mutation", () => ({
  updateTriggerSchema: {},
}))
vi.mock("@/features/templates/components/locked-editor", () => ({
  LockedContent: ({ children }: { children: React.ReactNode }) => children,
  useIsEditorLocked: () => false,
}))
vi.mock("@/features/conditions/editor", () => ({
  ConditionEditor: () => null,
}))
vi.mock("@/features/triggers/add-action", () => ({ AddAction: () => null }))
vi.mock("@/features/triggers/add-condition", () => ({
  AddCondition: () => null,
}))
vi.mock("@/features/triggers/base-editor", () => ({
  BaseEditor: ({ children }: { children: React.ReactNode }) => children,
}))
vi.mock("@/features/triggers/components/actions/editor", () => ({
  ActionEditor: () => null,
}))

const { default: UpdateTriggerForm } = await import(
  "@/features/triggers/update-trigger-form"
)

const HINT = "trigger.businessSuiteOrderHint"

describe("the Business Suite order hint in the trigger editor", () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
  })
  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  test.each([
    ["channelOrderCreated", "sendMetaCapiEvent", true],
    ["channelOrderCreated", "addTag", false],
    ["newOrder", "sendMetaCapiEvent", false],
  ])("when %s runs %s the hint shows: %s", (condition, action, shown) => {
    const trigger = {
      id: "1",
      conditions: [{ id: "c1", type: condition }],
      actions: [{ type: action }],
    } as unknown as Parameters<typeof UpdateTriggerForm>[0]["trigger"]

    act(() =>
      root.render(<UpdateTriggerForm trigger={trigger} workspaceId="ws-1" />),
    )

    expect(container.textContent?.includes(HINT)).toBe(shown)
  })
})
