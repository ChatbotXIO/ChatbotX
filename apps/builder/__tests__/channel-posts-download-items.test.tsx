// @vitest-environment jsdom

import type { ReactNode } from "react"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, describe, expect, test, vi } from "vitest"
import { PostDownloadItems } from "@/features/channel-posts/components/post-download-items"
import {
  CHANNEL_EXPORT_FAILURE_MESSAGE_KEYS,
  canReadCommentsFromChannel,
  channelExportStartErrorKey,
} from "@/features/channel-posts/lib/channel-export"

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}))

// The menu primitives are plain elements here: the test is about which items
// the post offers and what each one starts, not about the popup behaviour.
vi.mock("@chatbotx.io/ui/components/ui/dropdown-menu", () => ({
  DropdownMenuItem: ({
    children,
    disabled,
    onClick,
  }: {
    children: ReactNode
    disabled?: boolean
    onClick?: () => void
  }) => (
    <button data-item="" disabled={disabled} onClick={onClick} type="button">
      {children}
    </button>
  ),
}))

type Props = Parameters<typeof PostDownloadItems>[0]

let root: Root | undefined
let container: HTMLDivElement | undefined

const onOpenDownload = vi.fn()

const render = (overrides: Partial<Props> = {}) => {
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
  const props: Props = {
    canViewContactData: true,
    onOpenDownload,
    readOnly: false,
    ...overrides,
  }
  act(() => {
    root?.render(<PostDownloadItems {...props} />)
  })
  return container
}

const buttons = (view: HTMLElement) =>
  Array.from(view.querySelectorAll<HTMLButtonElement>("[data-item]"))

afterEach(() => {
  act(() => root?.unmount())
  container?.remove()
  root = undefined
  container = undefined
  vi.clearAllMocks()
})

describe("PostDownloadItems", () => {
  test("offers comments, phones and emails", () => {
    const view = render()

    expect(buttons(view).map((button) => button.textContent)).toEqual([
      "posts.actions.downloadComments",
      "posts.actions.downloadPhones",
      "posts.actions.downloadEmails",
    ])
  })

  test("a member without contact-data permission sees only the comments", () => {
    const view = render({ canViewContactData: false })

    expect(buttons(view).map((button) => button.textContent)).toEqual([
      "posts.actions.downloadComments",
    ])
  })

  test("each item opens the dialog for its kind", () => {
    const view = render()

    for (const button of buttons(view)) {
      act(() => button.click())
    }

    expect(onOpenDownload.mock.calls).toEqual([
      ["comments"],
      ["phones"],
      ["emails"],
    ])
  })

  test("an expired workspace disables every item", () => {
    const view = render({ readOnly: true })

    expect(buttons(view).every((button) => button.disabled)).toBe(true)
  })
})

describe("channel export helpers", () => {
  test("only a channel the server can read for comments is offered the source", () => {
    expect(canReadCommentsFromChannel("messenger")).toBe(true)
    expect(canReadCommentsFromChannel("tiktok")).toBe(true)
    expect(canReadCommentsFromChannel("whatsapp")).toBe(false)
  })

  test("every failure reason has its own message", () => {
    expect(Object.keys(CHANNEL_EXPORT_FAILURE_MESSAGE_KEYS).sort()).toEqual([
      "channelDisconnected",
      "failed",
      "notSupported",
      "postNotFound",
      "rateLimited",
    ])
    expect(
      new Set(Object.values(CHANNEL_EXPORT_FAILURE_MESSAGE_KEYS)).size,
    ).toBe(5)
  })

  test.each([
    ["commentExportUnsupported", "posts.channelExport.failure.notSupported"],
    ["postMessageQuotaExceeded", "posts.export.quotaExceeded"],
    ["workspaceBlocked", "posts.export.blocked"],
    ["trialExpired", "posts.export.blocked"],
    ["FORBIDDEN", "posts.channelExport.forbidden"],
    ["exportInProgress", "posts.channelExport.inProgress"],
  ])("a refused start with code %s says why", (code, key) => {
    expect(channelExportStartErrorKey({ code })).toBe(key)
  })

  test("any other error is a generic failure to start", () => {
    expect(channelExportStartErrorKey({ code: "INTERNAL_SERVER_ERROR" })).toBe(
      "posts.channelExport.startFailed",
    )
    expect(channelExportStartErrorKey(new Error("offline"))).toBe(
      "posts.channelExport.startFailed",
    )
    expect(channelExportStartErrorKey(undefined)).toBe(
      "posts.channelExport.startFailed",
    )
  })
})
