import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { FormProvider, useForm } from "react-hook-form"
import { afterEach, describe, expect, test, vi } from "vitest"
import { IgCommentForm } from "@/features/ig-comments/components/ig-comment-form"
import type {
  CreateIgCommentRequest,
  IgCommentVariant,
} from "@/features/ig-comments/schema/action"

/** Echoes the key back so assertions never depend on the English copy. */
vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}))

vi.mock("@/features/flows/provider/flow-hook", () => ({
  useFlowSelectOptions: () => [],
}))

vi.mock("@/features/ai-agents/hooks/use-ai-agents", () => ({
  useAIAgentSelectOptions: () => ({ options: [], isError: false }),
}))

vi.mock("@/features/custom-fields/provider/custom-field-hook", () => ({
  useCustomFieldSelectOptions: () => [],
}))

vi.mock("@/hooks/routing", () => ({
  useWorkspaceId: () => "ws-1",
}))

// The rich-text body isn't under test here (only capability gating is);
// mounting the real Tiptap/ProseMirror editor needs DOM APIs jsdom lacks
// (e.g. Range.getClientRects, elementFromPoint).
vi.mock(
  "@/features/shared/comment-automation/automation-account-field",
  () => ({
    AutomationAccountField: () => null,
    useAccountChoiceMissing: () => false,
  }),
)

vi.mock("@/features/shared/comment-automation/ai-moderation-field", () => ({
  AIModerationField: () => <div data-testid="ai-moderation-field" />,
}))

vi.mock(
  "@/features/ig-comments/provider/ig-comment-posts-store-context",
  () => ({
    useIgCommentPostsStore: (selector: (store: { posts: [] }) => unknown) =>
      selector({ posts: [] }),
  }),
)

vi.mock("@/components/tiptap/tiptap-editor-field", () => ({
  TiptapEditorField: ({ name }: { name: string }) => (
    <div data-testid={`tiptap-${name}`} />
  ),
}))

vi.mock("@chatbotx.io/ui/components/ui/form", async () => {
  const { FormProvider } = await import("react-hook-form")
  return {
    Form: FormProvider,
    FormControl: ({ children }: { children: React.ReactNode }) => children,
    FormField: ({
      render,
    }: {
      render: (props: { field: Record<string, unknown> }) => React.ReactNode
    }) => render({ field: {} }),
    FormDescription: ({ children }: { children: React.ReactNode }) => (
      <p>{children}</p>
    ),
    FormItem: ({ children }: { children: React.ReactNode }) => (
      <div>{children}</div>
    ),
    FormLabel: ({ children }: { children: React.ReactNode }) => (
      <span>{children}</span>
    ),
    FormMessage: () => null,
  }
})

// jsdom ships no ResizeObserver, and Radix measures controls through it.
Object.assign(globalThis, {
  ResizeObserver: class {
    observe = vi.fn()
    unobserve = vi.fn()
    disconnect = vi.fn()
  },
})

const BASE_VALUES: CreateIgCommentRequest = {
  name: "",
  type: "instagram",
  folderId: undefined,
  post: { type: "all", value: [] },
  privateReply: { type: "text", value: "" },
  publicReply: { type: "none", value: null },
  includeKeywords: { type: "all", value: [] },
  excludeKeywords: [],
  excludeKeywordsType: "contain",
  options: {
    replyToNewContactsOnly: false,
    replyOncePerUserPerPost: false,
    likeUserComment: false,
    replyToUsersWhoCommentedOnOtherPosts: true,
    ignoreCommentReplies: true,
    trackUserTags: false,
  },
  hideComments: {
    all: false,
    hasPhoneNumber: false,
    hasImage: false,
    hasVideo: false,
    hasLink: false,
    hasKeywords: false,
    keywords: [],
    showCommentsAfter: "none",
  },
  replyAfter: { type: "immediately", value: 0 },
}

