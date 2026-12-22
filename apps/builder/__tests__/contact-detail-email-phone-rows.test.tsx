import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import type { GetContactResponse } from "@/features/contacts/schema/query"

/**
 * A member without the email-and-phone permission gets those values hidden by
 * the server. The panel must then leave the Email and Phone rows out, not show
 * them blank: an empty-looking field invites typing over the hidden value.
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

const applyUpdatedContactMock = vi.fn()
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
    fullName?: string | null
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

// The editor is reduced to what ContactDetail hands it, so a test can fire a
// save the way the real form does after the action returns.
const editorProps: {
  current: {
    targetField: { key: string; hint?: string; maxLength?: number } | null
    onUpdated: (key: string, value: string, storedContact?: unknown) => void
  } | null
} = { current: null }
vi.mock("@/features/contacts/edit-contact-field", () => ({
  EditContactField: (props: NonNullable<typeof editorProps.current>) => {
    editorProps.current = props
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

describe("ContactDetail — email and phone rows", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    chatStoreState.conversations = [
      {
        ...conversation,
        contact: {
          ...conversation.contact,
          email: "ada@example.test",
          phoneNumber: "+84900000001",
        },
      },
    ]
  })

  test("shows both rows, with their values, to a member who may see them", () => {
    const el = render(
      <ContactDetail
        activeConversationId="conv-1"
        canViewEmailAndPhone
        contact={buildContact([])}
      />,
    )

    expect(el.textContent).toContain("fields.email.label")
    expect(el.textContent).toContain("ada@example.test")
    expect(el.textContent).toContain("fields.phoneNumber.label")
    expect(el.textContent).toContain("+84900000001")
  })

  test("leaves both rows out for a member who may not", () => {
    const el = render(
      <ContactDetail
        activeConversationId="conv-1"
        canViewEmailAndPhone={false}
        contact={buildContact([])}
      />,
    )

    expect(el.textContent).not.toContain("fields.email.label")
    expect(el.textContent).not.toContain("fields.phoneNumber.label")
    // the other system rows are still there
    expect(el.textContent).toContain("fields.firstName.label")
  })
})

describe("ContactDetail — full name row", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    editorProps.current = null
    chatStoreState.conversations = [
      {
        ...conversation,
        contact: { ...conversation.contact, fullName: "Nagy Laszlo Bence" },
      },
    ]
  })

  test("shows the full name above first and last name", () => {
    const el = render(
      <ContactDetail
        activeConversationId="conv-1"
        canViewEmailAndPhone
        contact={buildContact([])}
      />,
    )

    const text = el.textContent ?? ""
    expect(text).toContain("fields.fullName.label")
    expect(text).toContain("Nagy Laszlo Bence")
    expect(text.indexOf("fields.fullName.label")).toBeLessThan(
      text.indexOf("fields.firstName.label"),
    )
  })

  test("opens its editor with the hint and the 200-character limit", () => {
    const el = render(
      <ContactDetail
        activeConversationId="conv-1"
        canViewEmailAndPhone
        contact={buildContact([])}
      />,
    )
    const fullNameRow = Array.from(el.querySelectorAll("button")).find(
      (button) => button.textContent?.includes("Nagy Laszlo Bence"),
    )

    act(() => {
      fullNameRow?.click()
    })

    expect(editorProps.current?.targetField).toMatchObject({
      key: "fullName",
      hint: "fields.fullName.hint",
      maxLength: 200,
    })
  })

  test("a saved first or last name shows the contact the server returned, not just the typed value", () => {
    render(
      <ContactDetail
        activeConversationId="conv-1"
        canViewEmailAndPhone
        contact={buildContact([])}
      />,
    )
    const stored = {
      id: "contact-1",
      fullName: "Bence Nagy",
      firstName: "Bence",
    }

    act(() => {
      editorProps.current?.onUpdated("firstName", "Bence", stored)
    })

    expect(applyUpdatedContactMock).toHaveBeenCalledWith({
      contactId: "contact-1",
      contact: stored,
    })
  })

  test("a custom field save does not touch the contact's name", () => {
    render(
      <ContactDetail
        activeConversationId="conv-1"
        canViewEmailAndPhone
        contact={buildContact([])}
      />,
    )

    act(() => {
      editorProps.current?.onUpdated("cf-1", "vip", { id: "contact-1" })
    })

    expect(applyUpdatedContactMock).not.toHaveBeenCalled()
  })
})
