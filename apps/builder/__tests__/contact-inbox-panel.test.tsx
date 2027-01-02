// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { NuqsTestingAdapter } from "nuqs/adapters/testing"
import { act, useEffect } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { ContactInboxPanel } from "@/features/contacts/contact-inbox-panel"
import type { UseAutoRefreshContactProfileProps } from "@/features/contacts/hooks/use-auto-refresh-contact-profile"
import type { ThreadControlView } from "@/features/conversations/utils/thread-control"
import en from "../messages/en.json"

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) =>
    key === "conversationIntelligence.insights"
      ? en.conversationIntelligence.insights
      : key,
  useFormatter: () => ({ dateTime: () => "formatted-date" }),
}))

const getContactMock = vi.fn()
const notesMock = vi.fn().mockResolvedValue({ data: [] })
const couponsMock = vi.fn().mockResolvedValue([])
const appointmentsMock = vi.fn().mockResolvedValue([])
const sequencesMock = vi.fn().mockResolvedValue({ data: [] })
const contactTagsMock = vi.fn().mockResolvedValue({ data: [] })
const intelligenceMock = vi.fn().mockResolvedValue({
  enabled: true,
  settingsVersion: 1,
  canAnalyze: true,
  episode: null,
  analysis: null,
  stale: false,
  sourceUnavailable: false,
  preview: {
    included: 0,
    characters: 0,
    firstMessageAt: null,
    lastMessageAt: null,
    charge: "usageBased",
    blockedReason: "empty",
  },
})
vi.mock("@/lib/orpc/query", () => ({
  orpc: {
    conversationIntelligenceAPI: {
      getAnalysis: {
        queryOptions: () => ({
          queryKey: ["ci-history"],
          queryFn: () => null,
          enabled: false,
        }),
      },
      getCapabilities: {
        queryOptions: () => ({
          queryKey: ["ci-capabilities"],
          queryFn: () => ({ canEdit: false, canVerify: false }),
        }),
      },
      listHistory: { key: () => ["ci-episodes"] },
      listVersions: { key: () => ["ci-versions"] },
      listIssues: { key: () => ["ci-issues"] },
      get: {
        queryOptions: ({
          input,
        }: {
          input: { workspaceId: string; id: string }
        }) => ({
          queryKey: ["conversation-intelligence", input.workspaceId, input.id],
          queryFn: () => intelligenceMock(input),
        }),
      },
    },
    contactsAPIs: {
      listContactTagsAuthenticatedAPI: {
        queryOptions: ({
          input,
        }: {
          input: { workspaceId: string; contactId: string }
        }) => ({
          queryKey: ["contact-tags", input.workspaceId, input.contactId],
          queryFn: () => contactTagsMock(input),
        }),
      },
      getContactAuthenticatedAPI: {
        queryOptions: ({
          input,
          enabled,
          initialData,
          initialDataUpdatedAt,
        }: {
          input: { workspaceId: string; contactId: string }
          enabled: boolean
          initialData: unknown
          initialDataUpdatedAt?: number
        }) => ({
          queryKey: ["get-contact", input.workspaceId, input.contactId],
          queryFn: () => getContactMock(input),
          enabled,
          initialData,
          initialDataUpdatedAt,
        }),
      },
    },
    contactNotesAPI: {
      listContactNotesAuthenticatedAPI: {
        queryOptions: ({
          input,
        }: {
          input: { workspaceId: string; contactId: string }
        }) => ({
          queryKey: ["contact-notes", input.workspaceId, input.contactId],
          queryFn: () => notesMock(input),
        }),
      },
    },
    couponsAPI: {
      listContactCouponsAPI: {
        queryOptions: ({
          input,
        }: {
          input: { workspaceId: string; contactId: string }
        }) => ({
          queryKey: ["contact-coupons", input.workspaceId, input.contactId],
          queryFn: () => couponsMock(input),
        }),
      },
    },
    appointmentsAPI: {
      listContactAppointmentsAPI: {
        queryOptions: ({
          input,
        }: {
          input: { workspaceId: string; contactId: string }
        }) => ({
          queryKey: [
            "contact-appointments",
            input.workspaceId,
            input.contactId,
          ],
          queryFn: () => appointmentsMock(input),
        }),
      },
    },
    contactSequencesAPI: {
      listContactSequencesAuthenticatedAPI: {
        queryOptions: ({
          input,
        }: {
          input: { workspaceId: string; contactId: string }
        }) => ({
          queryKey: ["contact-sequences", input.workspaceId, input.contactId],
          queryFn: () => sequencesMock(input),
        }),
      },
    },
  },
}))

