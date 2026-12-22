// @vitest-environment node
import { beforeEach, describe, expect, test, vi } from "vitest"

const mockCreateWithInbox = vi.fn()
const mockReturnValidationErrors = vi.fn((_schema, errors) => errors)

vi.mock("@chatbotx.io/business", () => ({
  contactService: {
    createWithInbox: (...args: unknown[]) => mockCreateWithInbox(...args),
  },
}))

class FakeChatbotXException extends Error {
  code: string
  field?: string
  constructor(message: string, code = "validation", field?: string) {
    super(message)
    this.code = code
    this.field = field
  }
}

vi.mock("@chatbotx.io/business/errors", () => ({
  ChatbotXException: FakeChatbotXException,
}))

vi.mock("next-safe-action", () => ({
  returnValidationErrors: mockReturnValidationErrors,
}))

vi.mock("@/features/common/schema", () => ({
  workspaceIdrequestParams: [],
}))

vi.mock("@/lib/safe-action", () => ({
  workspaceActionClient: {
    bindArgsSchemas: () => ({
      inputSchema: () => ({ action: (fn: unknown) => fn }),
    }),
  },
}))

vi.mock("../src/features/contacts/permissions", () => ({
  canViewContactEmailAndPhone: (permissions: { emailAndPhone?: boolean }) =>
    permissions.emailAndPhone === true,
}))

vi.mock("@/lib/auth/permission-required-exception", () => ({
  permissionRequiredException: async () =>
    new FakeChatbotXException(
      "You don't have permission to do this.",
      "permissionRequired",
    ),
}))

vi.mock("../src/features/contacts/schema/action", () => ({
  createContactRequest: {},
}))

// Fixtures are partial rows: keep the schema's real column omissions only.
vi.mock("../src/features/contacts/schema/resource", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../src/features/contacts/schema/resource")
    >()
  return { ...actual, contactResource: actual.contactResource.partial() }
})

const { createContactAction: createContactActionUntyped } = await import(
  "../src/features/contacts/actions/create-contact.action"
)
const createContactAction = createContactActionUntyped as unknown as (
  props: unknown,
) => Promise<unknown>

const ctx = { workspaceMemberPermissions: { emailAndPhone: true } }

beforeEach(() => {
  vi.clearAllMocks()
})

describe("createContactAction", () => {
  test("delegates to contactService.createWithInbox with the resolved workspaceId", async () => {
    const created = {
      contact: { id: "contact-1" },
      contactInbox: { id: "ci-1" },
    }
    mockCreateWithInbox.mockResolvedValue(created)

    await createContactAction({
      bindArgsParsedInputs: ["ws-1"],
      parsedInput: { email: "ada@example.com", channel: "webchat" },
      ctx,
    } as never)

    expect(mockCreateWithInbox).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      input: { email: "ada@example.com", channel: "webchat" },
      canViewEmailAndPhone: true,
    })
  })

  test("passes fullName as the stored full name and returns the contact without it", async () => {
    mockCreateWithInbox.mockResolvedValue({
      contact: {
        id: "contact-1",
        fullName: "Nagy Laszlo Bence",
        displayName: "x",
        tagsChangedAt: new Date(0),
        phoneNumberClearedAt: new Date(0),
      },
    })

    const result = await createContactAction({
      bindArgsParsedInputs: ["ws-1"],
      parsedInput: { channel: "webchat", fullName: "Nagy Laszlo Bence" },
      ctx,
    } as never)

    expect(mockCreateWithInbox.mock.calls[0]?.[0].input).toEqual({
      channel: "webchat",
      displayName: "Nagy Laszlo Bence",
    })
    expect(result).toEqual({ id: "contact-1", fullName: "Nagy Laszlo Bence" })
  })

  test("maps a field-scoped validation exception to a form field error", async () => {
    mockCreateWithInbox.mockRejectedValue(
      new FakeChatbotXException(
        "Please include the country code (e.g. +84)",
        "validation",
        "phoneNumber",
      ),
    )

    await expect(
      createContactAction({
        bindArgsParsedInputs: ["ws-1"],
        parsedInput: { email: "", channel: "whatsapp" },
        ctx,
      } as never),
    ).rejects.toThrow("Please include the country code (e.g. +84)")

    expect(mockReturnValidationErrors).toHaveBeenCalledWith(expect.anything(), {
      _errors: ["Validation Exception"],
      phoneNumber: {
        _errors: ["Please include the country code (e.g. +84)"],
      },
    })
  })

  test("re-throws non-validation errors without mapping", async () => {
    mockCreateWithInbox.mockRejectedValue(new Error("boom"))

    await expect(
      createContactAction({
        bindArgsParsedInputs: ["ws-1"],
        parsedInput: { email: "ada@example.com", channel: "webchat" },
        ctx,
      } as never),
    ).rejects.toThrow("boom")

    expect(mockReturnValidationErrors).not.toHaveBeenCalled()
  })

  test("passes canViewEmailAndPhone false for a member without the permission", async () => {
    mockCreateWithInbox.mockResolvedValue({ contact: { id: "contact-1" } })

    await createContactAction({
      bindArgsParsedInputs: ["ws-1"],
      parsedInput: { email: "", channel: "webchat" },
      ctx: { workspaceMemberPermissions: { emailAndPhone: false } },
    } as never)

    expect(mockCreateWithInbox).toHaveBeenCalledWith(
      expect.objectContaining({ canViewEmailAndPhone: false }),
    )
  })

  test("shows the translated permission error instead of the service's English message", async () => {
    mockCreateWithInbox.mockRejectedValue(
      new FakeChatbotXException(
        "You do not have permission to edit contact emails and phone numbers.",
        "emailAndPhoneForbidden",
      ),
    )

    await expect(
      createContactAction({
        bindArgsParsedInputs: ["ws-1"],
        parsedInput: { email: "a@example.com", channel: "webchat" },
        ctx: { workspaceMemberPermissions: { emailAndPhone: false } },
      } as never),
    ).rejects.toMatchObject({ code: "permissionRequired" })
  })
})
