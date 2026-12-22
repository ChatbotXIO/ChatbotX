// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import type { ContactResource } from "@/features/contacts/schema/resource"
import { orpc } from "@/lib/orpc/query"

vi.mock("@chatbotx.io/business/contact-profile-rules", () => ({
  FULL_NAME_LOOKUP_CLAIM_SECONDS: 24 * 60 * 60,
  hasEmptyProfileName: () => false,
  isMissingLateProfileDetails: () => false,
  newestOnDemandInboxes: () => [],
}))
vi.mock("@/features/contacts/actions/refresh-contact-profile.action", () => ({
  refreshContactProfileAction: vi.fn(),
}))

vi.mock("@/hooks/routing", () => ({ useWorkspaceId: () => "ws-1" }))

const updateContactMock = vi.fn()
const fillContactInboxLanguageMock = vi.fn()
vi.mock("@/features/chat/store/chat-store-provider", () => ({
  useChatStore: <T,>(selector: (state: unknown) => T) =>
    selector({
      updateContact: updateContactMock,
      fillContactInboxLanguage: fillContactInboxLanguageMock,
    }),
}))

const { applyUpdatedContact, useApplyUpdatedContact } = await import(
  "@/features/contacts/hooks/use-auto-refresh-contact-profile"
)

const contact = (id: string, fullName: string) =>
  ({ id, fullName }) as ContactResource

describe("applyUpdatedContact", () => {
  test("patches the store and the language, and the panel only when it is handed one", () => {
    const setContactData = vi.fn()
    const onProfileUpdated = vi.fn()
    const deps = {
      updateContact: updateContactMock,
      fillContactInboxLanguage: fillContactInboxLanguageMock,
    }
    const updated = {
      contactId: "c-1",
      contact: contact("c-1", "Nagy Laszlo Bence"),
      contactInboxId: "ci-1",
      language: "vi",
    }

    applyUpdatedContact(updated, deps)
    expect(updateContactMock).toHaveBeenCalledWith("c-1", updated.contact)
    expect(fillContactInboxLanguageMock).toHaveBeenCalledWith("ci-1", "vi")
    expect(setContactData).not.toHaveBeenCalled()

    applyUpdatedContact(updated, { ...deps, setContactData, onProfileUpdated })
    const updater = setContactData.mock.calls[0]?.[0]
    expect(
      updater({ id: "c-1", fullName: "Bence Nagy", gender: "male" }),
    ).toEqual({ id: "c-1", fullName: "Nagy Laszlo Bence", gender: "male" })
    expect(updater(null)).toBeNull()
    expect(onProfileUpdated).toHaveBeenCalledWith("c-1")
  })
})

describe("applyUpdatedContact: avatar", () => {
  const apply = (avatar: string | null) => {
    const setContactData = vi.fn()
    applyUpdatedContact(
      {
        contactId: "c-1",
        contact: {
          id: "c-1",
          fullName: "Nagy Laszlo Bence",
          avatar,
        } as ContactResource,
      },
      {
        updateContact: updateContactMock,
        fillContactInboxLanguage: fillContactInboxLanguageMock,
        setContactData,
      },
    )
    return {
      stored: updateContactMock.mock.calls.at(-1)?.[1],
      panel: setContactData.mock.calls[0]?.[0]({
        id: "c-1",
        avatar: "https://proxy/shown.jpg",
      }),
    }
  }

  test.each([
    ["no avatar", null],
    ["the no-avatar marker", "public/img/no_avatar.jpg?time=1700000000000"],
  ])("keeps the shown avatar when the returned one is %s", (_name, avatar) => {
    const { stored, panel } = apply(avatar)
    expect(stored).not.toHaveProperty("avatar")
    expect(stored).toMatchObject({ fullName: "Nagy Laszlo Bence" })
    expect(panel.avatar).toBe("https://proxy/shown.jpg")
    expect(panel.fullName).toBe("Nagy Laszlo Bence")
  })

  test("a real new avatar replaces the shown one", () => {
    const { stored, panel } = apply("https://cdn/new.jpg")
    expect(stored.avatar).toBe("https://cdn/new.jpg")
    expect(panel.avatar).toBe("https://cdn/new.jpg")
  })
})

describe("useApplyUpdatedContact", () => {
  let container: HTMLDivElement
  let root: Root
  let queryClient: QueryClient
  let apply: ReturnType<typeof useApplyUpdatedContact>

  const keyOf = (contactId: string) =>
    orpc.contactsAPIs.getContactAuthenticatedAPI.queryKey({
      input: { workspaceId: "ws-1", contactId },
    })

  function Host() {
    apply = useApplyUpdatedContact()
    return null
  }

  beforeEach(() => {
    vi.clearAllMocks()
    ;(
      globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true
    queryClient = new QueryClient()
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
    act(() => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <Host />
        </QueryClientProvider>,
      )
    })
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  test("patches the cached panel of that contact only, never creating one, and invalidates the lists", async () => {
    queryClient.setQueryData(keyOf("c-1"), {
      id: "c-1",
      fullName: "Bence Nagy",
    } as never)
    const invalidate = vi.spyOn(queryClient, "invalidateQueries")

    await act(async () => {
      await apply({
        contactId: "c-1",
        contact: contact("c-1", "Nagy Laszlo Bence"),
      })
      await apply({ contactId: "c-2", contact: contact("c-2", "Someone") })
    })

    expect(queryClient.getQueryData(keyOf("c-1"))).toEqual({
      id: "c-1",
      fullName: "Nagy Laszlo Bence",
    })
    expect(queryClient.getQueryData(keyOf("c-2"))).toBeUndefined()
    expect(updateContactMock).toHaveBeenCalledTimes(2)
    const invalidatedKeys = invalidate.mock.calls.map(
      ([filters]) => filters?.queryKey,
    )
    expect(invalidatedKeys).toContainEqual(keyOf("c-1"))
    expect(invalidatedKeys).toContainEqual(
      orpc.contactsAPIs.listContactsByPOSTAuthenticatedAPI.key(),
    )
  })
})
