// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import {
  hasTargetStates,
  TargetStatusList,
} from "@/features/social-posts/components/target-status"
import type { ComposerPost } from "@/features/social-posts/lib/composer-state"

vi.mock("next-intl", () => ({
  useFormatter: () => ({
    dateTime: (date: Date) => new Date(date).toISOString(),
  }),
  useTranslations: () => (key: string) => key,
}))
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }))
vi.mock("@/lib/orpc/query", () => {
  const procedure = { mutationOptions: (options: object) => options }
  return {
    orpc: {
      socialPostsAPIs: {
        privateDeleteSocialPostAPI: procedure,
        privateResolveSocialPostTargetAPI: procedure,
        privateRemoveSocialPostTargetAPI: procedure,
        privateRetrySocialPostTargetAPI: procedure,
      },
    },
  }
})

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  document.body.innerHTML = ""
})

const target = (status: string, extra: object = {}) => ({
  destination: { avatar: null, name: "Page" },
  errorCode: null,
  errorMessage: null,
  externalPostId: null,
  id: "t1",
  parts: [],
  permalink: null,
  provider: "facebook",
  removedAt: null,
  status,
  ...extra,
})

const render = (
  status: string,
  disabled: boolean,
  targets: object[] = [target(status)],
  retryLocked = false,
) => {
  const post = { id: "p1", targets } as unknown as ComposerPost
  act(() => {
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <TargetStatusList
          disabled={disabled}
          post={post}
          retryLocked={retryLocked}
          workspaceId="w1"
        />
      </QueryClientProvider>,
    )
  })
}

const button = (text: string): HTMLButtonElement | undefined =>
  Array.from(document.body.querySelectorAll("button")).find(
    (item) => item.textContent === text,
  )

const buttons = (text: string): HTMLButtonElement[] =>
  Array.from(document.body.querySelectorAll("button")).filter(
    (item) => item.textContent === text,
  )

describe("TargetStatusList actions", () => {
  test("a published destination has its own Remove and, alone, no remove-all", () => {
    render("published", false)
    expect(button("composer.removeTarget")?.disabled).toBe(false)
    expect(button("composer.removeFromAllChannels")).toBeUndefined()
  })

  test("two removable destinations each get Remove, plus Remove from all channels", () => {
    render("published", false, [
      target("published", { id: "t1" }),
      target("published", { id: "t2" }),
    ])
    expect(buttons("composer.removeTarget")).toHaveLength(2)
    expect(button("composer.removeFromAllChannels")?.disabled).toBe(false)
  })

  test("a removed destination offers no Remove and no View post link; the others keep theirs", () => {
    render("published", false, [
      target("published", {
        id: "t1",
        permalink: "https://example.test/1",
        removedAt: "2026-01-01T00:00:00.000Z",
      }),
      target("published", {
        id: "t2",
        permalink: "https://example.test/2",
      }),
    ])
    expect(buttons("composer.removeTarget")).toHaveLength(1)
    expect(button("composer.removeFromAllChannels")).toBeUndefined()
    const links = Array.from(document.body.querySelectorAll("a")).map((item) =>
      item.getAttribute("href"),
    )
    expect(links).toEqual(["https://example.test/2"])
  })

  test("a post taken down reads as removed only, never as published too", () => {
    render("published", false, [
      target("published", {
        publishedAt: new Date("2026-01-01T00:00:00Z"),
        removedAt: new Date("2026-01-01T01:00:00Z"),
      }),
    ])

    expect(container.textContent).toContain("composer.removedFromChannel")
    expect(container.textContent).not.toContain("composer.status.published")
  })

  test("a network without a delete function (TikTok) offers no Remove", () => {
    render("published", false, [target("published", { provider: "tiktok" })])
    expect(button("composer.removeTarget")).toBeUndefined()
  })

  test("a target waiting for review can be retried", () => {
    render("needsReview", false)
    expect(button("composer.retryTarget")?.disabled).toBe(false)
  })

  test("only one with nothing left to follow it can be marked as published (the server refuses the rest)", () => {
    render("needsReview", false)
    expect(button("composer.markPublished")).toBeDefined()

    render("needsReview", false, [
      target("needsReview", {
        parts: [
          { id: "part1", kind: "firstComment", position: 1, status: "pending" },
        ],
      }),
    ])
    expect(button("composer.markPublished")).toBeUndefined()
    expect(button("composer.retryTarget")).toBeDefined()
  })

  test("a failed target can be retried", () => {
    render("failed", false)
    expect(button("composer.retryTarget")?.disabled).toBe(false)
  })

  test("a blocked workspace disables removal and retry (402 workspaceBlocked)", () => {
    render("published", true)
    expect(button("composer.removeTarget")?.disabled).toBe(true)
    render("failed", true)
    expect(button("composer.retryTarget")?.disabled).toBe(true)
  })
})

describe("a destination sent back to draft", () => {
  test("is labelled a draft, with the reason, while a timed one keeps waiting", () => {
    render("pending", false, [
      target("pending", {
        errorCode: "postMessageQuotaExceeded",
        scheduledAt: null,
      }),
      target("pending", { id: "t2", scheduledAt: new Date() }),
    ])

    expect(container.textContent).toContain("posts.calendar.status.draft")
    expect(container.textContent).toContain("composer.postMessageQuotaExceeded")
    expect(container.textContent).toContain("composer.status.pending")
  })

  test("can be published again with Retry; a plain draft and a timed one cannot", () => {
    render("pending", false, [
      target("pending", {
        errorCode: "postMessageQuotaExceeded",
        scheduledAt: null,
      }),
      target("pending", { id: "t2", scheduledAt: null }),
      target("pending", { id: "t3", scheduledAt: new Date() }),
    ])

    expect(buttons("composer.retryTarget")).toHaveLength(1)
  })
})

describe("an unsaved edit in the composer", () => {
  test("locks Retry (it would publish the saved post) but not Remove", () => {
    render(
      "pending",
      false,
      [
        target("pending", {
          errorCode: "postMessageQuotaExceeded",
          scheduledAt: null,
        }),
        target("published", { id: "t2" }),
      ],
      true,
    )

    expect(buttons("composer.retryTarget")[0]?.disabled).toBe(true)
    expect(buttons("composer.removeTarget")[0]?.disabled).toBe(false)
  })
})

describe("hasTargetStates", () => {
  const target = (status: string, errorCode: string | null) =>
    ({ errorCode, status }) as never

  test("a plain draft shows no destination states", () => {
    expect(hasTargetStates([target("pending", null)])).toBe(false)
  })

  test("a draft sent back for lack of messages shows them, so the reason is seen", () => {
    expect(
      hasTargetStates([
        target("pending", null),
        target("pending", "postMessageQuotaExceeded"),
      ]),
    ).toBe(true)
  })

  test("a destination that moved on shows them", () => {
    expect(hasTargetStates([target("published", null)])).toBe(true)
  })
})
