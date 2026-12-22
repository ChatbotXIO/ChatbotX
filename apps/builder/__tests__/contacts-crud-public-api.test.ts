// @vitest-environment node

import { beforeEach, describe, expect, test, vi } from "vitest"

// `crud.ts`'s schemas transitively import many real cross-feature resource
// schemas (`schema/query.ts` → `inboxResource`, `userResource`, ...) which
// are only reachable through the real `@chatbotx.io/business` barrel — so,
// unlike the other contacts-public-api test files, this one leaves
// `@chatbotx.io/business` un-mocked (mirrors public-spec-operations.test.ts)
// and only proxy-mocks `@chatbotx.io/database/client` to keep a real `pg.Pool`
// from being constructed at import time. `contactService.upsertByIdentifier`
// is stubbed via `vi.spyOn` after the real import instead.
vi.mock("@chatbotx.io/database/client", () => {
  const proxy: unknown = new Proxy(() => proxy, { get: () => proxy })
  return { db: proxy }
})

// The real `@chatbotx.io/business` barrel (kept for `inboxResource`, see
// below) pulls in `contactRepository`, which transitively needs the real
// contact-filter query graph (`applyContactFilter` → `contactInboxExists` →
// real `contactInboxModel`). This test never exercises real repository
// behavior — `contactService` is fully stubbed below — so proxy-mock the
// repositories module the same way as `database/client` above.
vi.mock("@chatbotx.io/database/repositories", () => {
  const nestedProxy: unknown = new Proxy(
    {},
    { get: (_obj, prop) => (prop === "then" ? undefined : nestedProxy) },
  )
  return new Proxy(
    {},
    { get: (_obj, prop) => (prop === "then" ? undefined : nestedProxy) },
  ) as Record<string, unknown>
})

type RouteConfig = {
  method: string
  path: string
  summary: string
  description?: string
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

const listContacts = vi.fn()
const countContacts = vi.fn()
const resolveContactId = vi.fn()
const findPublicContactOrFail = vi.fn()

const createContact = vi.fn()

const deleteContact = vi.fn()

const updateContactFields = vi.fn()

const setSmsOptIn = vi.fn()
const blockAndRecord = vi.fn()
const unblockAndRecord = vi.fn()
const upsertByIdentifier = vi.fn()
const findByIdOrFail = vi.fn(async () => ({ id: "contact-1" }))
const listByCustomFieldValue = vi.fn()

const contactImportService = { startImport: vi.fn() }

const resolveAvatars = vi.hoisted(() =>
  vi.fn(async (contacts: { avatar: string | null }[]) =>
    contacts.map((contact) => ({
      ...contact,
      avatar: contact.avatar
        ? `https://app.test/media/${contact.avatar}`
        : null,
    })),
  ),
)
vi.mock("@/features/contacts/queries/resolve-contact-avatars", () => ({
  resolveContactAvatars: resolveAvatars,
}))

const resolveProfiles = vi.hoisted(() =>
  vi.fn(async (): Promise<unknown[]> => []),
)
vi.mock("@chatbotx.io/variables/contact-profile-snapshot", () => ({
  resolveContactInboxProfileSnapshots: resolveProfiles,
}))

vi.mock("@chatbotx.io/business/audit", () => ({
  getAuditActor: () => ({ ipAddress: "203.0.113.9", userAgent: "curl/8" }),
}))

vi.mock("@chatbotx.io/business", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@chatbotx.io/business")>()
  return {
    inboxResource: actual.inboxResource,
    UNSCOPED: actual.UNSCOPED,
    buildContactPermissionScope: () => ({
      restrictToAssignedUserId: undefined,
    }),
    conversationMemberScope: {
      resolve: async () => ({ chatScope: "all", teamIds: [] }),
      allows: () => true,
    },
    conversationService: {},
    flowService: {},
    contactService: {
      findByIdOrFail,
      listByCustomFieldValue,
      list: listContacts,
      count: countContacts,
      resolveIdByIdentifier: resolveContactId,
      findPublicContactOrFail,
      createWithInbox: createContact,
      deleteAndRecord: deleteContact,
      updateFieldsAndCustomFields: updateContactFields,
      setSmsOptIn,
      blockAndRecord,
      unblockAndRecord,
      upsertByIdentifier,
    },
  }
})
vi.mock("@chatbotx.io/business/import", () => ({
  importService: { startContactImport: contactImportService.startImport },
}))

