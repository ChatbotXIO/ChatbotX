import { beforeEach, describe, expect, test, vi } from "vitest"

type RouteConfig = {
  method: string
  path: string
  summary: string
  tags: string[]
  successStatus?: number
}

type CapturedProcedure = {
  route: RouteConfig
  handler?: (...args: any[]) => any
}

const { workspaceTokenAuthAPIForScope, capturedProcedures } = vi.hoisted(() => {
  const capturedProcedures: CapturedProcedure[] = []

  const makeProcedure = (route: RouteConfig) => {
    const record: CapturedProcedure = { route }
    capturedProcedures.push(record)

    const chain = {
      input: vi.fn(() => chain),
      output: vi.fn(() => chain),
      errors: vi.fn(() => chain),
      handler: vi.fn((fn: (...args: any[]) => any) => {
        record.handler = fn
        return { handler: fn }
      }),
    }
    return chain
  }

  const workspaceTokenAuthAPI = {
    route: vi.fn((config: RouteConfig) => makeProcedure(config)),
  }

  return {
    workspaceTokenAuthAPIForScope: vi.fn(
      (_scope: string) => workspaceTokenAuthAPI,
    ),
    capturedProcedures,
  }
})

vi.mock("@/orpc", () => ({ workspaceTokenAuthAPIForScope }))

const resolveContactId = vi.fn()

const refreshContactProfile = vi.fn()

vi.mock("@chatbotx.io/business", () => ({
  contactService: { resolveIdByIdentifier: resolveContactId },
}))

vi.mock("@/lib/public-api/member-scope", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/public-api/member-scope")>()),
  contactIdFor: (context: { workspace: { id: string } }, identifier: string) =>
    resolveContactId({ identifier, workspaceId: context.workspace.id }),
}))

vi.mock("@/features/contacts/lib/refresh-contact-profile", () => ({
  refreshContactProfile,
}))

await import("@/features/contacts/api/public/refresh-profile")
const { refreshContactProfilePublicResponse } = await import(
  "@/features/contacts/schema/public/refresh-profile"
)

const findProcedure = (method: string, path: string) => {
  const found = capturedProcedures.find(
    (p) => p.route.method === method && p.route.path === path,
  )
  if (!found) {
    throw new Error(`No procedure registered for ${method} ${path}`)
  }
  return found
}

beforeEach(() => {
  vi.clearAllMocks()
  resolveContactId.mockResolvedValue("contact-1")
})

describe("POST /v1/contacts/{identifier}/refresh-profile", () => {
  const procedure = findProcedure(
    "POST",
    "/v1/contacts/{identifier}/refresh-profile",
  )

  test("resolves the identifier then delegates to refreshContactProfile", async () => {
    refreshContactProfile.mockResolvedValueOnce({ status: "unavailable" })

    await expect(
      procedure.handler?.({
        context: { workspace: { id: "workspace-1" } },
        input: { identifier: "id:123", contactInboxId: "ci-1" },
      }),
    ).resolves.toEqual({ status: "unavailable" })

    expect(resolveContactId).toHaveBeenCalledWith({
      identifier: "id:123",
      workspaceId: "workspace-1",
    })
    expect(refreshContactProfile).toHaveBeenCalledWith({
      workspaceId: "workspace-1",
      contactId: "contact-1",
      contactInboxId: "ci-1",
      mode: "explicit",
      canViewEmailAndPhone: true,
    })
  })

  test("without contactInboxId it still asks for the explicit refresh and leaves the inbox choice to the lib", async () => {
    refreshContactProfile.mockResolvedValueOnce({
      status: "skipped",
      reason: "channelNotCapable",
    })

    await expect(
      procedure.handler?.({
        context: { workspace: { id: "workspace-1" } },
        input: { identifier: "id:123" },
      }),
    ).resolves.toEqual({ status: "skipped", reason: "channelNotCapable" })

    expect(refreshContactProfile).toHaveBeenCalledWith({
      workspaceId: "workspace-1",
      contactId: "contact-1",
      contactInboxId: undefined,
      mode: "explicit",
      canViewEmailAndPhone: true,
    })
  })

  test("a caller cannot pick the mode: the public route is always explicit", async () => {
    refreshContactProfile.mockResolvedValueOnce({ status: "unavailable" })

    await procedure.handler?.({
      context: { workspace: { id: "workspace-1" } },
      input: { identifier: "id:123", mode: "automatic" },
    })

    expect(refreshContactProfile).toHaveBeenCalledWith(
      expect.objectContaining({ mode: "explicit" }),
    )
  })

  test("tells the refresh to mask email/phone for a member without emailAndPhone", async () => {
    refreshContactProfile.mockResolvedValue({ status: "unavailable" })
    const call = (permissions: Record<string, boolean>) =>
      procedure.handler?.({
        context: {
          workspace: { id: "workspace-1" },
          member: { permissions },
        },
        input: { identifier: "id:123", contactInboxId: "ci-1" },
      })

    await call({ contacts: true })
    expect(refreshContactProfile).toHaveBeenLastCalledWith(
      expect.objectContaining({ canViewEmailAndPhone: false }),
    )

    await call({ contacts: true, emailAndPhone: true })
    expect(refreshContactProfile).toHaveBeenLastCalledWith(
      expect.objectContaining({ canViewEmailAndPhone: true }),
    )
  })
})

describe("refresh-profile response", () => {
  test("profileFacts is additive: old responses stay valid, new ones carry the facts", () => {
    const old = { status: "skipped", reason: "coolingDown" }
    expect(refreshContactProfilePublicResponse.parse(old)).toEqual(old)

    for (const profileFacts of [
      {
        status: "updated",
        contactInboxId: "42",
        followsBusiness: null,
        followerCount: 3,
      },
      { status: "failed", contactInboxId: "42" },
    ]) {
      expect(
        refreshContactProfilePublicResponse.parse({
          status: "unavailable",
          profileFacts,
        }),
      ).toEqual({ status: "unavailable", profileFacts })
    }
  })
})
