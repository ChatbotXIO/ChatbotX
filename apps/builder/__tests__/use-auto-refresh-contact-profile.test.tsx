// @vitest-environment jsdom

import { act, StrictMode } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import type { SetContactData } from "@/features/contacts/hooks/use-auto-refresh-contact-profile"

// ---------------------------------------------------------------------------
// useAutoRefreshContactProfile — selects the newest on-demand-capable inbox
// for a nameless contact, fires refreshContactProfileAction directly (not
// via useAction — see the hook's own doc comment for why: a single
// useAction instance reused across contacts as `conversation` changes would
// let next-safe-action's newer-request-wins tracking silently drop an
// earlier in-flight attempt's result) at most once per contactId per mount,
// and patches the store + panel contactData only on a status:"updated"
// result — independent of any other attempt's order or in-flight state. See
// .superpowers/sdd/2026-08-31-messenger-ctm-profile-backfill/task-3-brief.md
// ---------------------------------------------------------------------------

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}))

const toastMocks = { error: vi.fn(), success: vi.fn() }
vi.mock("sonner", () => ({ toast: toastMocks }))

const refreshContactProfileActionMock = vi.fn()
vi.mock("@/features/contacts/actions/refresh-contact-profile.action", () => ({
  refreshContactProfileAction: (...args: unknown[]) =>
    refreshContactProfileActionMock(...args),
}))

vi.mock(
  "@chatbotx.io/business/contact-profile-rules",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@chatbotx.io/business/contact-profile-rules")
    >()),
    hasOnDemandProfileApi: (channel: string) =>
      channel === "messenger" ||
      channel === "instagram" ||
      channel === "zalo" ||
      channel === "telegram",
    isMissingLateProfileDetails: (
      channel: string,
      contact: { gender?: string | null },
    ) => channel === "messenger" && contact.gender === null,
  }),
)

const updateContactMock = vi.fn()
const fillContactInboxLanguageMock = vi.fn()
vi.mock("@/features/chat/store/chat-store-provider", () => ({
  useChatStore: <T,>(
    selector: (state: {
      updateContact: typeof updateContactMock
      fillContactInboxLanguage: typeof fillContactInboxLanguageMock
    }) => T,
  ) =>
    selector({
      updateContact: updateContactMock,
      fillContactInboxLanguage: fillContactInboxLanguageMock,
    }),
}))

const { useAutoRefreshContactProfile } = await import(
  "@/features/contacts/hooks/use-auto-refresh-contact-profile"
)

type TestContact = {
  id: string
  avatar?: string | null
  firstName: string | null
  lastName: string | null
  fullName?: string | null
  gender?: string | null
  hasStoredFullName?: boolean
}
type TestContactInbox = {
  id: string
  channel: string
  lastIncomingMessageAt?: string | null
  lastMessageAt: string | null
}
type TestConversation = {
  id: string
  contactId: string
  contact: TestContact | null
  contactInboxes: TestContactInbox[]
}

const namelessContact = (id: string): TestContact => ({
  id,
  avatar: null,
  firstName: null,
  lastName: null,
  fullName: null,
})

const conversation = (
  overrides: Partial<TestConversation> & { contactId: string },
): TestConversation => ({
  id: `conv-${overrides.contactId}`,
  contact: namelessContact(overrides.contactId),
  contactInboxes: [],
  ...overrides,
})

// A promise the test controls the settlement of, to simulate an in-flight
// server action call.
function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

function HookHost({
  workspaceId,
  conv,
  setContactData,
  onProfileUpdated,
}: {
  workspaceId: string
  conv: TestConversation | null
  setContactData: SetContactData
  onProfileUpdated?: (contactId: string) => void
}) {
  useAutoRefreshContactProfile({
    workspaceId,
    // The hook only reads `contact`/`contactId`/`contactInboxes`, so this
    // narrow fixture shape stands in for the full ListConversationItemResource.
    conversation: conv as unknown as Parameters<
      typeof useAutoRefreshContactProfile
    >[0]["conversation"],
    setContactData,
    onProfileUpdated,
  })
  return null
}