await import("@/features/contacts/api/public/crud")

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
})

describe("GET /v1/contacts", () => {
  const procedure = findProcedure("GET", "/v1/contacts")

  test("passes include/withCount through as separate options, not merged into the query filter", async () => {
    listContacts.mockResolvedValueOnce({
      data: [],
      pageCount: 0,
      totalCount: 0,
      totalCountCapped: false,
    })

    await procedure.handler?.({
      context: { workspace: { id: "workspace-1" } },
      input: {
        page: 1,
        perPage: 20,
        include: ["tags"],
        withCount: false,
      },
    })

    expect(resolveAvatars).toHaveBeenCalledWith([], "workspace-1", {
      publicUrls: true,
    })
    expect(listContacts).toHaveBeenCalledWith({
      page: 1,
      perPage: 20,
      workspaceId: "workspace-1",
      // The workspace-token surface must opt out of member scoping
      // explicitly, so full PII can never be exposed by a forgotten argument.
      scope: "unscoped",
      include: ["tags"],
      withCount: false,
    })
  })
})

describe("GET /v1/contacts/count", () => {
  const procedure = findProcedure("GET", "/v1/contacts/count")

  test("delegates to contactService.count", async () => {
    countContacts.mockResolvedValueOnce({ total: 7 })

    await expect(
      procedure.handler?.({
        context: { workspace: { id: "workspace-1" } },
        input: { page: 1, perPage: 20 },
      }),
    ).resolves.toEqual({ total: 7 })

    expect(countContacts).toHaveBeenCalledWith({
      page: 1,
      perPage: 20,
      workspaceId: "workspace-1",
      scope: "unscoped",
    })
  })

  test("forwards countMode and returns the capped outcome", async () => {
    const outcome = {
      total: 100_000,
      totalCountCapped: true,
      countCap: 100_000,
    }
    countContacts.mockResolvedValueOnce(outcome)

    await expect(
      procedure.handler?.({
        context: { workspace: { id: "workspace-1" } },
        input: { page: 1, perPage: 20, countMode: "bounded" },
      }),
    ).resolves.toEqual(outcome)

    expect(countContacts).toHaveBeenCalledWith(
      expect.objectContaining({ countMode: "bounded" }),
    )
  })
})

describe("GET /v1/contacts/{identifier}", () => {
  const procedure = findProcedure("GET", "/v1/contacts/{identifier}")

  test("resolves the contact id via resolveIdByIdentifier, then returns findPublicContactOrFail", async () => {
    resolveContactId.mockResolvedValueOnce("contact-1")
    const publicContact = {
      id: "contact-1",
      firstName: "Ada",
      contactInboxes: [],
    }
    findPublicContactOrFail.mockResolvedValueOnce(publicContact)

    const result = await procedure.handler?.({
      context: { workspace: { id: "workspace-1" } },
      input: { identifier: "id:contact-1" },
    })

    expect(resolveContactId).toHaveBeenCalledWith({
      identifier: "id:contact-1",
      workspaceId: "workspace-1",
    })
    expect(findPublicContactOrFail).toHaveBeenCalledWith({
      id: "contact-1",
      workspaceId: "workspace-1",
    })
    expect(result).toEqual({ ...publicContact, avatar: null })
  })

  test("returns the avatar as a resolved URL, not the stored key", async () => {
    resolveContactId.mockResolvedValueOnce("contact-1")
    findPublicContactOrFail.mockResolvedValueOnce({
      id: "contact-1",
      avatar: "ws/avatar.jpg",
      contactInboxes: [],
    })

    const result = await procedure.handler?.({
      context: { workspace: { id: "workspace-1" } },
      input: { identifier: "id:contact-1" },
    })

    expect(resolveAvatars).toHaveBeenCalledWith(
      [{ id: "contact-1", avatar: "ws/avatar.jpg", contactInboxes: [] }],
      "workspace-1",
      // The contact's already-loaded inbox rows are reused, not queried again.
      { publicUrls: true, contactInboxes: [] },
    )
    expect(result.avatar).toBe("https://app.test/media/ws/avatar.jpg")
  })
})

