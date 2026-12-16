// @vitest-environment jsdom

import { NextIntlClientProvider } from "next-intl"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import messages from "../messages/en.json"

const h = vi.hoisted(() => ({ canWrite: true }))

vi.mock("../src/features/social-posts-ai/hooks/use-ai-status", () => ({
  useAiStatus: () => ({ data: { ai: { canWrite: h.canWrite } } }),
}))
vi.mock(
  "@/features/workspaces/provider/workspace-settings-access-provider",
  () => ({ useCanManageWorkspaceSettings: () => true }),
)
vi.mock("../src/features/social-posts-ai/hooks/use-ai-choices", () => ({
  useAiChoices: () => ({ data: undefined }),
}))
vi.mock("../src/features/social-posts-ai/components/assistant-panel", () => ({
  AssistantPanel: () => null,
}))

const { AssistantLauncher } = await import(
  "../src/features/social-posts-ai/components/assistant-launcher"
)

let container: HTMLDivElement
let root: Root

const render = async () => {
  await act(() => {
    root.render(
      <NextIntlClientProvider locale="en" messages={messages}>
        <AssistantLauncher workspaceId="1" />
      </NextIntlClientProvider>,
    )
  })
}
const launcher = () => container.querySelector("button")

beforeEach(() => {
  h.canWrite = true
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
})
afterEach(async () => {
  await act(() => root.unmount())
  container.remove()
})

describe("AssistantLauncher", () => {
  test("sits above the support bubble, whose top is 80 px from the bottom", async () => {
    await render()

    // bottom-24 = 96 px.
    expect(launcher()?.className.split(" ")).toContain("bottom-24")
  })

  test("hides the support chat bubble while the panel is open, not before", async () => {
    await render()
    expect(document.body.querySelector("style")).toBeNull()

    await act(() => launcher()?.click())

    expect(document.body.querySelector("style")?.textContent).toContain(
      "#pancake-chat-plugin-root",
    )
  })

  test("without an AI that writes a press says how to connect one", async () => {
    h.canWrite = false
    await render()

    await act(() => launcher()?.click())

    expect(document.body.textContent).toContain(
      messages.composer.aiErrors.notConnected,
    )
    const link = document.body.querySelector<HTMLElement>(
      'a[href="/space/1/posts/ai-in-use"]',
    )
    expect(link).not.toBeNull()

    // The launcher outlives the page, so the dialog must close by itself.
    await act(() => link?.click())
    expect(document.body.querySelector('[role="dialog"][data-open]')).toBeNull()
  })
})