describe("useAutoRefreshContactProfile", () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
    refreshContactProfileActionMock.mockReset()
    // Default: a never-resolving promise, so tests that don't care about the
    // result don't need to handle settlement.
    refreshContactProfileActionMock.mockReturnValue(
      new Promise(() => undefined),
    )
    updateContactMock.mockClear()
    fillContactInboxLanguageMock.mockClear()
    toastMocks.error.mockClear()
    toastMocks.success.mockClear()
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
    container.remove()
  })

  function render(conv: TestConversation | null, setContactData = vi.fn()) {
    act(() => {
      root.render(
        <HookHost
          conv={conv}
          setContactData={setContactData}
          workspaceId="ws-1"
        />,
      )
    })
    return setContactData
  }

  function renderWithOnUpdated(
    conv: TestConversation | null,
    onProfileUpdated: (contactId: string) => void,
    setContactData = vi.fn(),
  ) {
    act(() => {
      root.render(
        <HookHost
          conv={conv}
          onProfileUpdated={onProfileUpdated}
          setContactData={setContactData}
          workspaceId="ws-1"
        />,
      )
    })
    return setContactData
  }

  // React (with reactStrictMode: true, apps/builder/next.config.ts)
  // double-invokes effects on initial mount in dev — setup, cleanup, setup —
  // which the plain `render()` helper above never exercises (a bare
  // createRoot().render() only single-invokes). Wrapping in <StrictMode>
  // reproduces that double-invocation so a regression like a cleanup-only
  // isMountedRef (never re-armed on the second setup) shows up here.
  function renderStrict(
    conv: TestConversation | null,
    setContactData = vi.fn(),
  ) {
    act(() => {
      root.render(
        <StrictMode>
          <HookHost
            conv={conv}
            setContactData={setContactData}
            workspaceId="ws-1"
          />
        </StrictMode>,
      )
    })
    return setContactData
  }

  test("fires once for a nameless messenger contact", () => {
    render(
      conversation({
        contactId: "contact-1",
        contactInboxes: [
          { id: "ci-1", channel: "messenger", lastMessageAt: null },
        ],
      }),
    )

    expect(refreshContactProfileActionMock).toHaveBeenCalledTimes(1)
    expect(refreshContactProfileActionMock).toHaveBeenCalledWith(
      "ws-1",
      "contact-1",
      { contactInboxId: "ci-1" },
    )
  })

  test("does not fire for a contact with either name present", () => {
    render(
      conversation({
        contactId: "contact-2",
        contact: {
          id: "contact-2",
          firstName: "Jane",
          lastName: null,
          fullName: "Jane",
        },
        contactInboxes: [
          { id: "ci-2", channel: "messenger", lastMessageAt: null },
        ],
      }),
    )

    expect(refreshContactProfileActionMock).not.toHaveBeenCalled()
  })

  const namedWithoutGender = (lastIncomingMessageAt: string | null) =>
    conversation({
      contactId: "contact-details",
      contact: {
        id: "contact-details",
        firstName: "Jane",
        lastName: null,
        fullName: "Jane",
        gender: null,
      },
      contactInboxes: [
        {
          id: "ci-details",
          channel: "messenger",
          lastMessageAt: null,
          lastIncomingMessageAt,
        },
      ],
    })

  test("fires for a named contact without details who has written to the page", () => {
    render(namedWithoutGender("2026-12-17T01:55:40Z"))

    expect(refreshContactProfileActionMock).toHaveBeenCalledTimes(1)
  })

  test("uses the Messenger inbox even when another channel is newer", () => {
    const conv = namedWithoutGender("2026-12-17T01:55:40Z")
    render({
      ...conv,
      contactInboxes: [
        ...conv.contactInboxes,
        {
          id: "ci-instagram",
          channel: "instagram",
          lastMessageAt: "2026-12-18T00:00:00Z",
          lastIncomingMessageAt: "2026-12-18T00:00:00Z",
        },
      ],
    })

    expect(refreshContactProfileActionMock).toHaveBeenCalledWith(
      "ws-1",
      "contact-details",
      { contactInboxId: "ci-details" },
    )
  })

  describe("a named contact without a stored full name", () => {
    const withFlag = (
      hasStoredFullName: boolean | undefined,
      overrides: Partial<TestContact> = {},
      channel = "messenger",
    ) =>
      conversation({
        contactId: "contact-full",
        contact: {
          id: "contact-full",
          firstName: "Jane",
          lastName: null,
          fullName: "Jane",
          gender: "female",
          hasStoredFullName,
          ...overrides,
        },
        contactInboxes: [
          { id: "ci-full", channel, lastMessageAt: "2026-12-17T01:55:40Z" },
        ],
      })

    test("fires when the contact is known to have none, even if it never wrote", () => {
      render(withFlag(false))

      expect(refreshContactProfileActionMock).toHaveBeenCalledWith(
        "ws-1",
        "contact-full",
        { contactInboxId: "ci-full" },
      )
    })

    test.each([
      ["has one", true, "messenger"],
      ["is unknown (field absent)", undefined, "messenger"],
      ["is on a channel that gives no full name", false, "telegram"],
    ])("does not fire when it %s", (_case, flag, channel) => {
      render(withFlag(flag, {}, channel))

      expect(refreshContactProfileActionMock).not.toHaveBeenCalled()
    })

    test("late details come first, in their own inbox; the full name uses the newest inbox", () => {
      const instagramNewer = {
        id: "ci-instagram",
        channel: "instagram",
        lastMessageAt: "2026-12-18T00:00:00Z",
      }
      const messenger = {
        id: "ci-messenger",
        channel: "messenger",
        lastMessageAt: "2026-12-17T00:00:00Z",
        lastIncomingMessageAt: "2026-12-17T00:00:00Z",
      }
      const base = withFlag(false, { gender: null })
      render({ ...base, contactInboxes: [instagramNewer, messenger] })

      expect(refreshContactProfileActionMock).toHaveBeenCalledWith(
        "ws-1",
        "contact-full",
        { contactInboxId: "ci-messenger" },
      )
    })

    test("asks again only after 24 hours when the full name is the only reason", () => {
      vi.useFakeTimers()
      try {
        const conv = withFlag(false)
        render(conv)
        vi.advanceTimersByTime(5 * 60 * 1000)
        render({ ...conv })
        expect(refreshContactProfileActionMock).toHaveBeenCalledTimes(1)

        vi.advanceTimersByTime(24 * 60 * 60 * 1000 - 5 * 60 * 1000)
        render({ ...conv })
        expect(refreshContactProfileActionMock).toHaveBeenCalledTimes(2)
      } finally {
        vi.useRealTimers()
      }
    })

    test("a nameless contact keeps its own reason and inbox", () => {
      render({
        ...withFlag(false, { firstName: null, fullName: null }),
        contactInboxes: [
          { id: "ci-full", channel: "messenger", lastMessageAt: null },
        ],
      })

      expect(refreshContactProfileActionMock).toHaveBeenCalledTimes(1)
    })
  })

  test("does not fire for one who only commented or clicked an ad", () => {
    render(namedWithoutGender(null))

    expect(refreshContactProfileActionMock).not.toHaveBeenCalled()
  })

  test("tries a still incomplete contact again only after 5 minutes", () => {
    vi.useFakeTimers()
    try {
      const conv = namedWithoutGender("2026-12-17T01:55:40Z")
      render(conv)
      vi.advanceTimersByTime(5 * 60 * 1000 - 1)
      render({ ...conv })
      expect(refreshContactProfileActionMock).toHaveBeenCalledTimes(1)

      vi.advanceTimersByTime(1)
      render({ ...conv })
      expect(refreshContactProfileActionMock).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })

  test("does not fire for a non-capable channel", () => {
    render(
      conversation({
        contactId: "contact-3",
        contactInboxes: [
          { id: "ci-3", channel: "whatsapp", lastMessageAt: null },
        ],
      }),
    )

    expect(refreshContactProfileActionMock).not.toHaveBeenCalled()
  })

  test("does not fire and does not throw for an unknown/legacy channel string", () => {
    render(
      conversation({
        contactId: "contact-legacy",
        contactInboxes: [
          { id: "ci-legacy", channel: "legacy", lastMessageAt: null },
        ],
      }),
    )

    expect(refreshContactProfileActionMock).not.toHaveBeenCalled()
  })

  test("with two messenger inboxes, picks the most recent lastMessageAt and does not fall back when the action returns failed", async () => {
    const { promise, resolve } = deferred<{ data: { status: string } }>()
    refreshContactProfileActionMock.mockReturnValueOnce(promise)

    render(
      conversation({
        contactId: "contact-4",
        contactInboxes: [
          {
            id: "ci-older",
            channel: "messenger",
            lastMessageAt: "2026-01-01T00:00:00Z",
          },
          {
            id: "ci-newer",
            channel: "messenger",
            lastMessageAt: "2026-06-01T00:00:00Z",
          },
        ],
      }),
    )

    expect(refreshContactProfileActionMock).toHaveBeenCalledTimes(1)
    expect(refreshContactProfileActionMock).toHaveBeenCalledWith(
      "ws-1",
      "contact-4",
      { contactInboxId: "ci-newer" },
    )

    await act(async () => {
      resolve({ data: { status: "failed" } })
      await Promise.resolve()
    })

    // No retry against the older inbox — a failed attempt is never retried
    // on a different inbox.
    expect(refreshContactProfileActionMock).toHaveBeenCalledTimes(1)
    expect(updateContactMock).not.toHaveBeenCalled()
  })

  test("does not re-fire on re-render or on returning to the same conversation while mounted", () => {
    const conv1 = conversation({
      contactId: "contact-5",
      contactInboxes: [
        { id: "ci-5", channel: "messenger", lastMessageAt: null },
      ],
    })
    const conv2 = conversation({
      contactId: "contact-6",
      contact: {
        id: "contact-6",
        firstName: "Bob",
        lastName: null,
        fullName: "Bob",
      },
      contactInboxes: [
        { id: "ci-6", channel: "messenger", lastMessageAt: null },
      ],
    })

    render(conv1)
    expect(refreshContactProfileActionMock).toHaveBeenCalledTimes(1)

    // Re-render with the same conversation (new object reference).
    render({ ...conv1 })
    expect(refreshContactProfileActionMock).toHaveBeenCalledTimes(1)

    // Switch to a different (non-eligible) conversation, then back.
    render(conv2)
    expect(refreshContactProfileActionMock).toHaveBeenCalledTimes(1)
    render({ ...conv1 })
    expect(refreshContactProfileActionMock).toHaveBeenCalledTimes(1)
  })

  test("re-fires after a remount", () => {
    const conv = conversation({
      contactId: "contact-7",
      contactInboxes: [
        { id: "ci-7", channel: "messenger", lastMessageAt: null },
      ],
    })

    render(conv)
    expect(refreshContactProfileActionMock).toHaveBeenCalledTimes(1)

    act(() => {
      root.unmount()
    })
    container.remove()
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
    refreshContactProfileActionMock.mockClear()
    refreshContactProfileActionMock.mockReturnValue(
      new Promise(() => undefined),
    )

    render(conv)
    expect(refreshContactProfileActionMock).toHaveBeenCalledTimes(1)
  })

  test("on updated, patches both the store conversation(s) and the panel contactData", async () => {
    const { promise, resolve } = deferred<{
      data: { status: string; contact?: unknown }
    }>()
    refreshContactProfileActionMock.mockReturnValueOnce(promise)

    const setContactData = render(
      conversation({
        contactId: "contact-8",
        contactInboxes: [
          { id: "ci-8", channel: "messenger", lastMessageAt: null },
        ],
      }),
    )

    const updatedContact = {
      id: "contact-8",
      avatar: "avatars/contact-8.png",
      firstName: "Jane",
      lastName: "Doe",
      fullName: "Jane",
    }

    await act(async () => {
      resolve({ data: { status: "updated", contact: updatedContact } })
      await Promise.resolve()
    })

    expect(updateContactMock).toHaveBeenCalledWith("contact-8", updatedContact)
    expect(setContactData).toHaveBeenCalledTimes(1)
    const updater = setContactData.mock.calls[0]?.[0] as (
      prev: unknown,
    ) => unknown
    const prev = { id: "contact-8", avatar: null, tags: [] }
    expect(updater(prev)).toEqual({ ...prev, ...updatedContact })
    // Nothing was stored on the inbox, so its language is left alone.
    expect(fillContactInboxLanguageMock).not.toHaveBeenCalled()
    expect(toastMocks.error).not.toHaveBeenCalled()
    expect(toastMocks.success).not.toHaveBeenCalled()
  })

  test("on updated while still the active contact, calls onProfileUpdated with the contactId (convergence re-fetch trigger)", async () => {
    const { promise, resolve } = deferred<{
      data: { status: string; contact?: unknown; language?: string }
    }>()
    refreshContactProfileActionMock.mockReturnValueOnce(promise)
    const onProfileUpdated = vi.fn()

    renderWithOnUpdated(
      conversation({
        contactId: "contact-9",
        contactInboxes: [
          { id: "ci-9", channel: "messenger", lastMessageAt: null },
        ],
      }),
      onProfileUpdated,
    )

    await act(async () => {
      resolve({
        data: {
          status: "updated",
          contact: { id: "contact-9" },
          language: "vi",
        },
      })
      await Promise.resolve()
    })

    expect(fillContactInboxLanguageMock).toHaveBeenCalledWith("ci-9", "vi")
    expect(onProfileUpdated).toHaveBeenCalledTimes(1)
    expect(onProfileUpdated).toHaveBeenCalledWith("contact-9")
  })

  test("on updated after the panel switched to another contact, does NOT call onProfileUpdated (stale attempt)", async () => {
    const { promise, resolve } = deferred<{
      data: { status: string; contact?: unknown }
    }>()
    refreshContactProfileActionMock.mockReturnValueOnce(promise)
    const onProfileUpdated = vi.fn()

    const convA = conversation({
      contactId: "contact-a3",
      contactInboxes: [
        { id: "ci-a3", channel: "messenger", lastMessageAt: null },
      ],
    })
    const convB = conversation({
      contactId: "contact-b3",
      contact: {
        id: "contact-b3",
        firstName: "Present",
        lastName: null,
        fullName: "Present",
      },
      contactInboxes: [
        { id: "ci-b3", channel: "messenger", lastMessageAt: null },
      ],
    })

    renderWithOnUpdated(convA, onProfileUpdated)
    renderWithOnUpdated(convB, onProfileUpdated)

    await act(async () => {
      resolve({
        data: { status: "updated", contact: { id: "contact-a3" } },
      })
      await Promise.resolve()
    })

    expect(onProfileUpdated).not.toHaveBeenCalled()
  })

  test.each([
    "skipped",
    "unavailable",
    "failed",
  ] as const)("on %s, nothing changes and no toast", async (status) => {
    const { promise, resolve } = deferred<{
      data: { status: string; reason?: string }
    }>()
    refreshContactProfileActionMock.mockReturnValueOnce(promise)

    const setContactData = render(
      conversation({
        contactId: `contact-status-${status}`,
        contactInboxes: [
          { id: `ci-${status}`, channel: "messenger", lastMessageAt: null },
        ],
      }),
    )

    await act(async () => {
      resolve(
        status === "skipped"
          ? { data: { status, reason: "profileComplete" } }
          : { data: { status } },
      )
      await Promise.resolve()
    })

    expect(updateContactMock).not.toHaveBeenCalled()
    expect(setContactData).not.toHaveBeenCalled()
    // Nothing was stored on the inbox, so its language is left alone.
    expect(fillContactInboxLanguageMock).not.toHaveBeenCalled()
    expect(toastMocks.error).not.toHaveBeenCalled()
    expect(toastMocks.success).not.toHaveBeenCalled()
  })

  test("transport failure (rejected promise) is swallowed silently — no state update, no unhandled rejection", async () => {
    const unhandledRejections: unknown[] = []
    const onUnhandledRejection = (reason: unknown) => {
      unhandledRejections.push(reason)
    }
    process.on("unhandledRejection", onUnhandledRejection)

    let rejectAction!: (reason: unknown) => void
    const promise = new Promise((_resolve, reject) => {
      rejectAction = reject
    })
    refreshContactProfileActionMock.mockReturnValueOnce(promise)

    const setContactData = render(
      conversation({
        contactId: "contact-transport-fail",
        contactInboxes: [
          {
            id: "ci-transport-fail",
            channel: "messenger",
            lastMessageAt: null,
          },
        ],
      }),
    )

    try {
      await act(async () => {
        rejectAction(new Error("network error"))
        // Flush the microtask queue so `.catch()` runs — an unhandled
        // rejection (if the fix regresses) would surface on this same tick.
        await Promise.resolve()
        await Promise.resolve()
      })
    } finally {
      process.off("unhandledRejection", onUnhandledRejection)
    }

    expect(updateContactMock).not.toHaveBeenCalled()
    expect(setContactData).not.toHaveBeenCalled()
    expect(unhandledRejections).toHaveLength(0)
  })

  test("two overlapping attempts (A then B before A resolves): the store is patched for both, but the panel (now showing B) is only patched for B — A's result is stale for the panel", async () => {
    const deferredA = deferred<{
      data: { status: string; contact?: unknown }
    }>()
    const deferredB = deferred<{
      data: { status: string; contact?: unknown }
    }>()
    refreshContactProfileActionMock
      .mockReturnValueOnce(deferredA.promise)
      .mockReturnValueOnce(deferredB.promise)

    const setContactData = vi.fn()
    const convA = conversation({
      contactId: "contact-a",
      contactInboxes: [
        { id: "ci-a", channel: "messenger", lastMessageAt: null },
      ],
    })
    const convB = conversation({
      contactId: "contact-b",
      contactInboxes: [
        { id: "ci-b", channel: "messenger", lastMessageAt: null },
      ],
    })

    // Open contact A — its refresh starts and stays in flight.
    render(convA, setContactData)
    expect(refreshContactProfileActionMock).toHaveBeenCalledTimes(1)

    // Switch to contact B before A resolves — B's refresh starts too. The
    // panel now shows B, so `activeContactIdRef` moves off A.
    render(convB, setContactData)
    expect(refreshContactProfileActionMock).toHaveBeenCalledTimes(2)

    const contactA = {
      id: "contact-a",
      firstName: "Alice",
      lastName: null,
      fullName: "Alice",
    }
    const contactB = {
      id: "contact-b",
      firstName: "Bob",
      lastName: null,
      fullName: "Bob",
    }

    // B resolves first (a real Graph/Telegram round trip has no fixed
    // ordering) — panel is still showing B, so both store and panel are
    // patched.
    await act(async () => {
      deferredB.resolve({ data: { status: "updated", contact: contactB } })
      await Promise.resolve()
    })
    expect(updateContactMock).toHaveBeenCalledWith("contact-b", contactB)

    // A resolves AFTER the switch — the store is still patched (it's keyed
    // by contactId, independent of the panel), but the panel must NOT be
    // overwritten with A's data since it has already moved on to B.
    await act(async () => {
      deferredA.resolve({ data: { status: "updated", contact: contactA } })
      await Promise.resolve()
    })
    expect(updateContactMock).toHaveBeenCalledWith("contact-a", contactA)

    expect(updateContactMock).toHaveBeenCalledTimes(2)
    // Only B's result reaches the panel-local patch.
    expect(setContactData).toHaveBeenCalledTimes(1)
    const updater = setContactData.mock.calls[0]?.[0] as (
      prev: unknown,
    ) => unknown
    const prev = { id: "contact-b", avatar: null, tags: [] }
    expect(updater(prev)).toEqual({ ...prev, ...contactB })
  })

  test("two overlapping attempts (A then B), A resolves BEFORE the switch: the panel is patched for A while it is still showing A", async () => {
    const deferredA = deferred<{
      data: { status: string; contact?: unknown }
    }>()
    refreshContactProfileActionMock.mockReturnValueOnce(deferredA.promise)

    const setContactData = vi.fn()
    const convA = conversation({
      contactId: "contact-a2",
      contactInboxes: [
        { id: "ci-a2", channel: "messenger", lastMessageAt: null },
      ],
    })
    const convB = conversation({
      contactId: "contact-b2",
      contact: {
        id: "contact-b2",
        firstName: "Present",
        lastName: null,
        fullName: "Present",
      },
      contactInboxes: [
        { id: "ci-b2", channel: "messenger", lastMessageAt: null },
      ],
    })

    // Open contact A — its refresh starts and stays in flight.
    render(convA, setContactData)
    expect(refreshContactProfileActionMock).toHaveBeenCalledTimes(1)

    const contactA = {
      id: "contact-a2",
      firstName: "Alice",
      lastName: null,
      fullName: "Alice",
    }

    // A resolves while the panel is STILL showing A.
    await act(async () => {
      deferredA.resolve({ data: { status: "updated", contact: contactA } })
      await Promise.resolve()
    })
    expect(updateContactMock).toHaveBeenCalledWith("contact-a2", contactA)
    expect(setContactData).toHaveBeenCalledTimes(1)
    const updater = setContactData.mock.calls[0]?.[0] as (
      prev: unknown,
    ) => unknown
    const prev = { id: "contact-a2", avatar: null, tags: [] }
    expect(updater(prev)).toEqual({ ...prev, ...contactA })

    // Switch to B (already named — not eligible for a new attempt) — no
    // further patches should occur.
    render(convB, setContactData)
    expect(refreshContactProfileActionMock).toHaveBeenCalledTimes(1)
    expect(setContactData).toHaveBeenCalledTimes(1)
  })

  test("does not update state after the owning component has unmounted", async () => {
    const { promise, resolve } = deferred<{
      data: { status: string; contact?: unknown }
    }>()
    refreshContactProfileActionMock.mockReturnValueOnce(promise)

    render(
      conversation({
        contactId: "contact-unmount",
        contactInboxes: [
          { id: "ci-unmount", channel: "messenger", lastMessageAt: null },
        ],
      }),
    )
    expect(refreshContactProfileActionMock).toHaveBeenCalledTimes(1)

    act(() => {
      root.unmount()
    })

    await act(async () => {
      resolve({
        data: {
          status: "updated",
          contact: {
            id: "contact-unmount",
            firstName: "Late",
            fullName: "Late",
          },
        },
      })
      await Promise.resolve()
    })

    expect(updateContactMock).not.toHaveBeenCalled()
  })

  test("under StrictMode, still applies a refresh that resolves after the double-invoked mount effects", async () => {
    const { promise, resolve } = deferred<{
      data: { status: string; contact?: unknown }
    }>()
    refreshContactProfileActionMock.mockReturnValueOnce(promise)

    const setContactData = renderStrict(
      conversation({
        contactId: "contact-strict",
        contactInboxes: [
          { id: "ci-strict", channel: "messenger", lastMessageAt: null },
        ],
      }),
    )

    const updatedContact = {
      id: "contact-strict",
      firstName: "Jane",
      lastName: "Doe",
      fullName: "Jane",
    }

    await act(async () => {
      resolve({ data: { status: "updated", contact: updatedContact } })
      await Promise.resolve()
    })

    // Regression guard: a cleanup-only `isMountedRef` (set to false on the
    // StrictMode double-invoke's first cleanup and never re-armed) would
    // silently drop this result for the rest of the mount's lifetime.
    expect(updateContactMock).toHaveBeenCalledWith(
      "contact-strict",
      updatedContact,
    )
    expect(setContactData).toHaveBeenCalledTimes(1)
  })

  test("under StrictMode, fires the action exactly once per contact despite the double-invoked mount effect", () => {
    renderStrict(
      conversation({
        contactId: "contact-strict-once",
        contactInboxes: [
          {
            id: "ci-strict-once",
            channel: "messenger",
            lastMessageAt: null,
          },
        ],
      }),
    )

    // attemptedContactIds.current.add(contactId) runs synchronously, before
    // the async action call, in the FIRST of the two synchronous
    // setup-cleanup-setup invocations — so the second setup's `.has()` check
    // already sees it and bails, and the action fires only once.
    expect(refreshContactProfileActionMock).toHaveBeenCalledTimes(1)
  })
})