describe("GET /v1/contacts/{identifier} profile facts", () => {
  const procedure = findProcedure("GET", "/v1/contacts/{identifier}")
  const instagramInbox = {
    id: "inbox-ig",
    channel: "instagram",
    followsBusiness: false,
    followerCount: 10,
    businessFollowsContact: true,
  }
  const messengerInbox = {
    id: "inbox-msg",
    channel: "messenger",
    followsBusiness: null,
    followerCount: null,
  }

  test("overlays the live facts on the Instagram row and leaves other rows stored", async () => {
    resolveContactId.mockResolvedValueOnce("contact-1")
    findPublicContactOrFail.mockResolvedValueOnce({
      id: "contact-1",
      email: null,
      phoneNumber: null,
      avatar: null,
      contactInboxes: [instagramInbox, messengerInbox],
    })
    resolveProfiles.mockResolvedValueOnce([
      {
        contactInboxId: "inbox-ig",
        followsBusiness: true,
        followerCount: 99,
        businessFollowsContact: false,
        accountVerified: null,
        username: null,
      },
    ])

    const result = await procedure.handler?.({
      context: { workspace: { id: "workspace-1" } },
      input: { identifier: "id:contact-1" },
    })

    expect(resolveProfiles).toHaveBeenCalledWith({
      contactInboxes: [instagramInbox, messengerInbox],
      workspaceId: "workspace-1",
      timeoutMs: 3000,
    })
    expect(result.contactInboxes).toEqual([
      // Only the two documented facts are overlaid.
      { ...instagramInbox, followsBusiness: true, followerCount: 99 },
      messengerInbox,
    ])
  })

  test("never reads profiles when the contact cannot be resolved", async () => {
    resolveContactId.mockRejectedValueOnce(new Error("Contact not found"))

    await expect(
      procedure.handler?.({
        context: { workspace: { id: "workspace-1" } },
        input: { identifier: "id:contact-1" },
      }),
    ).rejects.toThrow("Contact not found")

    expect(resolveProfiles).not.toHaveBeenCalled()
  })

  test("create and upsert never read profiles", async () => {
    createContact.mockResolvedValueOnce({ contact: { id: "contact-1" } })
    findPublicContactOrFail.mockResolvedValueOnce({
      id: "contact-1",
      contactInboxes: [instagramInbox],
    })
    await findProcedure("POST", "/v1/contacts").handler?.({
      context: { workspace: { id: "workspace-1" } },
      input: { firstName: "Ada", inboxId: "inbox-1" },
    })

    upsertByIdentifier.mockResolvedValueOnce({
      contact: { id: "contact-1" },
      isNew: true,
    })
    findPublicContactOrFail.mockResolvedValueOnce({
      id: "contact-1",
      contactInboxes: [instagramInbox],
    })
    await findProcedure("POST", "/v1/contacts/{identifier}/upsert").handler?.({
      context: { workspace: { id: "workspace-1" } },
      input: { identifier: "id:contact-1", firstName: "Ada" },
    })

    expect(resolveProfiles).not.toHaveBeenCalled()
  })
})

describe("POST /v1/contacts", () => {
  const procedure = findProcedure("POST", "/v1/contacts")

  test("creates the contact then returns the result of findPublicContactOrFail", async () => {
    createContact.mockResolvedValueOnce({ contact: { id: "contact-1" } })
    const publicContact = {
      id: "contact-1",
      firstName: "Ada",
      contactInboxes: [],
    }
    findPublicContactOrFail.mockResolvedValueOnce(publicContact)

    const input = { firstName: "Ada", inboxId: "inbox-1" }
    const result = await procedure.handler?.({
      context: { workspace: { id: "workspace-1" } },
      input,
    })

    expect(createContact).toHaveBeenCalledWith({
      workspaceId: "workspace-1",
      input,
      canViewEmailAndPhone: true,
    })
    expect(findPublicContactOrFail).toHaveBeenCalledWith({
      id: "contact-1",
      workspaceId: "workspace-1",
    })
    expect(result).toEqual(publicContact)
  })
})

