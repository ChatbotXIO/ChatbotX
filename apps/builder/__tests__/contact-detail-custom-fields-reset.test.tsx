import type { TimeDisplayFormat } from "@chatbotx.io/database/partials"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import type { GetContactResponse } from "@/features/contacts/schema/query"
import { WorkspaceDisplaySettingsProvider } from "@/features/workspaces/provider/workspace-display-settings-provider"

/**
 * Regression coverage for the reset-custom-fields affordance in
 * `ContactDetail`. The reset button and the reset filter must be keyed on the
 * ROW being a custom field, not on `contact.customFields`: a field added and
 * saved during the session is not in the cached contact yet, but its value
 * is in the database, so reset must be enabled and must clear that row.
 */

const translate = (key: string) => key
// Stable identity: the field-building effect depends on the formatter.
const intl = vi.hoisted(() => ({ locale: "en" }))
vi.mock("next-intl", async (importOriginal) => {
  const { createFormatter } = await importOriginal<typeof import("next-intl")>()
  const formatters = new Map<
    string,
    Pick<ReturnType<typeof createFormatter>, "dateTime"> & {
      number: (value: number) => string
    }
  >()
  return {
    useLocale: () => intl.locale,
    useTranslations: () => translate,
    useFormatter: () => {
      const existing = formatters.get(intl.locale)
      if (existing) {
        return existing
      }
      // Real date/time formatting; plain numbers keep the assertions simple.
      const real = createFormatter({ locale: intl.locale })
      const created = {
        dateTime: real.dateTime,
        number: (value: number) => String(value),
      }
      formatters.set(intl.locale, created)
      return created
    },
  }
})

vi.mock("sonner", () => ({
  toast: { error: vi.fn(), success: vi.fn() },
}))

const applyUpdatedContactMock = vi.hoisted(() => vi.fn())
vi.mock("@/features/contacts/hooks/use-auto-refresh-contact-profile", () => ({
  useApplyUpdatedContact: () => applyUpdatedContactMock,
}))

vi.mock("@/hooks/routing", () => ({
  useWorkspaceId: () => "ws-1",
}))

type MockConversation = {
  id: string
  contact: {
    id: string
    firstName: string | null
    lastName: string | null
    email: string | null
    phoneNumber: string | null
    gender: string | null
    timezone: string | null
  }
  contactInboxes: Record<string, unknown>[]
}

const chatStoreState = {
  conversations: [] as MockConversation[],
  updateContact: vi.fn(),
}
vi.mock("@/features/chat/store/chat-store-provider", () => ({
  useChatStore: (selector: (state: typeof chatStoreState) => unknown) =>
    selector(chatStoreState),
}))

vi.mock(
  "@/features/integration-whatsapp/calling/voip/use-outbound-call-mode",
  () => ({
    useOutboundCallMode: () => ({
      data: undefined,
      isError: false,
      error: null,
    }),
  }),
)
vi.mock(
  "@/features/integration-whatsapp/calling/voip/whatsapp-voip-call-context",
  () => ({
    useOptionalWhatsappVoipCallContext: () => null,
  }),
)
vi.mock(
  "@/features/integration-whatsapp/calling/request-call-permission-dialog",
  () => ({
    RequestCallPermissionDialog: (props: { children: React.ReactNode }) =>
      props.children,
  }),
)
vi.mock(
  "@/features/integration-whatsapp/calling/voip/use-whatsapp-call-starter",
  () => ({
    useWhatsappCallStarter: () => ({
      voipCallContext: null,
      isResolvingMode: false,
      isVoipMode: false,
      canDialDirectly: false,
      isDialing: false,
      handleClick: vi.fn(),
      dialogs: null,
    }),
  }),
)

vi.mock("@/features/contacts/utils", () => ({
  useAvatarUrl: () => undefined,
}))

vi.mock("@/features/contact-filter/lib/timezone", () => ({
  getBrowserTimezone: () => "UTC",
}))

