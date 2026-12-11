import { beforeEach, describe, expect, test, vi } from "vitest"

// ── Mocks ─────────────────────────────────────────────────────────────────────
// Replicate the same vi.mock(...) block used in export-contacts-handler.test.ts
// so that the top-level imports in export-contacts.ts never crash on env.

vi.mock("@chatbotx.io/database/client", () => ({
  db: {
    query: {
      contactModel: { findMany: vi.fn() },
      tagModel: { findMany: vi.fn() },
      customFieldModel: { findMany: vi.fn() },
    },
    update: () => ({
      set: () => ({ where: vi.fn() }),
    }),
  },
  and: (...args: unknown[]) => ({ and: args }),
  eq: (a: unknown, b: unknown) => ({ eq: [a, b] }),
}))

vi.mock("@chatbotx.io/database/partials", async () =>
  vi.importActual("@chatbotx.io/database/partials"),
)

// Prevent the repositories barrel from being evaluated — it reaches
// contact-inbox/repository.ts, which needs a fuller @chatbotx.io/database/schema
// mock than this file provides.
// The where itself is built (and tested) in the database package; here the
// handler is only checked for what it hands over.
const buildContactListWhereSpy = vi.fn((input: unknown) => ({
  __listWhereInput: input,
}))

vi.mock("@chatbotx.io/database/repositories", () => ({
  buildContactListWhere: (input: unknown) => buildContactListWhereSpy(input),
  contactRepository: {
    listForExportPage: vi.fn(),
  },
  fileRepository: {
    updateForWorkspace: vi.fn(),
  },
}))

vi.mock("@chatbotx.io/business", () => ({
  workspaceService: { find: vi.fn(async () => ({ timezone: "UTC" })) },
}))

vi.mock("@chatbotx.io/database/schema", () => ({
  contactCustomFieldModel: {},
  fileModel: { id: "File.id", workspaceId: "File.workspaceId" },
}))

vi.mock("@chatbotx.io/worker-config", () => ({
  loopableItemsCount: 2,
}))

vi.mock("@chatbotx.io/filesystem", () => ({
  uploader: {
    createUpload: vi.fn(),
  },
}))

const { buildBaseWhere } = await import(
  "../src/default/handlers/export-contacts"
)
const { stripContactPIIFields } = await import(
  "@chatbotx.io/worker-config/contact-pii"
)

// ── Type helpers ──────────────────────────────────────────────────────────────

type BuildBaseWhereInput = Parameters<typeof buildBaseWhere>[0]

const buildData = (
  overrides: Partial<BuildBaseWhereInput> = {},
): BuildBaseWhereInput =>
  ({
    requestedUserId: "user-1",
    workspaceId: "ws-1",
    fileId: "file-1",
    fields: ["sys:email"],
    // The real producer always sets this; email/phone export fails closed when omitted.
    canExportEmailAndPhone: true,
    outputPath: "exports/ws-1/contacts.csv",
    outputFormat: "csv",
    contactIds: ["c-1", "c-2"],
    ...overrides,
  }) as BuildBaseWhereInput

// ── Setup ─────────────────────────────────────────────────────────────────────

beforeEach(() => {
  buildContactListWhereSpy.mockClear()
})

// ── Tests ─────────────────────────────────────────────────────────────────────

describe("buildBaseWhere", () => {
  describe("no filter supplied", () => {
    test("where contains workspaceId and id.in with the given contactIds", () => {
      // Arrange
      const data = buildData({ contactIds: ["c-1", "c-2"], filter: undefined })

      // Act
      const where = buildBaseWhere(data)

      // Assert
      expect(where.workspaceId).toBe("ws-1")
      expect(where.id).toEqual({ in: ["c-1", "c-2"] })
      expect(buildContactListWhereSpy).not.toHaveBeenCalled()
    })

    test("where includes assigned-user relation scope when provided", () => {
      // Arrange
      const data = buildData({
        filter: undefined,
        restrictToAssignedUserId: "user-1",
      })

      // Act
      const where = buildBaseWhere(data)

      // Assert
      expect(where.conversation).toEqual({ assignedUserId: "user-1" })
    })
  })

  describe("filter supplied", () => {
    test("returns the Contacts list where for the keyword and contact filter", () => {
      // Arrange
      const contactFilter = { operator: "or" as const, conditions: [] }
      const data = buildData({
        contactIds: undefined,
        filter: { keyword: "Nguyen", contactFilter },
        restrictToAssignedUserId: "user-1",
      })

      // Act
      const where = buildBaseWhere(data)

      // Assert
      expect(where).toEqual({
        __listWhereInput: {
          workspaceId: "ws-1",
          keyword: "Nguyen",
          contactFilter,
          restrictToAssignedUserId: "user-1",
          includeEmailAndPhone: true,
        },
      })
    })

    test.each([
      [false, false],
      [undefined, false],
      [true, true],
    ])("canExportEmailAndPhone %s becomes includeEmailAndPhone %s (fails closed)", (canExportEmailAndPhone, includeEmailAndPhone) => {
      // Arrange
      const data = buildData({
        filter: { keyword: "hello" },
        canExportEmailAndPhone,
      })

      // Act
      buildBaseWhere(data)

      // Assert
      expect(buildContactListWhereSpy).toHaveBeenCalledWith(
        expect.objectContaining({ includeEmailAndPhone }),
      )
    })

    test("an empty filter ignores contactIds rather than scoping by id", () => {
      // Arrange
      const data = buildData({ contactIds: ["c-1", "c-2"], filter: {} })

      // Act
      const where = buildBaseWhere(data)

      // Assert
      expect(where).not.toHaveProperty("id")
      expect(buildContactListWhereSpy).toHaveBeenCalledOnce()
    })
  })
})

describe("stripContactPIIFields", () => {
  test("removes email and phoneNumber fields when email/phone export is denied", () => {
    expect(
      stripContactPIIFields(
        ["sys:firstName", "sys:email", "sys:phoneNumber", "tag:t1"],
        false,
      ),
    ).toEqual(["sys:firstName", "tag:t1"])
  })

  test("preserves fields when email/phone export is allowed", () => {
    expect(
      stripContactPIIFields(["sys:email", "sys:phoneNumber"], true),
    ).toEqual(["sys:email", "sys:phoneNumber"])
  })
})