describe("fullName on create", () => {
  const procedure = findProcedure("POST", "/v1/contacts")

  test("passes fullName to the service as the stored full name, never as a column of its own", async () => {
    createContact.mockResolvedValueOnce({ contact: { id: "contact-1" } })
    findPublicContactOrFail.mockResolvedValueOnce({ id: "contact-1" })

    await procedure.handler?.({
      context: { workspace: { id: "workspace-1" } },
      input: {
        firstName: "Bence",
        lastName: "Nagy",
        fullName: "Nagy Laszlo Bence",
        inboxId: "inbox-1",
      },
    })

    const { input } = createContact.mock.calls[0][0]
    expect(input).toMatchObject({
      firstName: "Bence",
      lastName: "Nagy",
      displayName: "Nagy Laszlo Bence",
    })
    expect(input).not.toHaveProperty("fullName")
  })

  test("an empty fullName creates the contact without a full name", async () => {
    createContact.mockResolvedValueOnce({ contact: { id: "contact-1" } })
    findPublicContactOrFail.mockResolvedValueOnce({ id: "contact-1" })

    await procedure.handler?.({
      context: { workspace: { id: "workspace-1" } },
      input: { firstName: "Ada", fullName: "", inboxId: "inbox-1" },
    })

    expect(createContact.mock.calls[0][0].input.displayName).toBeUndefined()
  })
})

describe("fullName on update (PATCH and the old PUT)", () => {
  test.each([
    "PATCH",
    "PUT",
  ])("%s sends fullName to the field writer under the key it reads, untouched", async (method) => {
    resolveContactId.mockResolvedValueOnce("contact-1")

    await findProcedure(method, "/v1/contacts/{identifier}").handler?.({
      context: { workspace: { id: "workspace-1" } },
      input: {
        identifier: "id:contact-1",
        fullName: "Nagy Laszlo Bence",
        firstName: "Bence",
        lastName: "Nagy",
        "1234567890": "custom value",
      },
    })

    expect(updateContactFields).toHaveBeenCalledWith(
      expect.objectContaining({ id: "contact-1" }),
      {
        fullName: "Nagy Laszlo Bence",
        firstName: "Bence",
        lastName: "Nagy",
        "1234567890": "custom value",
      },
      "operatorEntered",
    )
  })
})

describe("PATCH /v1/contacts/{identifier}", () => {
  const procedure = findProcedure("PATCH", "/v1/contacts/{identifier}")

  test("resolves the contact id via resolveIdByIdentifier before updating fields", async () => {
    resolveContactId.mockResolvedValueOnce("contact-1")
    updateContactFields.mockResolvedValueOnce(undefined)

    await procedure.handler?.({
      context: { workspace: { id: "workspace-1" } },
      input: { identifier: "id:contact-1", firstName: "Ada" },
    })

    expect(resolveContactId).toHaveBeenCalledWith({
      identifier: "id:contact-1",
      workspaceId: "workspace-1",
    })
    expect(updateContactFields).toHaveBeenCalledWith(
      {
        workspaceId: "workspace-1",
        id: "contact-1",
        canViewEmailAndPhone: true,
      },
      { firstName: "Ada" },
      "operatorEntered",
    )
  })
})

describe("a member without the email and phone permission on /v1/contacts/{identifier}", () => {
  const member = { userId: "user-1", permissions: { contacts: true } }
  const context = { workspace: { id: "workspace-1" }, member }

  test.each([
    "phone:+84900000000",
    "email:ada@example.com",
  ])("GET answers %s with the 404 of a missing contact, without looking it up", async (identifier) => {
    await expect(
      findProcedure("GET", "/v1/contacts/{identifier}").handler?.({
        context,
        input: { identifier },
      }),
    ).rejects.toMatchObject({ message: "Contact not found" })

    expect(resolveContactId).not.toHaveBeenCalled()
    expect(findPublicContactOrFail).not.toHaveBeenCalled()
  })

  test.each([
    "phone:+84900000000",
    "email:ada@example.com",
  ])("PATCH answers %s with the 404 of a missing contact, without writing", async (identifier) => {
    await expect(
      findProcedure("PATCH", "/v1/contacts/{identifier}").handler?.({
        context,
        input: { identifier, firstName: "Ada" },
      }),
    ).rejects.toMatchObject({ message: "Contact not found" })

    expect(resolveContactId).not.toHaveBeenCalled()
    expect(updateContactFields).not.toHaveBeenCalled()
  })

  test("GET by id: still works and hides email and phone", async () => {
    resolveContactId.mockResolvedValueOnce("contact-1")
    findPublicContactOrFail.mockResolvedValueOnce({
      id: "contact-1",
      email: "ada@example.com",
      phoneNumber: "+84900000000",
      contactInboxes: [],
    })

    const result = await findProcedure(
      "GET",
      "/v1/contacts/{identifier}",
    ).handler?.({ context, input: { identifier: "id:1" } })

    expect(result).toMatchObject({ email: null, phoneNumber: null })
  })

  test("PATCH by id: tells the service the caller may not write email or phone", async () => {
    resolveContactId.mockResolvedValueOnce("contact-1")
    updateContactFields.mockResolvedValueOnce(undefined)

    await findProcedure("PATCH", "/v1/contacts/{identifier}").handler?.({
      context,
      input: { identifier: "id:1", email: "" },
    })

    expect(updateContactFields.mock.calls.at(-1)?.[0]).toMatchObject({
      canViewEmailAndPhone: false,
    })
  })
})