// The picker is reduced to one button that "chooses" a fixed workspace field
// the contact does not hold yet.
const PICKED_FIELD = {
  id: "cf-picked",
  name: "Picked field",
  type: "shortText",
}
vi.mock("@/features/custom-fields/contact-custom-field-manage", () => ({
  ContactCustomFieldManage: ({
    onChooseCustomField,
  }: {
    onChooseCustomField: (field: typeof PICKED_FIELD) => void
  }) => (
    <button
      data-testid="pick-custom-field"
      onClick={() => onChooseCustomField(PICKED_FIELD)}
      type="button"
    >
      pick
    </button>
  ),
}))

// The reset dialog is reduced to its two contract points: `disabled` and
// `onSuccess` (fired as if the server-side reset just succeeded).
vi.mock("@/features/contacts/reset-contact-custom-fields-dialog", () => ({
  ResetContactCustomFieldsDialog: ({
    disabled,
    onSuccess,
  }: {
    disabled: boolean
    onSuccess: () => void
  }) => (
    <button
      data-testid="reset-custom-fields"
      disabled={disabled}
      onClick={onSuccess}
      type="button"
    >
      reset
    </button>
  ),
}))

// The editor is reduced to the callback the panel hands it, so a test can answer
// a save the way the real action does.
const editorProps = vi.hoisted(() => ({
  onUpdated: undefined as
    | undefined
    | ((key: string, value: string, storedContact?: { id: string }) => void),
}))
vi.mock("@/features/contacts/edit-contact-field", () => ({
  EditContactField: (props: { onUpdated: typeof editorProps.onUpdated }) => {
    editorProps.onUpdated = props.onUpdated
    return null
  },
}))

const { ContactDetail } = await import("@/features/contacts/contact-detail")

const conversation: MockConversation = {
  id: "conv-1",
  contact: {
    id: "contact-1",
    firstName: "Ada",
    lastName: "Lovelace",
    email: null,
    phoneNumber: null,
    gender: null,
    timezone: null,
  },
  contactInboxes: [],
}

const buildContact = (
  customFields: GetContactResponse["customFields"],
): GetContactResponse =>
  ({
    id: "contact-1",
    workspaceId: "ws-1",
    firstName: "Ada",
    lastName: "Lovelace",
    fullName: "Ada Lovelace",
    email: null,
    phoneNumber: null,
    gender: null,
    timezone: null,
    customFields,
    tags: [],
    contactNotes: [],
    contactsOnSequences: [],
  }) as unknown as GetContactResponse

const heldField = {
  id: "cf-held",
  workspaceId: "ws-1",
  folderId: null,
  name: "Held field",
  type: "shortText",
  value: "held value",
} as unknown as GetContactResponse["customFields"][number]

let container: HTMLDivElement | null = null
let root: Root | null = null

function render(ui: React.ReactElement) {
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
  act(() => {
    root?.render(ui)
  })
  return container
}

function resetButton(): HTMLButtonElement {
  const button = container?.querySelector<HTMLButtonElement>(
    '[data-testid="reset-custom-fields"]',
  )
  if (!button) {
    throw new Error("reset button not rendered")
  }
  return button
}

function click(testId: string) {
  const button = container?.querySelector<HTMLButtonElement>(
    `[data-testid="${testId}"]`,
  )
  if (!button) {
    throw new Error(`${testId} not rendered`)
  }
  act(() => {
    button.click()
  })
}

afterEach(() => {
  if (root) {
    act(() => {
      root?.unmount()
    })
  }
  container?.remove()
  container = null
  root = null
})

