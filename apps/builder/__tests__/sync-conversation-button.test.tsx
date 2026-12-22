// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import type { ListConversationItemResource } from "@/features/conversations/schema/resource"
import { orpc } from "@/lib/orpc/query"

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string, values?: { count?: number }) =>
    values?.count === undefined ? key : `${key}:${values.count}`,
}))

const toastMocks = vi.hoisted(() => ({
  success: vi.fn(),
  warning: vi.fn(),
  error: vi.fn(),
}))
vi.mock("sonner", () => ({ toast: toastMocks }))

vi.mock("@/hooks/routing", () => ({ useWorkspaceId: () => "ws-1" }))

const syncMessagesMock = vi.fn()
vi.mock(
  "@/features/conversations/actions/sync-conversation-messages.action",
  () => ({
    syncConversationMessagesAction: (...args: unknown[]) =>
      syncMessagesMock(...args),
  }),
)
const refreshProfileMock = vi.fn()
vi.mock("@/features/contacts/actions/refresh-contact-profile.action", () => ({
  refreshContactProfileAction: (...args: unknown[]) =>
    refreshProfileMock(...args),
}))

const applyUpdatedContactMock = vi.fn()
vi.mock("@/features/contacts/hooks/use-auto-refresh-contact-profile", () => ({
  useApplyUpdatedContact: () => applyUpdatedContactMock,
}))

// The real selection rule, spied so the one "messages only" case (a channel
// that reads messages back but has no profile lookup) can be made synthetic.
const newestOnDemandInboxesMock = vi.hoisted(() => vi.fn())
vi.mock(
  "@chatbotx.io/business/contact-profile-rules",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@chatbotx.io/business/contact-profile-rules")
      >()
    return { ...actual, newestOnDemandInboxes: newestOnDemandInboxesMock }
  },
)
const { newestOnDemandInboxes: realNewestOnDemandInboxes } =
  await vi.importActual<
    typeof import("@chatbotx.io/business/contact-profile-rules")
  >("@chatbotx.io/business/contact-profile-rules")

const reloadMessagesMock = vi.fn()
vi.mock("@/features/chat/store/chat-store-provider", () => ({
  useChatStore: <T,>(selector: (state: unknown) => T) =>
    selector({ reloadMessages: reloadMessagesMock }),
}))

const { SyncConversationButton } = await import(
  "@/features/conversations/components/sync-conversation-button"
)

const conversationOf = (
  id: string,
  contactId: string,
  channels: string[],
): ListConversationItemResource =>
  ({
    id,
    contactId,
    contactInboxes: channels.map((channel, index) => ({
      id: `${id}-ci-${index}`,
      channel,
      lastMessageAt: null,
      inbox: { status: "connected" },
    })),
  }) as unknown as ListConversationItemResource

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