describe("PATCH /v1/contacts/{identifier} smsOptIn", () => {
  const procedure = findProcedure("PATCH", "/v1/contacts/{identifier}")

  test('contacts.update { smsOptIn: "true" } opts in with the publicApi source and the token actor, and never reaches the field writer', async () => {
    resolveContactId.mockResolvedValueOnce("contact-1")
    setSmsOptIn.mockResolvedValueOnce({ previous: false, current: true })

    await procedure.handler?.({
      context: {
        workspace: { id: "workspace-1" },
        apiToken: { id: "token-9" },
      },
      input: { identifier: "id:contact-1", smsOptIn: "true" },
    })

    expect(setSmsOptIn).toHaveBeenCalledWith({
      workspaceId: "workspace-1",
      id: "contact-1",
      value: true,
      source: "publicApi",
      actor: { apiTokenId: "token-9" },
    })
    expect(updateContactFields).not.toHaveBeenCalled()
  })

  test("smsOptIn is pulled out of the fields while other fields still update", async () => {
    resolveContactId.mockResolvedValueOnce("contact-1")
    setSmsOptIn.mockResolvedValueOnce({ previous: true, current: false })

    await procedure.handler?.({
      context: { workspace: { id: "workspace-1" } },
      input: {
        identifier: "id:contact-1",
        smsOptIn: "false",
        firstName: "Ada",
      },
    })

    expect(setSmsOptIn).toHaveBeenCalledWith(
      expect.objectContaining({ value: false, source: "publicApi" }),
    )
    expect(updateContactFields).toHaveBeenCalledWith(
      {
        workspaceId: "workspace-1",
        id: "contact-1",
        canViewEmailAndPhone: true,
      },
      { firstName: "Ada" },
      "operatorEntered",
    )
  })

  test('contacts.update { smsOptIn: "yes" } is a validation error', async () => {
    const { updateContactPublicRequest } = await import(
      "@/features/contacts/schema/public/crud"
    )
    expect(
      updateContactPublicRequest.safeParse({ smsOptIn: "yes" }).success,
    ).toBe(false)
    expect(updateContactPublicRequest.safeParse({ smsOptIn: "" }).success).toBe(
      false,
    )
    expect(
      updateContactPublicRequest.safeParse({ smsOptIn: "true" }).success,
    ).toBe(true)
    expect(
      updateContactPublicRequest.safeParse({ smsOptIn: "false", a: "b" })
        .success,
    ).toBe(true)
    expect(
      updateContactPublicRequest.safeParse({ firstName: "x" }).success,
    ).toBe(true)
  })

  test("contacts.get output schema carries smsOptIn", async () => {
    const { contactResource } = await import(
      "@/features/contacts/schema/resource"
    )
    expect(Object.keys(contactResource.shape)).toContain("smsOptIn")
  })

  test("a contact import smsOptIn column is not mapped, so imported contacts stay opted out", async () => {
    const { buildContactImportMeta, importContactsRequest } = await import(
      "@/features/contacts/schema/contact-import"
    )
    const parsed = importContactsRequest.parse({
      fileId: "1",
      channel: "whatsapp",
      inboxId: "2",
      phoneNumber: "phone",
      smsOptIn: "sms",
    })
    expect(JSON.stringify(parsed)).not.toContain("smsOptIn")
    expect(JSON.stringify(buildContactImportMeta(parsed))).not.toContain(
      "smsOptIn",
    )
  })
})