describe("ContactDetail — datetime custom field display", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    chatStoreState.conversations = [conversation]
  })

  afterEach(() => {
    intl.locale = "en"
  })

  test.each([
    ["24-hour", "en", "2026-07-22 14:30:00"],
    ["12-hour", "en", "2026-07-22 2:30:00 PM"],
    ["12-hour", "vi", "2026-07-22 2:30:00 CH"],
  ] as const satisfies readonly (readonly [
    TimeDisplayFormat,
    string,
    string,
  ])[])("shows a stored datetime in the workspace %s format (%s)", (timeDisplayFormat, locale, expected) => {
    intl.locale = locale
    const datetimeField = {
      ...heldField,
      id: "cf-datetime",
      name: "Last visit",
      type: "datetime",
      value: "2026-07-22T14:30:00.000Z",
    } as unknown as GetContactResponse["customFields"][number]

    const el = render(
      <WorkspaceDisplaySettingsProvider timeDisplayFormat={timeDisplayFormat}>
        <ContactDetail
          activeConversationId="conv-1"
          canViewEmailAndPhone
          contact={buildContact([datetimeField])}
          onCustomFieldsReset={vi.fn()}
        />
      </WorkspaceDisplaySettingsProvider>,
    )

    expect(el.textContent).toContain(expected)
  })
})

describe("ContactDetail — a save answered after the contact changed", () => {
  const otherConversation: MockConversation = {
    ...conversation,
    id: "conv-2",
    contact: { ...conversation.contact, id: "contact-2", firstName: "Grace" },
  }

  beforeEach(() => {
    vi.clearAllMocks()
    chatStoreState.conversations = [conversation, otherConversation]
  })

  test("patches the saved contact by its own id and leaves the panel's rows alone", () => {
    const panel = (contactId: string, conversationId: string) => (
      <ContactDetail
        activeConversationId={conversationId}
        canViewEmailAndPhone
        contact={{ ...buildContact([]), id: contactId }}
        onCustomFieldsReset={vi.fn()}
      />
    )
    render(panel("contact-1", "conv-1"))
    act(() => {
      root?.render(panel("contact-2", "conv-2"))
    })

    // The save started on contact-1 answers while contact-2 is on screen.
    act(() => {
      editorProps.onUpdated?.("firstName", "Zed", { id: "contact-1" })
    })

    expect(applyUpdatedContactMock).toHaveBeenCalledWith({
      contactId: "contact-1",
      contact: { id: "contact-1" },
    })
    expect(container?.textContent).toContain("Grace")
    expect(container?.textContent).not.toContain("Zed")
  })

  test("patches the rows and the store for the contact still on screen", () => {
    render(
      <ContactDetail
        activeConversationId="conv-1"
        canViewEmailAndPhone
        contact={buildContact([])}
        onCustomFieldsReset={vi.fn()}
      />,
    )

    act(() => {
      editorProps.onUpdated?.("firstName", "Zed", { id: "contact-1" })
    })

    expect(applyUpdatedContactMock).toHaveBeenCalledWith({
      contactId: "contact-1",
      contact: { id: "contact-1" },
    })
    expect(container?.textContent).toContain("Zed")
  })
})

describe("ContactDetail — reset custom fields", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    chatStoreState.conversations = [conversation]
  })

  test("is disabled when the contact holds no custom-field rows", () => {
    render(
      <ContactDetail
        activeConversationId="conv-1"
        canViewEmailAndPhone
        contact={buildContact([])}
        onCustomFieldsReset={vi.fn()}
      />,
    )

    expect(resetButton().disabled).toBe(true)
    expect(container?.textContent).not.toContain("Held field")
  })

  test("is enabled by a held value and clears only the custom-field rows", () => {
    const onCustomFieldsReset = vi.fn()
    render(
      <ContactDetail
        activeConversationId="conv-1"
        canViewEmailAndPhone
        contact={buildContact([heldField])}
        onCustomFieldsReset={onCustomFieldsReset}
      />,
    )

    expect(resetButton().disabled).toBe(false)
    expect(container?.textContent).toContain("Held field")

    click("reset-custom-fields")

    expect(onCustomFieldsReset).toHaveBeenCalledTimes(1)
    expect(container?.textContent).not.toContain("Held field")
    // Built-in contact fields survive a custom-field reset.
    expect(container?.textContent).toContain("fields.firstName.label")
  })

  test("is enabled by a field added this session even though the cached contact lacks it", () => {
    const onCustomFieldsReset = vi.fn()
    render(
      <ContactDetail
        activeConversationId="conv-1"
        canViewEmailAndPhone
        contact={buildContact([])}
        onCustomFieldsReset={onCustomFieldsReset}
      />,
    )
    expect(resetButton().disabled).toBe(true)

    click("pick-custom-field")

    expect(container?.textContent).toContain("Picked field")
    expect(resetButton().disabled).toBe(false)

    click("reset-custom-fields")

    expect(onCustomFieldsReset).toHaveBeenCalledTimes(1)
    expect(container?.textContent).not.toContain("Picked field")
    expect(resetButton().disabled).toBe(true)
  })
})