let latestConversations: unknown[] = []
let seededContact: unknown
vi.mock("@/features/chat/store/chat-store-provider", async () => ({
  ChatStoreContext: (await import("react")).createContext(undefined),
  useChatStore: <T,>(
    selector: (state: {
      conversations: unknown[]
      seededContact: unknown
      updateContact: () => void
    }) => T,
  ) =>
    selector({
      conversations: latestConversations,
      seededContact,
      updateContact: vi.fn(),
    }),
}))
let autoRefreshCapture: Partial<UseAutoRefreshContactProfileProps> = {}
vi.mock("@/features/contacts/hooks/use-auto-refresh-contact-profile", () => ({
  useAutoRefreshContactProfile: (props: UseAutoRefreshContactProfileProps) => {
    autoRefreshCapture = props
  },
}))

vi.mock("@/features/contacts/contact-detail", () => ({
  ContactDetail: ({
    contact,
  }: {
    contact: { firstName?: string | null } | null
  }) => (
    <div data-testid="contact-detail">{contact?.firstName ?? "no-name"}</div>
  ),
}))

vi.mock("@/features/contact-notes/contact-notes-manage", () => ({
  ContactNotesManage: () => null,
}))

vi.mock(
  "@/features/pipelines/components/inbox/contact-pipelines-section",
  () => ({ ContactPipelinesSection: () => null }),
)

vi.mock("@/features/orders/components/inbox/contact-orders-section", () => ({
  ContactOrdersSection: () => null,
}))

vi.mock("@/features/orders/components/inbox/create-inbox-order-form", () => ({
  CreateInboxOrderForm: () => null,
}))

vi.mock("@/features/contacts/components/contact-appointments-list", () => ({
  ContactAppointmentsList: () => null,
}))

const createAppointmentDialogProps = vi.hoisted(() => ({
  current: null as null | Record<string, unknown>,
}))
vi.mock(
  "@/features/appointment-management/components/inbox/create-contact-appointment-dialog",
  () => ({
    CreateContactAppointmentDialog: (props: Record<string, unknown>) => {
      createAppointmentDialogProps.current = props
      return props.open ? <div data-testid="create-appointment-dialog" /> : null
    },
  }),
)

const touchpointsListProps = vi.hoisted(() => ({
  current: null as null | Record<string, unknown>,
}))
vi.mock("@/features/contacts/components/contact-touchpoints-list", () => ({
  ContactTouchpointsList: (props: Record<string, unknown>) => {
    touchpointsListProps.current = props
    return <div data-testid="touchpoints-section" />
  },
}))

const tagFieldProps = vi.hoisted(() => ({
  current: null as null | { tags: { id: string }[] },
  mounts: 0,
}))
vi.mock("@/features/contacts/components/update-contact-tag-field", () => ({
  default: (props: { tags: { id: string }[] }) => {
    tagFieldProps.current = props
    useEffect(() => {
      tagFieldProps.mounts += 1
    }, [])
    return <div data-testid="tag-field" />
  },
}))

const broadcastsListProps = vi.hoisted(() => ({
  current: null as null | Record<string, unknown>,
}))
vi.mock("@/features/contacts/components/contact-broadcasts-list", () => ({
  ContactBroadcastsList: (props: Record<string, unknown>) => {
    broadcastsListProps.current = props
    return <div data-testid="broadcasts-section" />
  },
}))

vi.mock("@/features/contact-sequences/update-contact-sequence-field", () => ({
  default: () => null,
}))

let latestAccordionOnValueChange: ((value: string[]) => void) | undefined

