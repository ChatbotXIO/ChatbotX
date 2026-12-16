// @vitest-environment jsdom

import { NextIntlClientProvider } from "next-intl"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import messages from "../messages/en.json"

const h = vi.hoisted(() => ({
  canWrite: true,
  onUse: undefined as undefined | ((variants: { text: string }[]) => void),
  open: vi.fn(),
  undo: vi.fn(),
}))

// The media half of the file is not under test here.
vi.mock("@/lib/orpc/query", () => ({ orpc: {} }))
vi.mock("../src/features/social-posts-ai/hooks/use-prompt-media", () => ({
  usePromptMedia: vi.fn(),
}))
vi.mock(
  "../src/features/social-posts-ai/components/composer-media-maker",
  () => ({
    useComposerMediaMaker: vi.fn(),
  }),
)
vi.mock(
  "../src/features/social-posts-ai/components/media-job-progress",
  () => ({
    MediaJobProgress: () => null,
  }),
)
vi.mock("../src/features/social-posts-ai/hooks/use-ai-choices", () => ({
  useAiChoices: () => ({
    data: { write: { current: h.canWrite ? { label: "AI" } : null } },
  }),
}))
vi.mock(
  "@/features/workspaces/provider/workspace-settings-access-provider",
  () => ({ useCanManageWorkspaceSettings: () => true }),
)
vi.mock("../src/features/social-posts-ai/hooks/use-signed-words", () => ({
  useSignedWords: (_workspaceId: string, text: string) => ({
    sign: (rewritten: string) => rewritten,
    words: text.trim(),
  }),
}))
vi.mock("../src/features/social-posts-ai/hooks/use-ai-sheet-run", () => ({
  useAiSheetRun: () => ({ close: vi.fn(), open: h.open, session: null }),
}))
vi.mock("../src/features/social-posts-ai/components/ai-sheet", () => ({
  AiSheet: ({ onUse }: { onUse: (variants: { text: string }[]) => void }) => {
    h.onUse = onUse
    return null
  },
}))
vi.mock("../src/features/social-posts-ai/lib/undo-toast", () => ({
  showUndoToast: ({ onUndo }: { onUndo: () => void }) => {
    h.undo = vi.fn(onUndo)
  },
}))

const { TargetTextAiChips } = await import(
  "../src/features/social-posts-ai/components/target-own-ai"
)

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  ;(
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
  h.canWrite = true
  h.open.mockClear()
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const render = (text: string, onChange = vi.fn(), disabled = false) => {
  act(() =>
    root.render(
      <NextIntlClientProvider locale="en" messages={messages}>
        <TargetTextAiChips
          destinationId="d1"
          disabled={disabled}
          language={null}
          onChange={onChange}
          provider="instagram"
          text={text}
          workspaceId="ws-1"
        />
      </NextIntlClientProvider>,
    ),
  )
  return onChange
}
const button = (label: string) =>
  Array.from(container.querySelectorAll("button")).find(
    (element) => element.textContent === label,
  )
const BETTER = messages.socialPostsAi.chips.better
const OPENING = messages.socialPostsAi.chips.opening

describe("TargetTextAiChips", () => {
  test("asks about this page's own words, and the chosen version replaces only them, with undo", () => {
    const onChange = render("  Own words for Instagram  ")

    act(() => button(BETTER)?.click())
    expect(h.open).toHaveBeenCalledWith("better", "Own words for Instagram")

    act(() => h.onUse?.([{ text: "Better words" }]))
    expect(onChange).toHaveBeenLastCalledWith("Better words")

    act(() => h.undo())
    expect(onChange).toHaveBeenLastCalledWith("  Own words for Instagram  ")
  })

  test("no chips without words or while locked", () => {
    render("")
    expect(button(BETTER)).toBeUndefined()

    render("Words", vi.fn(), true)
    expect(button(BETTER)).toBeUndefined()
  })

  test("without a writing AI a press says how to connect one and asks nothing", () => {
    h.canWrite = false
    render("Words")

    act(() => button(OPENING)?.click())

    expect(document.body.textContent).toContain(
      messages.composer.aiErrors.notConnected,
    )
    expect(h.open).not.toHaveBeenCalled()
  })
})