/**
 * The inbox contact panel shows the channel profile facts (follows business,
 * follower count) from the contact read once it has answered, and the stored
 * values the conversation carries until then. Removing the
 * `applyContactInboxProfile` call in `ContactDetail` must fail these.
 */
describe("ContactDetail — channel profile rows", () => {
  const instagramConversation: MockConversation = {
    ...conversation,
    contactInboxes: [
      {
        id: "ci-1",
        channel: "instagram",
        sourceId: "IGSID_1",
        followsBusiness: false,
        followerCount: 10,
      },
    ],
  }

  const contactWithProfiles = (
    contactInboxProfiles: Record<string, unknown>[],
  ): GetContactResponse =>
    ({
      ...buildContact([]),
      contactInboxProfiles,
    }) as unknown as GetContactResponse

  const ui = (contact: GetContactResponse) => (
    <ContactDetail
      activeConversationId="conv-1"
      canViewEmailAndPhone
      contact={contact}
      onCustomFieldsReset={vi.fn()}
    />
  )

  // The text of the row whose label is `labelKey` (label + value).
  const rowText = (labelKey: string): string => {
    const label = Array.from(container?.querySelectorAll("*") ?? []).find(
      (element) =>
        element.children.length === 0 && element.textContent === labelKey,
    )
    if (!label) {
      throw new Error(`${labelKey} row not rendered`)
    }
    return label.parentElement?.parentElement?.textContent ?? ""
  }

  const expectRows = (followsBusiness: string, followerCount: string) => {
    const follows = rowText("fields.channelProfile.followsBusiness")
    const followers = rowText("fields.channelProfile.followerCount")
    expect(follows).toContain(followsBusiness)
    expect(follows).not.toContain(
      followsBusiness === "fields.channelProfile.yes"
        ? "fields.channelProfile.no"
        : "fields.channelProfile.yes",
    )
    expect(followers).toContain(followerCount)
  }

  beforeEach(() => {
    vi.clearAllMocks()
    chatStoreState.conversations = [instagramConversation]
  })

  test("shows the stored values while the contact read has no profile", () => {
    render(ui(contactWithProfiles([])))

    expectRows("fields.channelProfile.no", "10")
  })

  test("replaces the stored values with the live profile once it arrives", () => {
    render(ui(contactWithProfiles([])))
    expectRows("fields.channelProfile.no", "10")

    act(() => {
      root?.render(
        ui(
          contactWithProfiles([
            {
              contactInboxId: "ci-1",
              followsBusiness: true,
              followerCount: 1234,
            },
          ]),
        ),
      )
    })

    expectRows("fields.channelProfile.yes", "1234")
  })

  test("keeps the stored values when the profile belongs to another contact inbox", () => {
    render(
      ui(
        contactWithProfiles([
          {
            contactInboxId: "ci-other",
            followsBusiness: true,
            followerCount: 1234,
          },
        ]),
      ),
    )

    expectRows("fields.channelProfile.no", "10")
    expect(rowText("fields.channelProfile.followerCount")).not.toContain("1234")
  })
})