describe("DELETE /v1/contacts/{identifier}", () => {
  const procedure = findProcedure("DELETE", "/v1/contacts/{identifier}")

  test("resolves the contact id via resolveIdByIdentifier before deleting", async () => {
    resolveContactId.mockResolvedValueOnce("contact-1")
    deleteContact.mockResolvedValueOnce({
      processedContactIds: ["contact-1"],
      skippedContactIds: [],
    })

    await procedure.handler?.({
      context: { workspace: { id: "workspace-1" } },
      input: { identifier: "id:contact-1" },
    })

    expect(resolveContactId).toHaveBeenCalledWith({
      identifier: "id:contact-1",
      workspaceId: "workspace-1",
    })
    expect(deleteContact).toHaveBeenCalledWith({
      triggerSource: "api",
      workspaceId: "workspace-1",
      ids: ["contact-1"],
    })
  })
})

describe("POST /v1/contacts/{identifier}/block", () => {
  const procedure = findProcedure("POST", "/v1/contacts/{identifier}/block")

  test("resolves the contact id via resolveIdByIdentifier before blocking", async () => {
    resolveContactId.mockResolvedValueOnce("contact-1")
    blockAndRecord.mockResolvedValueOnce(undefined)

    await procedure.handler?.({
      context: { workspace: { id: "workspace-1" } },
      input: { identifier: "id:contact-1" },
    })

    expect(resolveContactId).toHaveBeenCalledWith({
      identifier: "id:contact-1",
      workspaceId: "workspace-1",
    })
    expect(blockAndRecord).toHaveBeenCalledWith({
      workspaceId: "workspace-1",
      id: "contact-1",
    })
  })
})

describe("POST /v1/contacts/{identifier}/unblock", () => {
  const procedure = findProcedure("POST", "/v1/contacts/{identifier}/unblock")

  test("resolves the contact id via resolveIdByIdentifier before unblocking", async () => {
    resolveContactId.mockResolvedValueOnce("contact-1")
    unblockAndRecord.mockResolvedValueOnce(undefined)

    await procedure.handler?.({
      context: { workspace: { id: "workspace-1" } },
      input: { identifier: "id:contact-1" },
    })

    expect(resolveContactId).toHaveBeenCalledWith({
      identifier: "id:contact-1",
      workspaceId: "workspace-1",
    })
    expect(unblockAndRecord).toHaveBeenCalledWith({
      workspaceId: "workspace-1",
      id: "contact-1",
    })
  })
})

describe("POST /v1/contacts/{identifier}/upsert", () => {
  const procedure = findProcedure("POST", "/v1/contacts/{identifier}/upsert")

  test("upserts by identifier then returns the result of findPublicContactOrFail", async () => {
    upsertByIdentifier.mockResolvedValueOnce({
      contact: { id: "contact-1" },
      isNew: true,
    })
    const publicContact = {
      id: "contact-1",
      firstName: "Ada",
      contactInboxes: [],
    }
    findPublicContactOrFail.mockResolvedValueOnce(publicContact)

    const result = await procedure.handler?.({
      context: { workspace: { id: "workspace-1" } },
      input: { identifier: "id:contact-1", firstName: "Ada" },
    })

    expect(upsertByIdentifier).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "workspace-1",
        identifier: "id:contact-1",
        data: { firstName: "Ada" },
      }),
    )
    expect(findPublicContactOrFail).toHaveBeenCalledWith({
      id: "contact-1",
      workspaceId: "workspace-1",
    })
    expect(result).toEqual(publicContact)
  })

  test("fullName becomes the stored full name; an empty one clears it with null", async () => {
    upsertByIdentifier.mockResolvedValue({
      contact: { id: "contact-1" },
      isNew: false,
    })
    findPublicContactOrFail.mockResolvedValue({ id: "contact-1" })
    const upsert = findProcedure("POST", "/v1/contacts/{identifier}/upsert")

    await upsert.handler?.({
      context: { workspace: { id: "workspace-1" } },
      input: { identifier: "email:ada@example.com", fullName: "Ada Lovelace" },
    })
    await upsert.handler?.({
      context: { workspace: { id: "workspace-1" } },
      input: { identifier: "email:ada@example.com", fullName: "" },
    })

    expect(upsertByIdentifier.mock.calls[0][0].data).toEqual({
      displayName: "Ada Lovelace",
    })
    expect(upsertByIdentifier.mock.calls[1][0].data).toEqual({
      displayName: null,
    })
  })

  test("only spreads fields that were actually provided in the input, not blanking unset ones", async () => {
    upsertByIdentifier.mockResolvedValueOnce({
      contact: { id: "contact-1" },
      isNew: false,
    })
    findPublicContactOrFail.mockResolvedValueOnce({ id: "contact-1" })

    // Only lastName provided — firstName/email/phoneNumber/gender are unset.
    await procedure.handler?.({
      context: { workspace: { id: "workspace-1" } },
      input: { identifier: "id:contact-1", lastName: "Lovelace" },
    })

    expect(upsertByIdentifier).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { lastName: "Lovelace" },
      }),
    )
    const call = upsertByIdentifier.mock.calls.at(-1)?.[0]
    expect(call.data).not.toHaveProperty("firstName")
    expect(call.data).not.toHaveProperty("email")
    expect(call.data).not.toHaveProperty("phoneNumber")
    expect(call.data).not.toHaveProperty("gender")
  })
})

