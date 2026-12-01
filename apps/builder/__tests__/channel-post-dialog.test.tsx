// @vitest-environment jsdom

import type { ReactNode } from "react"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, describe, expect, test, vi } from "vitest"
import { ChannelPostDialog } from "@/features/flows/react-flow/steps/send-channel-post/components/channel-post-dialog"

const mockUseInboxList = vi.fn()

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}))
vi.mock("@/features/inboxes/provider/inbox-hook", () => ({
  useInboxList: () => mockUseInboxList(),
}))
// The picker itself is covered by share-post-picker.test.tsx; here only the
// inbox it is opened on matters.
vi.mock("@/features/channel-posts/components/share-post-picker", () => ({
  SharePostPicker: ({ inboxId }: { inboxId: string }) => (
    <div data-picker-inbox={inboxId} />
  ),
}))
// A native select stands in for the styled one so a test can choose an inbox.
vi.mock("@chatbotx.io/ui/components/ui/select", () => ({
  Select: ({
    children,
    onValueChange,
    value,
  }: {
    children: ReactNode
    onValueChange: (value: string) => void
    value: string | null
  }) => (
    <select
      aria-label="inbox"
      onChange={(event) => onValueChange(event.target.value)}
      value={value ?? ""}
    >
      <option value="" />
      {children}
    </select>
  ),
  SelectContent: ({ children }: { children: ReactNode }) => <>{children}</>,
  SelectItem: ({ children, value }: { children: ReactNode; value: string }) => (
    <option value={value}>{children}</option>
  ),
  SelectTrigger: () => null,
  SelectValue: () => null,
}))

const INBOXES = [
  { id: "msg-1", name: "Page one", channel: "messenger" },
  { id: "msg-2", name: "Page two", channel: "messenger" },
  { id: "ig-1", name: "IG account", channel: "instagram" },
  { id: "web-1", name: "Site chat", channel: "webchat" },
]

type DialogProps = {
  open?: boolean
  selectedPostInboxId: string | null
  nodeChannel: string
  onOpenChange?: (open: boolean) => void
}

let root: Root | undefined
let container: HTMLDivElement | undefined

const renderDialog = (props: DialogProps) => {
  if (!root) {
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
  }
  act(() => {
    root?.render(
      <ChannelPostDialog
        nodeChannel={props.nodeChannel}
        onOpenChange={props.onOpenChange ?? vi.fn()}
        onPick={vi.fn()}
        open={props.open ?? true}
        selectedPostId={props.selectedPostInboxId ? "post-1" : null}
        selectedPostInboxId={props.selectedPostInboxId}
      />,
    )
  })
}

const pickerInbox = () =>
  document.body
    .querySelector("[data-picker-inbox]")
    ?.getAttribute("data-picker-inbox") ?? null

const chooseInbox = (id: string) => {
  const select = document.body.querySelector("select")
  if (!select) {
    throw new Error("inbox select not rendered")
  }
  act(() => {
    select.value = id
    select.dispatchEvent(new Event("change", { bubbles: true }))
  })
}

const clickCancel = () => {
  const cancel = Array.from(document.body.querySelectorAll("button")).find(
    (button) => button.textContent === "actions.cancel",
  )
  if (!cancel) {
    throw new Error("cancel button not rendered")
  }
  act(() => cancel.click())
}

afterEach(() => {
  act(() => root?.unmount())
  root = undefined
  container?.remove()
  vi.clearAllMocks()
})

describe("ChannelPostDialog starting inbox", () => {
  test("opened on a step with a post, it starts on that post's inbox", () => {
    mockUseInboxList.mockReturnValue(INBOXES)
    renderDialog({ selectedPostInboxId: "msg-2", nodeChannel: "messenger" })
    expect(pickerInbox()).toBe("msg-2")
  })

  test("a post whose inbox is not offered for this node leaves the choice to the author", () => {
    mockUseInboxList.mockReturnValue(INBOXES)
    renderDialog({ selectedPostInboxId: "ig-1", nodeChannel: "messenger" })
    expect(pickerInbox()).toBeNull()
  })

  test("a post that is gone falls back to the only eligible inbox", () => {
    mockUseInboxList.mockReturnValue(INBOXES)
    renderDialog({ selectedPostInboxId: null, nodeChannel: "instagram" })
    expect(pickerInbox()).toBe("ig-1")
  })

  test("a new step with several inboxes waits for the author's choice", () => {
    mockUseInboxList.mockReturnValue(INBOXES)
    renderDialog({ selectedPostInboxId: null, nodeChannel: "messenger" })
    expect(pickerInbox()).toBeNull()
  })

  test("the author's choice wins while open, and a reopen starts on the post's inbox again", () => {
    mockUseInboxList.mockReturnValue(INBOXES)
    const onOpenChange = vi.fn()
    const props = {
      selectedPostInboxId: "msg-1",
      nodeChannel: "messenger",
      onOpenChange,
    }
    renderDialog(props)
    expect(pickerInbox()).toBe("msg-1")

    chooseInbox("msg-2")
    expect(pickerInbox()).toBe("msg-2")

    clickCancel()
    expect(onOpenChange).toHaveBeenLastCalledWith(false)
    renderDialog({ ...props, open: false })
    renderDialog({ ...props, open: true })
    expect(pickerInbox()).toBe("msg-1")
  })
})