function Harness({
  variant,
  isLive = false,
  likeStored = false,
}: {
  variant: IgCommentVariant
  isLive?: boolean
  likeStored?: boolean
}) {
  const form = useForm<CreateIgCommentRequest>({
    defaultValues: {
      ...BASE_VALUES,
      options: { ...BASE_VALUES.options, likeUserComment: likeStored },
      type: variant,
      post: isLive ? { type: "live", value: [] } : BASE_VALUES.post,
    },
  })

  return (
    <FormProvider {...form}>
      <IgCommentForm
        form={form}
        isSubmitting={false}
        onCancel={() => undefined}
        onSubmit={(e) => e.preventDefault()}
        submitLabel="submit"
        variant={variant}
      />
    </FormProvider>
  )
}

describe("IgCommentForm capability gating", () => {
  let container: HTMLDivElement
  let root: Root

  const renderVariant = (
    variant: IgCommentVariant,
    isLive = false,
    likeStored = false,
  ) => {
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
    act(() => {
      root.render(
        <Harness isLive={isLive} likeStored={likeStored} variant={variant} />,
      )
    })
  }

  afterEach(() => {
    act(() => {
      root.unmount()
    })
    container.remove()
  })

  test("instagram (Instagram Business): hides like-comment entirely, not just disables it", () => {
    renderVariant("instagram")

    expect(container.textContent).not.toContain(
      "instagramCommentAutomation.options.likeUserComment",
    )
  })

  test("instagramFacebook: never offers the like-comment option either", () => {
    renderVariant("instagramFacebook")

    expect(container.textContent).not.toContain(
      "instagramCommentAutomation.options.likeUserComment",
    )
  })

  test.each([
    "instagram",
    "instagramFacebook",
  ] as const)("%s: a rule saved with like on shows it as unavailable", (variant) => {
    renderVariant(variant, false, true)

    expect(container.textContent).toContain(
      "instagramCommentAutomation.options.likeUserCommentUnavailable",
    )
  })

  test("hasImage/hasVideo hide-comment criteria are hidden for both variants (no attachment detection for Instagram)", () => {
    renderVariant("instagram")
    expect(container.textContent).not.toContain(
      "instagramCommentAutomation.hideComments.hasImage",
    )
    expect(container.textContent).not.toContain(
      "instagramCommentAutomation.hideComments.hasVideo",
    )

    act(() => {
      root.unmount()
    })
    container.remove()

    renderVariant("instagramFacebook")
    expect(container.textContent).not.toContain(
      "instagramCommentAutomation.hideComments.hasImage",
    )
    expect(container.textContent).not.toContain(
      "instagramCommentAutomation.hideComments.hasVideo",
    )
  })

  test("offers emoji hiding but never GIF (Instagram exposes no attachment data)", () => {
    renderVariant("instagram")
    expect(container.textContent).toContain(
      "commentAutomation.hideComments.hasEmoji",
    )
    expect(container.textContent).not.toContain(
      "commentAutomation.hideComments.hasGif",
    )
  })

  // Instagram Live is private-reply-only and only while broadcasting, so the
  // form shows the private reply and nothing Meta would reject.
  test.each([
    "instagram",
    "instagramFacebook",
  ] as const)("%s Live: only the private reply and the supported filters", (variant) => {
    renderVariant(variant, true)
    const text = container.textContent ?? ""

    expect(text).toContain("commentAutomation.card.reply")
    expect(text).toContain("instagramCommentAutomation.liveReplyNote")
    expect(text).toContain("instagramCommentAutomation.privateReply")
    expect(text).toContain("instagramCommentAutomation.card.filters")

    expect(text).not.toContain("instagramCommentAutomation.card.targeting")
    expect(text).not.toContain("instagramCommentAutomation.trackCommentsOn")
    expect(text).not.toContain("instagramCommentAutomation.publicReply")
    expect(text).not.toContain(
      "instagramCommentAutomation.options.likeUserComment",
    )
    expect(text).not.toContain(
      "instagramCommentAutomation.options.ignoreCommentReplies",
    )
    expect(text).not.toContain("instagramCommentAutomation.card.replyTiming")
    expect(text).not.toContain("instagramCommentAutomation.card.hideComments")
  })
})