vi.mock("@chatbotx.io/ui/components/ui/accordion", () => ({
  Accordion: ({
    children,
    onValueChange,
  }: {
    children: React.ReactNode
    onValueChange: (value: string[]) => void
  }) => {
    latestAccordionOnValueChange = onValueChange
    return <div>{children}</div>
  },
  AccordionItem: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
  AccordionTrigger: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
  AccordionContent: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
}))

const threadControlView = vi.hoisted(() => ({
  current: null as ThreadControlView | null,
}))
vi.mock("@/features/conversations/hooks/use-thread-control", () => ({
  useThreadControl: () => threadControlView.current,
}))
vi.mock(
  "@/features/contacts/components/contact-thread-control-section",
  () => ({
    ContactThreadControlSection: () => <div data-testid="routing-section" />,
  }),
)

const ROUTING_SECTION_KEY = "conversationRouting.panel.title"

const makeThreadControlView = (
  state: ThreadControlView["state"],
): ThreadControlView => ({
  contactInboxId: "ci-1",
  inboxId: "inbox-1",
  channel: "whatsapp",
  state,
  ownerRole: null,
  ownerAppId: null,
  updatedAt: null,
  canRelease: false,
  canPass: false,
  isLocked: state === "standby",
  inlineReplyTakesOver: false,
  idleAt: null,
  now: new Date(),
})

const makeQueryClient = () =>
  new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
        staleTime: 30_000,
      },
    },
  })

const makeContact = (id: string, firstName: string | null) => ({
  id,
  firstName,
  lastName: null,
  tags: [],
})

const firstConversation = {
  id: "conv-1",
  contactId: "contact-1",
  contact: { id: "contact-1", firstName: null, lastName: null },
  contactInboxes: [],
}

const secondConversation = {
  id: "conv-2",
  contactId: "contact-2",
  contact: { id: "contact-2", firstName: null, lastName: null },
  contactInboxes: [],
}