describe("SyncConversationButton", () => {
  let container: HTMLDivElement
  let root: Root

  let queryClient: QueryClient
  const render = (conversation: ListConversationItemResource) =>
    act(() => {
      queryClient = new QueryClient()
      root.render(
        <QueryClientProvider client={queryClient}>
          <SyncConversationButton conversation={conversation} />
        </QueryClientProvider>,
      )
    })
  const button = () => container.querySelector("button")
  const click = async () => {
    await act(() => {
      button()?.click()
    })
  }

  beforeEach(() => {
    vi.clearAllMocks()
    newestOnDemandInboxesMock.mockImplementation(realNewestOnDemandInboxes)
    reloadMessagesMock.mockResolvedValue(undefined)
    syncMessagesMock.mockResolvedValue({ data: { importedMessages: 3 } })
    refreshProfileMock.mockResolvedValue({
      data: {
        status: "updated",
        contact: { id: "contact-1", fullName: "Nagy Laszlo Bence" },
        contactInboxId: "conv-1-ci-0",
      },
    })
    ;(
      globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  test("renders nothing for a contact with neither capability", () => {
    render(conversationOf("conv-1", "contact-1", ["webchat"]))
    expect(button()).toBeNull()
  })

  test("a channel that only reads messages syncs messages and keeps its label", async () => {
    newestOnDemandInboxesMock.mockReturnValue([])
    render(conversationOf("conv-1", "contact-1", ["messenger"]))
    expect(button()?.getAttribute("aria-label")).toBe("actions.syncMessages")

    await click()

    expect(syncMessagesMock).toHaveBeenCalledWith("ws-1", {
      conversationId: "conv-1",
    })
    expect(refreshProfileMock).not.toHaveBeenCalled()
    expect(toastMocks.success).toHaveBeenCalledWith(
      "actions.syncMessagesDone:3",
      { description: undefined },
    )
  })

  test("a channel that only has a profile lookup refreshes the contact in explicit mode", async () => {
    render(conversationOf("conv-1", "contact-1", ["telegram"]))
    expect(button()?.getAttribute("aria-label")).toBe("actions.syncContact")

    await click()

    expect(syncMessagesMock).not.toHaveBeenCalled()
    expect(refreshProfileMock).toHaveBeenCalledWith("ws-1", "contact-1", {
      mode: "explicit",
      contactInboxId: "conv-1-ci-0",
    })
    expect(applyUpdatedContactMock).toHaveBeenCalledWith({
      contactId: "contact-1",
      contact: { id: "contact-1", fullName: "Nagy Laszlo Bence" },
      contactInboxId: "conv-1-ci-0",
      language: undefined,
    })
    expect(toastMocks.success).toHaveBeenCalledTimes(1)
  })

  test("both halves run under one spinner and end in one toast", async () => {
    const messages = deferred<unknown>()
    const profile = deferred<unknown>()
    syncMessagesMock.mockReturnValue(messages.promise)
    refreshProfileMock.mockReturnValue(profile.promise)
    render(conversationOf("conv-1", "contact-1", ["instagram"]))
    expect(button()?.getAttribute("aria-label")).toBe(
      "actions.syncMessagesAndContact",
    )

    await click()
    expect(button()?.disabled).toBe(true)

    await act(() => {
      messages.resolve({ data: { importedMessages: 0 } })
    })
    expect(button()?.disabled).toBe(true)
    expect(toastMocks.success).not.toHaveBeenCalled()

    await act(() => {
      profile.resolve({
        data: { status: "skipped", reason: "profileComplete" },
      })
    })
    expect(button()?.disabled).toBe(false)
    expect(toastMocks.success).toHaveBeenCalledTimes(1)
    expect(toastMocks.success).toHaveBeenCalledWith(
      "actions.syncMessagesUpToDate",
      { description: "actions.syncContactUpToDate" },
    )
    expect(reloadMessagesMock).toHaveBeenCalledWith(
      "ws-1",
      "conv-1",
      expect.any(Number),
    )
  })

  test("a failed half is reported without hiding the other half's success", async () => {
    refreshProfileMock.mockResolvedValue({ data: { status: "failed" } })
    render(conversationOf("conv-1", "contact-1", ["instagram"]))

    await click()

    expect(toastMocks.warning).toHaveBeenCalledTimes(1)
    expect(toastMocks.warning).toHaveBeenCalledWith(
      "actions.syncContactFailed",
      {
        description: "actions.syncMessagesDone:3",
      },
    )
    expect(toastMocks.success).not.toHaveBeenCalled()
    expect(toastMocks.error).not.toHaveBeenCalled()
  })

  test("a failed facts read is the third line of the one toast, besides the profile's", async () => {
    refreshProfileMock.mockResolvedValue({
      data: {
        status: "skipped",
        reason: "profileComplete",
        profileFacts: { status: "failed", contactInboxId: "conv-1-ci-0" },
      },
    })
    render(conversationOf("conv-1", "contact-1", ["instagram"]))

    await click()

    expect(toastMocks.warning).toHaveBeenCalledTimes(1)
    const [title, options] = toastMocks.warning.mock.calls[0] ?? []
    expect(title).toBe("actions.syncContactFactsFailed")
    // Two other halves: one line each, never run together.
    expect(renderToStaticMarkup(options.description)).toBe(
      '<ul class="list-disc ps-4"><li>actions.syncMessagesDone:3</li><li>actions.syncContactUpToDate</li></ul>',
    )
    expect(toastMocks.success).not.toHaveBeenCalled()
  })

  test.each([
    {
      status: "updated",
      channel: "instagram",
      followerCount: 7,
      others: [
        { contactInboxId: "other", followsBusiness: null, followerCount: null },
      ],
      toast: [
        "actions.syncMessagesDone:3",
        { description: "actions.syncContactCoolingDown" },
      ],
    },
    // Another refresh just stored them: the current values replace stale cached ones.
    {
      status: "recentlyRefreshed",
      channel: "zalo",
      followerCount: null,
      others: [],
      toast: ["actions.syncContactCoolingDown", { description: undefined }],
    },
  ])("$status channel facts replace the cached ones of that inbox, keep the others, and add no toast line", async ({
    status,
    channel,
    followerCount,
    toast,
    others,
  }) => {
    const contactKey = orpc.contactsAPIs.getContactAuthenticatedAPI.queryKey({
      input: { workspaceId: "ws-1", contactId: "contact-1" },
    })
    refreshProfileMock.mockResolvedValue({
      data: {
        status: "skipped",
        reason: "coolingDown",
        profileFacts: {
          status,
          contactInboxId: "conv-1-ci-0",
          followsBusiness: true,
          followerCount,
        },
      },
    })
    render(conversationOf("conv-1", "contact-1", [channel]))
    queryClient.setQueryData(contactKey, {
      id: "contact-1",
      contactInboxProfiles: [
        {
          contactInboxId: "conv-1-ci-0",
          followsBusiness: false,
          followerCount: 1,
        },
        ...others,
      ],
    } as never)
    const invalidate = vi.spyOn(queryClient, "invalidateQueries")

    await click()

    // The replaced inbox moves last: the others keep their order.
    expect(
      (
        queryClient.getQueryData(contactKey) as {
          contactInboxProfiles: unknown[]
        }
      ).contactInboxProfiles,
    ).toEqual([
      ...others,
      { contactInboxId: "conv-1-ci-0", followsBusiness: true, followerCount },
    ])
    expect(invalidate).toHaveBeenCalledWith({ queryKey: contactKey })
    expect(toastMocks.success).toHaveBeenCalledWith(...toast)
    expect(toastMocks.warning).not.toHaveBeenCalled()
    expect(toastMocks.error).not.toHaveBeenCalled()
  })

  test("when both halves fail it is one error toast in the member's language, never the server's raw message", async () => {
    syncMessagesMock.mockResolvedValue({
      serverError: "(#100) raw channel error text",
    })
    refreshProfileMock.mockRejectedValue(new Error("network"))
    render(conversationOf("conv-1", "contact-1", ["instagram"]))

    await click()

    expect(toastMocks.error).toHaveBeenCalledTimes(1)
    expect(toastMocks.error).toHaveBeenCalledWith(
      "actions.syncMessagesFailed",
      { description: "actions.syncContactFailed" },
    )
  })

  test.each([
    ["coolingDown", "actions.syncContactCoolingDown", false],
    ["channelNotCapable", "actions.syncContactUnavailable", true],
  ] as const)("a %s skip is worded plainly", async (reason, line, isProblem) => {
    refreshProfileMock.mockResolvedValue({
      data: { status: "skipped", reason },
    })
    render(conversationOf("conv-1", "contact-1", ["telegram"]))

    await click()

    const toastFn = isProblem ? toastMocks.error : toastMocks.success
    expect(toastFn).toHaveBeenCalledWith(line, { description: undefined })
  })

  test("an unavailable channel is a problem, not a success", async () => {
    refreshProfileMock.mockResolvedValue({ data: { status: "unavailable" } })
    render(conversationOf("conv-1", "contact-1", ["telegram"]))

    await click()

    expect(toastMocks.error).toHaveBeenCalledWith(
      "actions.syncContactUnavailable",
      { description: undefined },
    )
  })

  test("switching conversation mid-sync updates the contact that was synced, and leaves the next conversation clickable", async () => {
    const profile = deferred<unknown>()
    refreshProfileMock.mockReturnValue(profile.promise)
    render(conversationOf("conv-1", "contact-1", ["telegram"]))
    await click()
    expect(button()?.disabled).toBe(true)

    render(conversationOf("conv-2", "contact-2", ["telegram"]))
    expect(button()?.disabled).toBe(false)

    await act(() => {
      profile.resolve({
        data: {
          status: "updated",
          contact: { id: "contact-1", fullName: "Nagy Laszlo Bence" },
          contactInboxId: "conv-1-ci-0",
        },
      })
    })

    expect(applyUpdatedContactMock).toHaveBeenCalledTimes(1)
    expect(applyUpdatedContactMock.mock.calls[0]?.[0].contactId).toBe(
      "contact-1",
    )
    expect(button()?.disabled).toBe(false)
  })
})
