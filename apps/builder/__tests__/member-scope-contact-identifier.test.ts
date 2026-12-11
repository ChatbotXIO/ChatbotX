// @vitest-environment node
import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  resolveIdByIdentifier: vi.fn(),
  findByIdOrFail: vi.fn(),
}))

vi.mock("@chatbotx.io/business", () => ({
  buildContactPermissionScope: vi.fn(() => ({
    restrictToAssignedUserId: undefined,
  })),
  contactService: {
    resolveIdByIdentifier: mocks.resolveIdByIdentifier,
    findByIdOrFail: mocks.findByIdOrFail,
  },
  conversationMemberScope: {
    resolve: vi.fn(async () => ({ chatScope: "all", teamIds: [] })),
    allows: vi.fn(),
  },
  conversationService: {},
  flowService: {},
  UNSCOPED: Symbol("unscoped"),
}))

const { assertMayUpsertContactForCaller, contactIdFor } = await import(
  "@/lib/public-api/member-scope"
)

const workspace = { id: "ws-1" }
const memberWith = (emailAndPhone: boolean) => ({
  userId: "user-1",
  permissions: { superAdmin: false, contacts: true, emailAndPhone },
})

beforeEach(() => {
  vi.clearAllMocks()
  mocks.resolveIdByIdentifier.mockResolvedValue("c-1")
  mocks.findByIdOrFail.mockResolvedValue({ id: "c-1" })
})

describe("contactIdFor and email/phone identifiers", () => {
  test.each([
    "phone:+84900000000",
    "email:ada@example.com",
  ])("a member without the permission gets 404 on %s even when the contact exists", async (identifier) => {
    await expect(
      contactIdFor(
        { workspace, member: memberWith(false) } as never,
        identifier,
      ),
    ).rejects.toMatchObject({ message: "Contact not found" })
    expect(mocks.resolveIdByIdentifier).not.toHaveBeenCalled()
  })

  test("a member without the permission can still use id:", async () => {
    await expect(
      contactIdFor({ workspace, member: memberWith(false) } as never, "id:1"),
    ).resolves.toBe("c-1")
  })

  test("a member with the permission and a workspace token resolve phone:", async () => {
    for (const member of [memberWith(true), undefined]) {
      await expect(
        contactIdFor({ workspace, member } as never, "phone:+84900000000"),
      ).resolves.toBe("c-1")
    }
  })
})

describe("assertMayUpsertContactForCaller", () => {
  const context = { workspace, member: memberWith(false) } as never

  test.each([
    "phone:+84900000000",
    "email:ada@example.com",
  ])("shares contactIdFor's 404 on %s, before any lookup", async (identifier) => {
    await expect(
      assertMayUpsertContactForCaller(context, identifier),
    ).rejects.toMatchObject({ message: "Contact not found" })
    expect(mocks.resolveIdByIdentifier).not.toHaveBeenCalled()
  })

  test("checks the scope of an existing contact", async () => {
    mocks.findByIdOrFail.mockRejectedValueOnce(new Error("out of scope"))

    await expect(
      assertMayUpsertContactForCaller(context, "id:1"),
    ).rejects.toThrow("out of scope")
  })

  test("lets a missing contact through (it will be created)", async () => {
    const { notFoundException } = await import("@chatbotx.io/business/errors")
    mocks.resolveIdByIdentifier.mockRejectedValueOnce(
      notFoundException("Contact not found"),
    )

    await expect(
      assertMayUpsertContactForCaller(context, "id:1"),
    ).resolves.toBeUndefined()
    expect(mocks.findByIdOrFail).not.toHaveBeenCalled()
  })

  test("a workspace token is never checked", async () => {
    await expect(
      assertMayUpsertContactForCaller({ workspace } as never, "phone:+1"),
    ).resolves.toBeUndefined()
    expect(mocks.resolveIdByIdentifier).not.toHaveBeenCalled()
  })
})
