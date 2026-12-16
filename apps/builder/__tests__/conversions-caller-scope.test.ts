// @vitest-environment node
import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  resolveScope: vi.fn().mockResolvedValue({ chatScope: "all" }),
  resolveIdByIdentifier: vi.fn(async ({ identifier }: { identifier: string }) =>
    identifier.replace("id:", ""),
  ),
  findByIdOrFail: vi.fn().mockResolvedValue({}),
}))

vi.mock("@chatbotx.io/business", async () => ({
  ...(await vi.importActual<typeof import("@chatbotx.io/business")>(
    "@chatbotx.io/business",
  )),
  conversationMemberScope: { resolve: mocks.resolveScope },
  contactService: {
    resolveIdByIdentifier: mocks.resolveIdByIdentifier,
    findByIdOrFail: mocks.findByIdOrFail,
  },
}))
vi.mock("@/lib/log", () => ({ logger: { error: vi.fn(), warn: vi.fn() } }))
// The auth helper boots better-auth, which reads the database on import; the guard under test never calls it.
vi.mock("@/lib/auth/utils", () => ({
  getCurrentUserAndTargetWorkspace: vi.fn(),
}))
vi.mock("next-intl/server", () => ({
  getTranslations: async () => (key: string) => key,
}))

const {
  assertMayReportOrders,
  contactAccessGuardFor,
  contactLookupFor,
  limitActionsToCallerScope,
  memberScopeOf,
} = await import("@/features/conversions/lib/caller-scope")

const { ChatbotXException } = await import("@chatbotx.io/business/errors")

beforeEach(() => vi.clearAllMocks())

describe("contactAccessGuardFor", () => {
  test("resolves the member's conversation scope once for a send naming many contacts", async () => {
    const guard = contactAccessGuardFor(
      memberScopeOf({
        workspace: { id: "ws-1" },
        workspaceMember: {
          userId: "u-1",
          permissions: {
            superAdmin: false,
            analytics: false,
            flows: false,
            contacts: true,
            onlyAssignedContacts: false,
            emailAndPhone: false,
            broadcast: false,
            ecommerce: false,
            triggers: false,
            webhooks: false,
            conversions: true,
            ads: true,
          },
        },
        user: { id: "u-1" },
      }),
    )

    for (const id of ["1", "2", "3", "4"]) {
      await guard(id)
    }

    expect(mocks.resolveScope).toHaveBeenCalledTimes(1)
    expect(mocks.findByIdOrFail).toHaveBeenCalledTimes(4)
  })
})

const allPermissions = {
  superAdmin: false,
  analytics: false,
  flows: false,
  contacts: true,
  onlyAssignedContacts: false,
  emailAndPhone: false,
  broadcast: false,
  ecommerce: false,
  triggers: false,
  webhooks: false,
  conversions: true,
  ads: true,
}
const memberWith = (permissions: Partial<typeof allPermissions>) => ({
  workspace: { id: "ws-1" },
  workspaceMember: {
    userId: "u-1",
    permissions: { ...allPermissions, ...permissions },
  },
  user: { id: "u-1" },
})

describe("contactLookupFor", () => {
  test("a member without emailAndPhone may not match by phone or email; one with it may", () => {
    expect(
      contactLookupFor(memberWith({ emailAndPhone: false }))
        .canMatchByEmailOrPhone,
    ).toBe(false)
    expect(
      contactLookupFor(memberWith({ emailAndPhone: true }))
        .canMatchByEmailOrPhone,
    ).toBe(true)
  })
})

describe("assertMayReportOrders", () => {
  test("an order number needs the ecommerce permission; no order number needs nothing", () => {
    const member = memberWith({}).workspaceMember

    expect(() =>
      assertMayReportOrders(member, [undefined, undefined]),
    ).not.toThrow()
    expect(() => assertMayReportOrders(member, [undefined, 12])).toThrowError(
      expect.objectContaining({
        code: "orderNumberNotAllowed",
        httpStatusCode: 403,
      }),
    )
    expect(() =>
      assertMayReportOrders(
        memberWith({ ecommerce: true }).workspaceMember,
        [12],
      ),
    ).not.toThrow()
  })
})

describe("limitActionsToCallerScope", () => {
  const open = { allowed: true }
  const detail = (contactId: string | null, id = "mc_1") =>
    ({
      id,
      customer: { contactId },
      actions: { retry: open, resend: open },
    }) as unknown as Parameters<typeof limitActionsToCallerScope>[1]

  test("Retry of a Google Ads conversion is offered to a super admin only, never to a support session", async () => {
    const googleEvent = () => ({
      ...detail(null, "ga_5"),
      actions: {
        retry: open,
        resend: { allowed: false, reason: "notMetaEvent" as const },
      },
    })

    expect(
      (await limitActionsToCallerScope(memberWith({}), googleEvent())).actions
        .retry,
    ).toEqual({ allowed: false, reason: "superAdminOnly" })
    expect(
      (
        await limitActionsToCallerScope(
          { ...memberWith({ superAdmin: true }), isSupportSession: true },
          googleEvent(),
        )
      ).actions.retry,
    ).toEqual({ allowed: false, reason: "superAdminOnly" })
    expect(
      (
        await limitActionsToCallerScope(
          memberWith({ superAdmin: true }),
          googleEvent(),
        )
      ).actions.retry,
    ).toEqual({ allowed: true })
  })

  test("a member limited to assigned contacts is not offered Retry or Send as new for a contact-less event", async () => {
    const caller = memberWith({ onlyAssignedContacts: true })

    const result = await limitActionsToCallerScope(caller, detail(null))

    expect(result.actions).toEqual({
      retry: { allowed: false, reason: "assignedContactsOnly" },
      resend: { allowed: false, reason: "assignedContactsOnly" },
    })
  })

  test("a contact outside the member's scope closes both actions", async () => {
    mocks.findByIdOrFail.mockRejectedValueOnce(
      new ChatbotXException("Contact not found", "notFound", 404),
    )

    const result = await limitActionsToCallerScope(memberWith({}), detail("9"))

    expect(result.actions.retry).toEqual({
      allowed: false,
      reason: "contactNotAccessible",
    })
    expect(result.actions.resend).toEqual({
      allowed: false,
      reason: "contactNotAccessible",
    })
  })

  test("an unrestricted member keeps the actions the event allows, and nothing is read for a closed one", async () => {
    const kept = detail(null)
    expect(await limitActionsToCallerScope(memberWith({}), kept)).toBe(kept)

    const closed = {
      ...kept,
      actions: { retry: { allowed: false }, resend: { allowed: false } },
    }
    mocks.findByIdOrFail.mockClear()
    expect(await limitActionsToCallerScope(memberWith({}), closed)).toBe(closed)
    expect(mocks.findByIdOrFail).not.toHaveBeenCalled()
  })

  test("an unexpected failure is not mistaken for a refusal", async () => {
    mocks.findByIdOrFail.mockRejectedValueOnce(new Error("db down"))

    await expect(
      limitActionsToCallerScope(memberWith({}), detail("9")),
    ).rejects.toThrow("db down")
  })
})
