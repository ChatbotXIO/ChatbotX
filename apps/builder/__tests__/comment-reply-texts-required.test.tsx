// @vitest-environment jsdom

import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { CreateThreadsCommentForm } from "@/features/threads-comments/components/create-threads-comment-form"
import { CreateTiktokCommentForm } from "@/features/tiktok-comments/components/create-tiktok-comment-form"

const createAction = vi.hoisted(() => vi.fn())

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}))

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
}))

vi.mock(
  "@/features/threads-comments/actions/create-threads-comment.action",
  () => ({ createThreadsCommentAction: { bind: () => createAction } }),
)

vi.mock(
  "@/features/tiktok-comments/actions/create-tiktok-comment.action",
  () => ({ createTiktokCommentAction: { bind: () => createAction } }),
)

vi.mock("@/components/tiptap/tiptap-editor", () => ({
  TiptapEditor: ({ onChange }: { onChange: (value: string) => void }) => (
    <input
      data-testid="reply-editor"
      onChange={(event) => onChange(event.target.value)}
    />
  ),
}))

vi.mock("@/features/flows/provider/flow-hook", () => ({
  useFlowSelectOptions: () => [],
}))

vi.mock("@/features/ai-agents/hooks/use-ai-agents", () => ({
  useAIAgentSelectOptions: () => ({ options: [], isError: false }),
}))

vi.mock(
  "@/features/shared/comment-automation/automation-account-field",
  () => ({
    AutomationAccountField: () => null,
    useAccountChoiceMissing: () => false,
  }),
)

vi.mock("@/features/threads-comments/hooks/use-threads-posts", () => ({
  useThreadsPosts: () => ({ data: undefined }),
}))

vi.mock("@/features/custom-fields/provider/custom-field-hook", () => ({
  useCustomFieldSelectOptions: () => [],
}))

vi.mock("@/hooks/routing", () => ({
  useWorkspaceId: () => "1",
}))

vi.mock("@/features/shared/comment-automation/ai-moderation-field", () => ({
  AIModerationField: () => null,
}))

Object.assign(globalThis, {
  IS_REACT_ACT_ENVIRONMENT: true,
  ResizeObserver: class {
    observe = vi.fn()
    unobserve = vi.fn()
    disconnect = vi.fn()
  },
})

const inputValueSetter = Object.getOwnPropertyDescriptor(
  HTMLInputElement.prototype,
  "value",
)?.set

const typeInto = async (input: HTMLInputElement, value: string) => {
  await act(() => {
    inputValueSetter?.call(input, value)
    input.dispatchEvent(new Event("input", { bubbles: true }))
    return Promise.resolve()
  })
}

describe.each([
  [
    "threads",
    () => <CreateThreadsCommentForm workspaceId="1" />,
    "threadsCommentAutomation",
  ],
  [
    "tiktok",
    () => (
      <CreateTiktokCommentForm
        captionUnavailableInboxIds={[]}
        workspaceId="1"
      />
    ),
    "tiktokCommentAutomation",
  ],
])("%s create form with an empty text reply", (_channel, renderForm, ns) => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(async () => {
    createAction.mockReset()
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
    await act(() => {
      root.render(renderForm())
      return Promise.resolve()
    })
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
    container.remove()
  })

  const editors = () =>
    Array.from(
      container.querySelectorAll<HTMLInputElement>(
        '[data-testid="reply-editor"]',
      ),
    )
  const click = async (text: string) => {
    const target = Array.from(
      container.querySelectorAll<HTMLElement>("button, label"),
    ).find((element) => element.textContent === text)
    await act(() => {
      target?.click()
      return Promise.resolve()
    })
  }

  test("shows why it did not submit until any message is filled", async () => {
    const name = container.querySelector<HTMLInputElement>('input[name="name"]')
    await typeInto(name as HTMLInputElement, "Reply")
    await click(`${ns}.replyType.text`)
    await click("actions.addTextReply")
    await click("actions.create")

    const message = `${ns}.validation.replyTextRequired`
    await vi.waitFor(() => {
      expect(container.textContent).toContain(message)
    })
    expect(createAction).not.toHaveBeenCalled()

    // The second message, not the first: the error belongs to the list.
    await typeInto(editors()[1], "Thanks")
    await vi.waitFor(() => {
      expect(container.textContent).not.toContain(message)
    })
  })
})