describe("POST /v1/contacts and upsert scope for email and phone", () => {
  test("create passes canViewEmailAndPhone false to the service guard for a member without the permission (not reachable by a mobile member today)", async () => {
    createContact.mockResolvedValueOnce({ contact: { id: "contact-1" } })
    findPublicContactOrFail.mockResolvedValueOnce({
      id: "contact-1",
      email: null,
      phoneNumber: null,
      contactInboxes: [],
    })

    await findProcedure("POST", "/v1/contacts").handler?.({
      context: {
        workspace: { id: "workspace-1" },
        member: { userId: "user-1", permissions: { contacts: true } },
      },
      input: { inboxId: "inbox-1", email: "a@example.com" },
    })

    expect(createContact.mock.calls.at(-1)?.[0]).toMatchObject({
      canViewEmailAndPhone: false,
    })
  })

  test("upsert passes canViewEmailAndPhone true to the service guard for a workspace token and a member with the permission (member not reachable today)", async () => {
    const procedure = findProcedure("POST", "/v1/contacts/{identifier}/upsert")
    for (const member of [
      undefined,
      { userId: "user-1", permissions: { emailAndPhone: true } },
    ]) {
      upsertByIdentifier.mockResolvedValueOnce({
        contact: { id: "contact-1" },
        isNew: false,
      })
      findPublicContactOrFail.mockResolvedValueOnce({
        id: "contact-1",
        email: null,
        phoneNumber: null,
      })
      await procedure.handler?.({
        context: { workspace: { id: "workspace-1" }, member },
        input: { identifier: "id:contact-1", email: "a@example.com" },
      })
      expect(upsertByIdentifier.mock.calls.at(-1)?.[0]).toMatchObject({
        canViewEmailAndPhone: true,
      })
    }
  })

  test("upsert passes canViewEmailAndPhone false to the service guard for a member without the permission (not reachable by a mobile member today)", async () => {
    upsertByIdentifier.mockResolvedValueOnce({
      contact: { id: "contact-1" },
      isNew: false,
    })
    findPublicContactOrFail.mockResolvedValueOnce({
      id: "contact-1",
      email: null,
      phoneNumber: null,
    })

    await findProcedure("POST", "/v1/contacts/{identifier}/upsert").handler?.({
      context: {
        workspace: { id: "workspace-1" },
        member: { userId: "user-1", permissions: { contacts: true } },
      },
      input: { identifier: "id:1", phoneNumber: "+84900000000" },
    })

    expect(upsertByIdentifier.mock.calls.at(-1)?.[0]).toMatchObject({
      canViewEmailAndPhone: false,
    })
  })
})

