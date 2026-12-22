// @vitest-environment node
import { beforeEach, describe, expect, test, vi } from "vitest"

const mockUpdateFieldsAndCustomFields = vi.fn()

vi.mock("@chatbotx.io/business/errors", () => ({
  ChatbotXException: class extends Error {
    code: string
    constructor(message: string, code: string) {
      super(message)
      this.code = code
    }
  },
}))

vi.mock("@/lib/auth/permission-required-exception", () => ({
  permissionRequiredException: async () =>
    Object.assign(new Error("You don't have permission to do this."), {
      code: "permissionRequired",
    }),
}))

vi.mock("@chatbotx.io/business", () => ({
  contactService: {
    updateFieldsAndCustomFields: (...args: unknown[]) =>
      mockUpdateFieldsAndCustomFields(...args),
  },
}))

vi.mock("@/lib/safe-action", () => ({
  workspaceActionClient: {
    bindArgsSchemas: () => ({
      inputSchema: () => ({ action: (fn: unknown) => fn }),
    }),
  },
}))

vi.mock("../src/features/contacts/permissions", () => ({
  maskContactEmailAndPhone: (contact: Record<string, unknown>) => ({
    ...contact,
    email: null,
    phoneNumber: null,
  }),
  requireContactPermissionScope: vi.fn(async () => ({
    restrictToAssignedUserId: undefined,
  })),
}))

vi.mock("../src/features/contacts/schema/action", () => ({
  updateContactFieldRequest: {},
}))

// Fixtures are partial rows: keep the schema's real column omissions only.
vi.mock("../src/features/contacts/schema/resource", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../src/features/contacts/schema/resource")
    >()
  return { ...actual, contactResource: actual.contactResource.partial() }
})

const { updateContactFieldAction: updateContactFieldActionUntyped } =
  await import("../src/features/contacts/actions/update-contact-field.action")
const updateContactFieldAction = updateContactFieldActionUntyped as unknown as (
  props: unknown,
) => Promise<unknown>
const { requireContactPermissionScope } = await import(
  "../src/features/contacts/permissions"
)

const storedContact = {
  id: "contact-1",
  fullName: "Nagy Laszlo Bence",
  displayName: "Nagy Laszlo Bence",
  tagsChangedAt: new Date(0),
  phoneNumberClearedAt: new Date(0),
  email: "a@example.com",
  phoneNumber: "+84900000001",
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(requireContactPermissionScope).mockResolvedValue({
    restrictToAssignedUserId: undefined,
  } as never)
})

describe("updateContactFieldAction", () => {
  test("delegates to contactService.updateFieldsAndCustomFields with the resolved access scope", async () => {
    const accessScope = {
      restrictToAssignedUserId: "user-1",
      canViewEmailAndPhone: true,
    }
    vi.mocked(requireContactPermissionScope).mockResolvedValue(
      accessScope as never,
    )
    mockUpdateFieldsAndCustomFields.mockResolvedValue(storedContact)

    await updateContactFieldAction({
      bindArgsParsedInputs: ["ws-1", "contact-1"],
      parsedInput: { firstName: "Grace" },
    } as never)

    expect(mockUpdateFieldsAndCustomFields).toHaveBeenCalledWith(
      {
        workspaceId: "ws-1",
        id: "contact-1",
        accessScope,
        canViewEmailAndPhone: true,
      },
      { firstName: "Grace" },
      "operatorEntered",
    )
  })

  test("passes canViewEmailAndPhone false for a member without the permission", async () => {
    vi.mocked(requireContactPermissionScope).mockResolvedValue({
      restrictToAssignedUserId: undefined,
      canViewEmailAndPhone: false,
    } as never)
    mockUpdateFieldsAndCustomFields.mockResolvedValue(storedContact)

    await updateContactFieldAction({
      bindArgsParsedInputs: ["ws-1", "contact-1"],
      parsedInput: { email: "a@example.com" },
    } as never)

    expect(mockUpdateFieldsAndCustomFields.mock.calls[0]?.[0]).toMatchObject({
      canViewEmailAndPhone: false,
    })
  })

  test("shows the translated permission error when the guard rejects an email or phone write", async () => {
    const { ChatbotXException } = await import("@chatbotx.io/business/errors")
    vi.mocked(requireContactPermissionScope).mockResolvedValue({
      restrictToAssignedUserId: undefined,
      canViewEmailAndPhone: false,
    } as never)
    mockUpdateFieldsAndCustomFields.mockRejectedValue(
      new ChatbotXException("raw english", "emailAndPhoneForbidden", 403),
    )

    await expect(
      updateContactFieldAction({
        bindArgsParsedInputs: ["ws-1", "contact-1"],
        parsedInput: { email: "" },
      } as never),
    ).rejects.toMatchObject({ code: "permissionRequired" })
  })

  test("returns the stored contact without its internal name text and inbox-filter columns", async () => {
    vi.mocked(requireContactPermissionScope).mockResolvedValue({
      restrictToAssignedUserId: undefined,
      canViewEmailAndPhone: true,
    } as never)
    mockUpdateFieldsAndCustomFields.mockResolvedValue(storedContact)

    const result = await updateContactFieldAction({
      bindArgsParsedInputs: ["ws-1", "contact-1"],
      parsedInput: { fullName: "Nagy Laszlo Bence" },
    } as never)

    expect(result).toEqual({
      contact: {
        id: "contact-1",
        fullName: "Nagy Laszlo Bence",
        email: "a@example.com",
        phoneNumber: "+84900000001",
      },
    })
  })

  test("masks the returned email and phone for a member without the permission", async () => {
    vi.mocked(requireContactPermissionScope).mockResolvedValue({
      restrictToAssignedUserId: undefined,
      canViewEmailAndPhone: false,
    } as never)
    mockUpdateFieldsAndCustomFields.mockResolvedValue(storedContact)

    const result = await updateContactFieldAction({
      bindArgsParsedInputs: ["ws-1", "contact-1"],
      parsedInput: { firstName: "Bence" },
    } as never)

    expect(JSON.stringify(result)).not.toContain("a@example.com")
    expect(JSON.stringify(result)).not.toContain("+84900000001")
    expect(JSON.stringify(result)).not.toContain("displayName")
    expect(JSON.stringify(result)).not.toContain("tagsChangedAt")
  })
})
