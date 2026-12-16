// @vitest-environment jsdom

import { QueryClientProvider } from "@tanstack/react-query"
import { NextIntlClientProvider } from "next-intl"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import type { ComposerPost } from "@/features/social-posts/lib/composer-state"
import messages from "../messages/en.json"
import { makeQueryClient } from "./query-test-utils"

vi.mock("@/features/users/provider/user-hook", () => ({
  useWorkspaceMembers: () => ({ data: [{ user: { id: "u1", name: "Lan" } }] }),
  workspaceMemberLabel: (member: { user: { name: string } }) =>
    member.user.name,
}))
vi.mock("@/lib/orpc/query", () => ({
  orpc: {
    channelPostManagementAPIs: {},
    socialPostsAPIs: {
      privateListSocialPostContentTypesAPI: {
        queryOptions: () => ({
          queryFn: () => ({
            items: [
              {
                contentTypes: [
                  {
                    contentType: "text",
                    optionFields: [
                      {
                        choices: [
                          {
                            labelKey:
                              "composer.threadsReplyControl.followers_only",
                            value: "followers_only",
                          },
                        ],
                        control: "select",
                        key: "replyControl",
                        labelKey: "composer.options.replyControl",
                        order: 1,
                      },
                      {
                        control: "text",
                        key: "topicTag",
                        labelKey: "composer.options.topicTag",
                        order: 2,
                      },
                    ],
                  },
                ],
                provider: "threads",
              },
            ],
          }),
          queryKey: ["content-types"],
        }),
      },
    },
  },
}))

const { PostSettingsSummary } = await import(
  "@/features/social-posts/components/post-settings-summary"
)

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
})
afterEach(async () => {
  await act(() => root.unmount())
  container.remove()
})

test("shows what the post was published with, and leaves out what was never set", async () => {
  const post = {
    createdAt: new Date("2026-12-16T07:28:00Z"),
    createdById: "u1",
    linkUrl: "https://example.com",
    targets: [
      {
        contentType: "text",
        destination: { name: "My page" },
        id: "t1",
        options: { replyControl: "followers_only", topicTag: "" },
        parts: [
          { id: "p1", kind: "firstComment", position: 1, text: "Hello there" },
        ],
        provider: "threads",
        scheduledAt: new Date("2026-12-16T07:28:00Z"),
        scheduleMode: "custom",
        textOverride: null,
      },
    ],
    topics: [],
  } as unknown as ComposerPost
  await act(async () => {
    root.render(
      <QueryClientProvider client={makeQueryClient()}>
        <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
          <PostSettingsSummary post={post} workspaceId="w1" />
        </NextIntlClientProvider>
      </QueryClientProvider>,
    )
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
  // The content types (they name the options) answer in a second step.
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })

  const text = container.textContent ?? ""
  expect(text).toContain("Lan")
  expect(text).toContain("https://example.com")
  expect(text).toContain(messages.composer.contentTypes.text)
  expect(text).toContain(messages.composer.threadsReplyControl.followers_only)
  expect(text).toContain("Hello there")
  expect(text).not.toContain(messages.composer.options.topicTag)
  expect(text).not.toContain(messages.posts.columns.topic)
})