describe("a member without the email and phone permission on upsert and find-by-custom-field (defence in depth, not member-reachable today)", () => {
  const member = { userId: "user-1", permissions: { contacts: true } }
  const context = { workspace: { id: "workspace-1" }, member }
  const upsert = findProcedure("POST", "/v1/contacts/{identifier}/upsert")
  const findByCustomField = findProcedure(
    "GET",
    "/v1/contacts/find-by-custom-field",
  )

  test.each([
    "phone:+84900000000",
    "email:ada@example.com",
  ])("upsert answers %s with the 404 of a missing contact, before any lookup or write", async (identifier) => {
    await expect(
      upsert.handler?.({ context, input: { identifier, firstName: "Ada" } }),
    ).rejects.toMatchObject({ message: "Contact not found" })

    expect(resolveContactId).not.toHaveBeenCalled()
    expect(upsertByIdentifier).not.toHaveBeenCalled()
  })

  test("upsert of an existing contact outside the member's scope is a 404 and writes nothing", async () => {
    resolveContactId.mockResolvedValueOnce("contact-9")
    findByIdOrFail.mockRejectedValueOnce(
      Object.assign(new Error("Contact not found"), { code: "notFound" }),
    )

    await expect(
      upsert.handler?.({
        context,
        input: { identifier: "id:9", firstName: "Ada" },
      }),
    ).rejects.toMatchObject({ message: "Contact not found" })

    expect(upsertByIdentifier).not.toHaveBeenCalled()
  })

  test("upsert of a contact that does not exist yet still reaches the service", async () => {
    const { notFoundException } = await import("@chatbotx.io/business/errors")
    resolveContactId.mockRejectedValueOnce(
      notFoundException("Contact not found"),
    )
    upsertByIdentifier.mockResolvedValueOnce({
      contact: { id: "contact-2" },
      isNew: true,
    })
    findPublicContactOrFail.mockResolvedValueOnce({
      id: "contact-2",
      email: null,
      phoneNumber: null,
    })

    await upsert.handler?.({
      context,
      input: { identifier: "id:2", firstName: "Ada" },
    })

    expect(upsertByIdentifier).toHaveBeenCalledTimes(1)
  })

  test.each([
    "email",
    "phone",
  ])("find-by-custom-field rejects the %s id without a lookup", async (customFieldId) => {
    await expect(
      findByCustomField.handler?.({
        context,
        input: { customFieldId, value: "x" },
      }),
    ).rejects.toMatchObject({ message: "Contact not found" })

    expect(listByCustomFieldValue).not.toHaveBeenCalled()
  })

  test("find-by-custom-field on a custom field passes the member scope and masks email and phone", async () => {
    listByCustomFieldValue.mockResolvedValueOnce({
      data: [
        {
          id: "contact-1",
          email: "ada@example.com",
          phoneNumber: "+84900000000",
        },
      ],
    })

    const result = await findByCustomField.handler?.({
      context,
      input: { customFieldId: "cf-1", value: "gold" },
    })

    expect(listByCustomFieldValue.mock.calls.at(-1)?.[0]).toMatchObject({
      workspaceId: "workspace-1",
      scope: { restrictToAssignedUserId: undefined },
    })
    expect(result.data[0]).toMatchObject({ email: null, phoneNumber: null })
  })

  test("a workspace token is unscoped and unmasked on find-by-custom-field", async () => {
    listByCustomFieldValue.mockResolvedValueOnce({
      data: [{ id: "contact-1", email: "ada@example.com", phoneNumber: null }],
    })

    const result = await findByCustomField.handler?.({
      context: { workspace: { id: "workspace-1" } },
      input: { customFieldId: "email", value: "ada@example.com" },
    })

    expect(listByCustomFieldValue.mock.calls.at(-1)?.[0]).toMatchObject({
      scope: "unscoped",
    })
    expect(result.data[0].email).toBe("ada@example.com")
  })
})

describe("POST /v1/contacts/import", () => {
  const procedure = findProcedure("POST", "/v1/contacts/import")

  test("starts the import with no user and the caller's request info for the audit trail", async () => {
    contactImportService.startImport.mockResolvedValueOnce({ importId: "9" })

    const result = await procedure.handler?.({
      context: { workspace: { id: "workspace-1" } },
      input: {
        fileId: "5",
        channel: "messenger",
        inboxId: "7",
        contactId: "psid",
      },
    })

    expect(contactImportService.startImport).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "workspace-1",
        userId: null,
        inboxId: "7",
        fileId: "5",
        actor: { ipAddress: "203.0.113.9", userAgent: "curl/8" },
      }),
    )
    expect(result).toEqual({ importId: "9" })
  })

  test("documents the 409 for a running import", () => {
    expect(procedure.route.description).toContain("409")
  })
})