describe("ContactInboxPanel", () => {
  let container: HTMLDivElement
  let root: Root
  let queryClient: QueryClient

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
    queryClient = makeQueryClient()
    getContactMock.mockReset()
    notesMock.mockClear()
    couponsMock.mockClear()
    appointmentsMock.mockClear()
    sequencesMock.mockClear()
    contactTagsMock.mockClear()
    intelligenceMock.mockClear()
    tagFieldProps.current = null
    tagFieldProps.mounts = 0
    latestAccordionOnValueChange = undefined
    broadcastsListProps.current = null
    threadControlView.current = null
    seededContact = undefined
    latestConversations = [firstConversation, secondConversation]
    autoRefreshCapture = {}
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
    container.remove()
    queryClient.clear()
  })

  const render = (
    activeConversationId = "conv-1",
    canOpenBroadcasts?: boolean,
    searchParams = "",
  ) => {
    act(() => {
      root.render(
        <NuqsTestingAdapter hasMemory searchParams={searchParams}>
          <QueryClientProvider client={queryClient}>
            <ContactInboxPanel
              activeConversationId={activeConversationId}
              canOpenBroadcasts={canOpenBroadcasts}
              canViewEmailAndPhone
              workspaceId="ws-1"
            />
          </QueryClientProvider>
        </NuqsTestingAdapter>,
      )
    })
  }

  test("opens on AI Insights while the list shows Needs Attention", async () => {
    seededContact = makeContact("contact-1", "Jane")
    getContactMock.mockResolvedValue(seededContact)
    render("conv-1", undefined, "?needsAttention=true")

    await vi.waitFor(() => {
      const insights = Array.from(
        container.querySelectorAll<HTMLButtonElement>("[role=tab]"),
      ).find((tab) => tab.textContent === "AI Insights")
      expect(insights?.getAttribute("aria-selected")).toBe("true")
    })
  })

  test("turning a filter on forgets the tab picked before it; the next chat opens on AI Insights", async () => {
    seededContact = makeContact("contact-1", "Jane")
    getContactMock.mockResolvedValue(seededContact)
    const tab = (name: string) => {
      const found = Array.from(
        container.querySelectorAll<HTMLButtonElement>("[role=tab]"),
      ).find((item) => item.textContent === name)
      if (!found) {
        throw new Error(name)
      }
      return found
    }
    const order = "orders.inboxPanel.tabs.createOrder"
    const info = "orders.inboxPanel.tabs.info"
    render("conv-1")
    await act(async () => tab(order).click())
    await act(async () => tab(info).click())
    render("conv-1", undefined, "?needsAttention=true")
    render("conv-2", undefined, "?needsAttention=true")
    await vi.waitFor(() =>
      expect(tab("AI Insights").getAttribute("aria-selected")).toBe("true"),
    )
    // A tab picked while the filter stays on is kept for the next chat.
    await act(async () => tab(info).click())
    render("conv-1", undefined, "?needsAttention=true")
    expect(tab(info).getAttribute("aria-selected")).toBe("true")
  })

  test("opens AI Insights for the active conversation without starting an analysis", async () => {
    seededContact = makeContact("contact-1", "Jane")
    getContactMock.mockResolvedValue(seededContact)
    render()
    expect(intelligenceMock).not.toHaveBeenCalled()

    const insights = Array.from(
      container.querySelectorAll<HTMLButtonElement>("[role=tab]"),
    ).find((tab) => tab.textContent === "AI Insights")
    expect(insights).toBeDefined()
    // The violet sparkles that mark AI Insights.
    expect(
      insights?.querySelector("[data-testid=ai-insights-icon]"),
    ).not.toBeNull()
    await act(async () => insights?.click())

    await vi.waitFor(() => {
      expect(insights?.getAttribute("aria-selected")).toBe("true")
      expect(intelligenceMock).toHaveBeenCalledWith({
        workspaceId: "ws-1",
        id: "conv-1",
      })
      expect(container.querySelector('[role="status"]')?.textContent).toBe(
        "empty",
      )
      const analyze = Array.from(container.querySelectorAll("button")).find(
        (button) => button.textContent === "analyzeNow",
      )
      expect(analyze?.disabled).toBe(true)
    })
  })

  test("renders the matching seeded contact at once, then replaces it with the one getContact returns", async () => {
    seededContact = makeContact("contact-1", "Seeded Jane")
    getContactMock.mockResolvedValue(makeContact("contact-1", "Live Jane"))

    render()

    // The seed shows before the live read answers.
    expect(
      container.querySelector('[data-testid="contact-detail"]')?.textContent,
    ).toBe("Seeded Jane")

    await vi.waitFor(() => {
      expect(
        container.querySelector('[data-testid="contact-detail"]')?.textContent,
      ).toBe("Live Jane")
    })
    expect(getContactMock).toHaveBeenCalledTimes(1)
    expect(getContactMock).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      contactId: "contact-1",
    })
  })

  test("fetches exactly once when the seeded contact is for another contact", async () => {
    seededContact = makeContact("contact-2", "Other contact")
    getContactMock.mockResolvedValue(makeContact("contact-1", "Jane"))

    render()

    await vi.waitFor(() => {
      expect(getContactMock).toHaveBeenCalledTimes(1)
    })
    expect(getContactMock).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      contactId: "contact-1",
    })
  })

  test("applies fetched contact data", async () => {
    getContactMock.mockResolvedValue(makeContact("contact-1", "Jane"))

    render()

    await vi.waitFor(() => {
      expect(
        container.querySelector('[data-testid="contact-detail"]')?.textContent,
      ).toBe("Jane")
    })
  })

  test("retries a previously failed contact after revisiting it", async () => {
    getContactMock
      .mockRejectedValueOnce(new Error("network error"))
      .mockResolvedValueOnce(makeContact("contact-2", "B"))
      .mockResolvedValueOnce(makeContact("contact-1", "Recovered A"))

    render("conv-1")
    await vi.waitFor(() => {
      expect(getContactMock).toHaveBeenCalledTimes(1)
      expect(
        queryClient.getQueryState(["get-contact", "ws-1", "contact-1"])?.status,
      ).toBe("error")
    })

    render("conv-2")
    await vi.waitFor(() => {
      expect(getContactMock).toHaveBeenCalledTimes(2)
    })

    render("conv-1")
    await vi.waitFor(() => {
      expect(getContactMock).toHaveBeenCalledTimes(3)
      expect(
        container.querySelector('[data-testid="contact-detail"]')?.textContent,
      ).toBe("Recovered A")
    })
  })

  test("keeps a background-patched contact after a rejected convergence refetch", async () => {
    getContactMock.mockResolvedValueOnce(makeContact("contact-1", "Jane"))

    render()

    await vi.waitFor(() => {
      expect(
        container.querySelector('[data-testid="contact-detail"]')?.textContent,
      ).toBe("Jane")
    })

    act(() => {
      autoRefreshCapture.setContactData?.((previous) =>
        previous ? { ...previous, firstName: "Patched Jane" } : previous,
      )
    })

    await vi.waitFor(() => {
      expect(
        container.querySelector('[data-testid="contact-detail"]')?.textContent,
      ).toBe("Patched Jane")
    })

    getContactMock.mockRejectedValueOnce(new Error("network error"))

    await act(async () => {
      await autoRefreshCapture.onProfileUpdated?.("contact-1")
    })

    await vi.waitFor(() => {
      expect(
        queryClient.getQueryState(["get-contact", "ws-1", "contact-1"])?.status,
      ).toBe("error")
    })

    expect(
      container.querySelector('[data-testid="contact-detail"]')?.textContent,
    ).toBe("Patched Jane")
  })

  test("lists the sections with Opted In through first, ads history and appointments next, and Broadcasts right before Sequences", () => {
    seededContact = makeContact("contact-1", "Jane")

    render()

    // The accordion mock renders every trigger; the titles echo their keys.
    const order = [
      "contactTouchpoints.title",
      "contactAdReferrals.title",
      "appointments.title",
      "coupons.title",
      "fields.tags.label",
      "fields.pipelines.label",
      "broadcasts.title",
      "sequences.title",
    ]
    const text = container.textContent ?? ""
    const positions = order.map((title) => text.indexOf(title))

    expect(positions.every((position) => position >= 0)).toBe(true)
    expect(positions).toEqual([...positions].sort((a, b) => a - b))
  })

  test("mounts the touchpoints section for the contact only once its accordion item opens", () => {
    seededContact = makeContact("contact-1", "Jane")
    touchpointsListProps.current = null

    render()
    expect(touchpointsListProps.current).toBeNull()

    act(() => {
      latestAccordionOnValueChange?.(["contactTouchpoints.title"])
    })

    expect(
      container.querySelector('[data-testid="touchpoints-section"]'),
    ).not.toBeNull()
    expect(touchpointsListProps.current).toEqual({
      contactId: "contact-1",
      workspaceId: "ws-1",
    })
  })

  test("reads the Tags editor's tags from their own query, only once the section opens", async () => {
    seededContact = {
      ...makeContact("contact-1", "Jane"),
      tags: [{ id: "old" }],
    }
    contactTagsMock.mockResolvedValue({ data: [{ id: "fresh" }] })

    render()
    expect(contactTagsMock).not.toHaveBeenCalled()

    act(() => {
      latestAccordionOnValueChange?.(["fields.tags.label"])
    })

    await vi.waitFor(() => {
      expect(tagFieldProps.current?.tags).toEqual([{ id: "fresh" }])
    })
    expect(contactTagsMock).toHaveBeenCalledTimes(1)
  })

  test("the Tags editor stays mounted and enabled while a refetch is in flight", async () => {
    seededContact = makeContact("contact-1", "Jane")
    contactTagsMock.mockResolvedValue({ data: [{ id: "a" }] })
    render()
    act(() => {
      latestAccordionOnValueChange?.(["fields.tags.label"])
    })
    await vi.waitFor(() => {
      expect(tagFieldProps.current?.tags).toEqual([{ id: "a" }])
    })

    let resolveRefetch: (value: { data: { id: string }[] }) => void = () =>
      undefined
    contactTagsMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveRefetch = resolve
        }),
    )
    act(() => {
      queryClient.invalidateQueries({
        queryKey: ["contact-tags", "ws-1", "contact-1"],
      })
    })
    expect(tagFieldProps.current?.tags).toEqual([{ id: "a" }])

    act(() => {
      resolveRefetch({ data: [{ id: "a" }, { id: "b" }] })
    })
    await vi.waitFor(() => {
      expect(tagFieldProps.current?.tags).toEqual([{ id: "a" }, { id: "b" }])
    })
  })

  test("a failed background refetch keeps the Tags editor on the cached tags", async () => {
    seededContact = makeContact("contact-1", "Jane")
    contactTagsMock.mockResolvedValue({ data: [{ id: "a" }] })
    render()
    act(() => {
      latestAccordionOnValueChange?.(["fields.tags.label"])
    })
    await vi.waitFor(() => {
      expect(tagFieldProps.current?.tags).toEqual([{ id: "a" }])
    })

    contactTagsMock.mockRejectedValueOnce(new Error("boom"))
    await act(async () => {
      await queryClient.invalidateQueries({
        queryKey: ["contact-tags", "ws-1", "contact-1"],
      })
    })

    expect(tagFieldProps.current?.tags).toEqual([{ id: "a" }])
  })

  test("invalidating the contact's tags refetches them while the section is open, never while closed", async () => {
    seededContact = makeContact("contact-1", "Jane")
    contactTagsMock.mockResolvedValue({ data: [{ id: "a" }] })
    render()
    await act(async () => {
      await queryClient.invalidateQueries({
        queryKey: ["contact-tags", "ws-1", "contact-1"],
      })
    })
    expect(contactTagsMock).not.toHaveBeenCalled()

    act(() => {
      latestAccordionOnValueChange?.(["fields.tags.label"])
    })
    await vi.waitFor(() => {
      expect(tagFieldProps.current?.tags).toEqual([{ id: "a" }])
    })
    contactTagsMock.mockResolvedValue({ data: [{ id: "a" }, { id: "b" }] })
    await act(async () => {
      await queryClient.invalidateQueries({
        queryKey: ["contact-tags", "ws-1", "contact-1"],
      })
    })

    await vi.waitFor(() => {
      expect(tagFieldProps.current?.tags).toEqual([{ id: "a" }, { id: "b" }])
    })
  })

  test("another contact gets a fresh Tags editor, never the previous contact's pending state", () => {
    seededContact = makeContact("contact-1", "Jane")
    queryClient.setQueryData(["contact-tags", "ws-1", "contact-1"], {
      data: [{ id: "a" }],
    })
    queryClient.setQueryData(["contact-tags", "ws-1", "contact-2"], {
      data: [{ id: "b" }],
    })
    render("conv-1")
    act(() => {
      latestAccordionOnValueChange?.(["fields.tags.label"])
    })
    expect(tagFieldProps.current?.tags).toEqual([{ id: "a" }])
    expect(tagFieldProps.mounts).toBe(1)

    seededContact = makeContact("contact-2", "John")
    render("conv-2")

    expect(tagFieldProps.current?.tags).toEqual([{ id: "b" }])
    expect(tagFieldProps.mounts).toBe(2)
  })

  test("does not mount the broadcasts section before its accordion item opens", () => {
    seededContact = makeContact("contact-1", "Jane")

    render()

    expect(broadcastsListProps.current).toBeNull()
  })

  test("mounts the broadcasts section for the contact once opened, linking only for a member who may open Broadcasts", () => {
    seededContact = makeContact("contact-1", "Jane")

    render("conv-1", true)
    act(() => {
      latestAccordionOnValueChange?.(["broadcasts.title"])
    })

    expect(
      container.querySelector('[data-testid="broadcasts-section"]'),
    ).not.toBeNull()
    expect(broadcastsListProps.current).toEqual({
      canOpenBroadcast: true,
      contactId: "contact-1",
      workspaceId: "ws-1",
    })
  })

  test("another contact's broadcasts replace the previous contact's: the section closes and reopens for the new one", () => {
    seededContact = makeContact("contact-1", "Jane")
    render("conv-1", true)
    act(() => {
      latestAccordionOnValueChange?.(["broadcasts.title"])
    })
    expect(broadcastsListProps.current).toMatchObject({
      contactId: "contact-1",
    })

    seededContact = makeContact("contact-2", "John")
    render("conv-2", true)

    expect(
      container.querySelector('[data-testid="broadcasts-section"]'),
    ).toBeNull()
    act(() => {
      latestAccordionOnValueChange?.(["broadcasts.title"])
    })
    expect(broadcastsListProps.current).toMatchObject({
      contactId: "contact-2",
    })
  })

  test("does not link broadcasts unless the member may open the Broadcasts section", () => {
    seededContact = makeContact("contact-1", "Jane")

    render()
    act(() => {
      latestAccordionOnValueChange?.(["broadcasts.title"])
    })

    expect(broadcastsListProps.current).toMatchObject({
      canOpenBroadcast: false,
    })
  })

  test("does not mount or query the coupons/appointments/sequences sections before any accordion item opens", () => {
    seededContact = makeContact("contact-1", "Jane")

    render()

    expect(couponsMock).not.toHaveBeenCalled()
    expect(appointmentsMock).not.toHaveBeenCalled()
    expect(sequencesMock).not.toHaveBeenCalled()
  })

  test("mounts and queries the coupons section once its accordion item opens", async () => {
    seededContact = makeContact("contact-1", "Jane")
    couponsMock.mockResolvedValueOnce([
      {
        id: "coupon-1",
        topicName: "Welcome",
        code: "WELCOME10",
        usedAt: null,
      },
    ])

    render()
    act(() => {
      latestAccordionOnValueChange?.(["coupons.title"])
    })

    await vi.waitFor(() => {
      expect(couponsMock).toHaveBeenCalledWith({
        workspaceId: "ws-1",
        contactId: "contact-1",
      })
      expect(container.textContent).toContain("Welcome")
    })
    expect(appointmentsMock).not.toHaveBeenCalled()
    expect(sequencesMock).not.toHaveBeenCalled()
  })

  test("shows a loader while the coupons request is pending, not the empty state", async () => {
    seededContact = makeContact("contact-1", "Jane")
    const { promise, resolve } =
      Promise.withResolvers<
        { id: string; topicName: string; code: string; usedAt: Date | null }[]
      >()
    couponsMock.mockReturnValueOnce(promise)

    render()
    act(() => {
      latestAccordionOnValueChange?.(["coupons.title"])
    })

    await vi.waitFor(() => {
      expect(couponsMock).toHaveBeenCalled()
    })
    expect(container.textContent).not.toContain("coupons.messages.empty")

    await act(async () => {
      resolve([])
      await promise
    })

    await vi.waitFor(() => {
      expect(container.textContent).toContain("coupons.messages.empty")
    })
  })

  test("shows a loader while the notes request is pending", async () => {
    seededContact = makeContact("contact-1", "Jane")
    const { promise, resolve } = Promise.withResolvers<{ data: [] }>()
    notesMock.mockReturnValueOnce(promise)

    render()

    await vi.waitFor(() => {
      expect(notesMock).toHaveBeenCalled()
      expect(container.querySelector("svg.animate-spin")).not.toBeNull()
    })

    await act(async () => {
      resolve({ data: [] })
      await promise
    })
  })

  test("disables retry and shows progress while refetching a failed section query", async () => {
    seededContact = makeContact("contact-1", "Jane")
    couponsMock.mockRejectedValueOnce(new Error("network error"))
    const { promise, resolve } =
      Promise.withResolvers<
        { id: string; topicName: string; code: string; usedAt: Date | null }[]
      >()
    couponsMock.mockReturnValueOnce(promise)

    render()
    act(() => {
      latestAccordionOnValueChange?.(["coupons.title"])
    })

    await vi.waitFor(() => {
      expect(container.textContent).toContain("messages.errorLoadingData")
    })

    const retryButton = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent === "actions.retry",
    )
    await act(async () => {
      retryButton?.dispatchEvent(new MouseEvent("click", { bubbles: true }))
      await Promise.resolve()
    })

    await vi.waitFor(() => {
      expect(
        queryClient.getQueryState(["contact-coupons", "ws-1", "contact-1"])
          ?.fetchStatus,
      ).toBe("fetching")
    })
    const { promise: renderFlush, resolve: resolveRenderFlush } =
      Promise.withResolvers<void>()
    setTimeout(resolveRenderFlush, 0)
    await act(() => renderFlush)

    expect(container.querySelector("svg.animate-spin")).not.toBeNull()
    expect(container.textContent).not.toContain("actions.retry")

    await act(async () => {
      resolve([])
      await promise
    })

    await vi.waitFor(() => {
      expect(couponsMock).toHaveBeenCalledTimes(2)
    })
  })

  test("mounts and queries the appointments section once its accordion item opens", async () => {
    seededContact = makeContact("contact-1", "Jane")

    render()
    act(() => {
      latestAccordionOnValueChange?.(["appointments.title"])
    })

    await vi.waitFor(() => {
      expect(appointmentsMock).toHaveBeenCalledWith({
        workspaceId: "ws-1",
        contactId: "contact-1",
      })
    })
  })

  test("opens the create-appointment dialog for the open conversation", async () => {
    seededContact = makeContact("contact-1", "Jane")
    latestConversations = [firstConversation, secondConversation]

    render()
    act(() => {
      latestAccordionOnValueChange?.(["appointments.title"])
    })

    const createButton = await vi.waitFor(() => {
      const button = Array.from(container.querySelectorAll("button")).find(
        (b) => b.textContent?.includes("appointments.actions.create"),
      )
      expect(button).toBeDefined()
      return button
    })
    expect(createAppointmentDialogProps.current).toMatchObject({
      workspaceId: "ws-1",
      contactId: "contact-1",
      conversationId: "conv-1",
      open: false,
    })

    act(() => {
      createButton?.click()
    })

    expect(
      container.querySelector('[data-testid="create-appointment-dialog"]'),
    ).not.toBeNull()
  })

  test("mounts and queries the sequences section once its accordion item opens", async () => {
    seededContact = makeContact("contact-1", "Jane")

    render()
    act(() => {
      latestAccordionOnValueChange?.(["sequences.title"])
    })

    await vi.waitFor(() => {
      expect(sequencesMock).toHaveBeenCalledWith({
        workspaceId: "ws-1",
        contactId: "contact-1",
      })
    })
  })
  test("shows a loader while the sequences request is pending", async () => {
    seededContact = makeContact("contact-1", "Jane")
    const { promise, resolve } = Promise.withResolvers<{ data: [] }>()
    sequencesMock.mockReturnValueOnce(promise)

    render()
    act(() => {
      latestAccordionOnValueChange?.(["sequences.title"])
    })

    await vi.waitFor(() => {
      expect(sequencesMock).toHaveBeenCalled()
      expect(container.querySelector("svg.animate-spin")).not.toBeNull()
    })

    await act(async () => {
      resolve({ data: [] })
      await promise
    })
  })

  test("auto-expands the routing section when a partner is handling the thread", () => {
    seededContact = makeContact("contact-1", "Jane")
    threadControlView.current = makeThreadControlView("standby")

    render()

    expect(
      container.querySelector('[data-testid="routing-section"]'),
    ).not.toBeNull()
  })

  test("leaves the routing section collapsed when this app owns the thread", () => {
    seededContact = makeContact("contact-1", "Jane")
    threadControlView.current = makeThreadControlView("owned")

    render()

    expect(
      container.querySelector('[data-testid="routing-section"]'),
    ).toBeNull()

    // The module still exists and opens on demand.
    act(() => latestAccordionOnValueChange?.([ROUTING_SECTION_KEY]))
    expect(
      container.querySelector('[data-testid="routing-section"]'),
    ).not.toBeNull()
  })

  test("expands the routing section when a handover arrives mid-view", () => {
    seededContact = makeContact("contact-1", "Jane")
    threadControlView.current = makeThreadControlView("owned")
    render()
    expect(
      container.querySelector('[data-testid="routing-section"]'),
    ).toBeNull()

    // A partner takes over: re-render with the new state, same conversation.
    threadControlView.current = makeThreadControlView("standby")
    render()

    expect(
      container.querySelector('[data-testid="routing-section"]'),
    ).not.toBeNull()
  })
})
