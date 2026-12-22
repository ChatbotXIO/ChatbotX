import { beforeEach, describe, expect, test, vi } from "vitest"

// refreshContactProfile: authorization (findByIdOrFail) gates everything
// else; a missing ContactInbox 404s; otherwise it resolves the channel's
// fetcher factory lazily and forwards whatever
// `contactProfileRefreshService.refresh` decides — including the
// `channelNotCapable` skip, which the service itself now owns.

const mocks = vi.hoisted(() => ({
  findByIdOrFail: vi.fn(),
  findContactInboxByUncached: vi.fn(),
  listContactInboxes: vi.fn(),
  refresh: vi.fn(),
  fetcherFactory: vi.fn(),
  refreshSnapshot: vi.fn(),
  storeSnapshot: vi.fn(),
  describeRecent: vi.fn(),
  recordFailure: vi.fn(),
}))

vi.mock("@chatbotx.io/business", () => ({
  contactService: { findByIdOrFail: mocks.findByIdOrFail },
  contactInboxService: {
    findByUncached: mocks.findContactInboxByUncached,
    listByContactIdUncached: mocks.listContactInboxes,
  },
  contactProfileRefreshService: { refresh: mocks.refresh },
  PROFILE_REFRESH_COOLDOWN_SECONDS: 300,
}))

vi.mock("@chatbotx.io/variables/contact-profile-snapshot", () => ({
  refreshContactProfileSnapshot: mocks.refreshSnapshot,
  storeFetchedProfileSnapshot: mocks.storeSnapshot,
  describeRecentProfileSnapshot: mocks.describeRecent,
  recordProfileSnapshotFailure: mocks.recordFailure,
}))

vi.mock("@chatbotx.io/business/errors", () => ({
  notFoundException: (message: string) => new Error(message),
}))

vi.mock("../profile-fetcher-factories", () => ({
  profileFetcherFactories: {
    messenger: (...args: unknown[]) => mocks.fetcherFactory(...args),
    instagram: (...args: unknown[]) => mocks.fetcherFactory(...args),
    zalo: (...args: unknown[]) => mocks.fetcherFactory(...args),
  },
}))

const { refreshContactProfile } = await import("../refresh-contact-profile")

const WORKSPACE_ID = "ws-1"
const CONTACT_ID = "contact-1"
const CONTACT_INBOX_ID = "ci-1"

// A full contact row, as the service returns it (and as `contactResource`
// parses it); the internal columns are set so the tests prove they are dropped.
const contactRow = (overrides: Record<string, unknown> = {}) => ({
  id: CONTACT_ID,
  workspaceId: WORKSPACE_ID,
  createdAt: new Date("2026-01-01T00:00:00Z"),
  updatedAt: new Date("2026-01-02T00:00:00Z"),
  avatar: null,
  phoneNumber: null,
  email: null,
  emailVerified: false,
  emailOptIn: true,
  smsOptIn: false,
  firstName: null,
  lastName: null,
  displayName: null,
  fullName: null,
  gender: "unknown",
  lastReadAt: null,
  ref: null,
  country: null,
  state: null,
  city: null,
  location: null,
  locale: null,
  timezone: null,
  subscribedAt: null,
  broadcastSubscribedAt: null,
  blockedAt: null,
  totalTagged: 0,
  totalNewTagged: 0,
  tagsChangedAt: new Date("2026-01-03T00:00:00Z"),
  phoneNumberClearedAt: new Date("2026-01-04T00:00:00Z"),
  ...overrides,
})

// What a client receives: the row without the internal columns.
const clientView = (row: ReturnType<typeof contactRow>) => {
  const {
    displayName: _displayName,
    tagsChangedAt: _tagsChangedAt,
    phoneNumberClearedAt: _phoneNumberClearedAt,
    ...rest
  } = row
  return rest
}

describe("refreshContactProfile", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.listContactInboxes.mockResolvedValue([])
  })

  test("throws before any inbox/channel work when the contact is out of scope", async () => {
    mocks.findByIdOrFail.mockRejectedValueOnce(new Error("Contact not found"))

    await expect(
      refreshContactProfile({
        workspaceId: WORKSPACE_ID,
        contactId: CONTACT_ID,
        contactInboxId: CONTACT_INBOX_ID,
        canViewEmailAndPhone: true,
      }),
    ).rejects.toThrow("Contact not found")

    expect(mocks.findContactInboxByUncached).not.toHaveBeenCalled()
    expect(mocks.refresh).not.toHaveBeenCalled()
  })

  test("forwards the service's channelNotCapable skip for a non-capable channel without ever invoking a fetcher factory", async () => {
    mocks.findByIdOrFail.mockResolvedValueOnce({ id: CONTACT_ID })
    mocks.findContactInboxByUncached.mockResolvedValueOnce({
      id: CONTACT_INBOX_ID,
      contactId: CONTACT_ID,
      channel: "webchat",
      inboxId: "inbox-1",
      sourceId: "source-1",
      language: "en",
    })
    mocks.refresh.mockResolvedValueOnce({
      status: "skipped",
      reason: "channelNotCapable",
    })

    const result = await refreshContactProfile({
      workspaceId: WORKSPACE_ID,
      contactId: CONTACT_ID,
      contactInboxId: CONTACT_INBOX_ID,
      canViewEmailAndPhone: true,
    })

    expect(result).toEqual({ status: "skipped", reason: "channelNotCapable" })
    expect(mocks.fetcherFactory).not.toHaveBeenCalled()
  })

  test("refreshes via the resolved channel fetcher and forwards the service result", async () => {
    mocks.findByIdOrFail.mockResolvedValueOnce({ id: CONTACT_ID })
    mocks.findContactInboxByUncached.mockResolvedValueOnce({
      id: CONTACT_INBOX_ID,
      contactId: CONTACT_ID,
      channel: "messenger",
      inboxId: "inbox-1",
      sourceId: "source-1",
      language: "en",
    })
    const fetchProfile = vi.fn()
    mocks.fetcherFactory.mockReturnValueOnce(fetchProfile)
    const updatedContact = contactRow({ firstName: "Ada" })
    mocks.refresh.mockResolvedValueOnce({
      status: "updated",
      contact: updatedContact,
      language: "vi",
    })

    const result = await refreshContactProfile({
      workspaceId: WORKSPACE_ID,
      contactId: CONTACT_ID,
      contactInboxId: CONTACT_INBOX_ID,
      canViewEmailAndPhone: true,
    })

    expect(mocks.refresh).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: WORKSPACE_ID,
        contactId: CONTACT_ID,
        source: "channelApi",
        accessScope: undefined,
      }),
    )

    // The fetcher factory is only invoked lazily, when the service's
    // `fetchProfile` callback is actually called.
    const call = mocks.refresh.mock.calls[0]?.[0]
    expect(mocks.fetcherFactory).not.toHaveBeenCalled()
    await call.fetchProfile()
    expect(mocks.fetcherFactory).toHaveBeenCalledWith({
      workspaceId: WORKSPACE_ID,
      inboxId: "inbox-1",
      sourceId: "source-1",
    })

    expect(result).toEqual({
      status: "updated",
      contact: clientView(updatedContact),
      language: "vi",
    })
  })

  test("threads accessScope through to the profile refresh service", async () => {
    mocks.findByIdOrFail.mockResolvedValueOnce({ id: CONTACT_ID })
    mocks.findContactInboxByUncached.mockResolvedValueOnce({
      id: CONTACT_INBOX_ID,
      contactId: CONTACT_ID,
      channel: "messenger",
      inboxId: "inbox-1",
      sourceId: "source-1",
      language: "en",
    })
    mocks.fetcherFactory.mockReturnValueOnce(vi.fn())
    mocks.refresh.mockResolvedValueOnce({ status: "unavailable" })
    const accessScope = { restrictToAssignedUserId: "user-1" }

    const result = await refreshContactProfile({
      workspaceId: WORKSPACE_ID,
      contactId: CONTACT_ID,
      contactInboxId: CONTACT_INBOX_ID,
      canViewEmailAndPhone: true,
      accessScope,
    })

    expect(mocks.findByIdOrFail).toHaveBeenCalledWith({
      workspaceId: WORKSPACE_ID,
      id: CONTACT_ID,
      accessScope,
    })
    expect(mocks.refresh).toHaveBeenCalledWith(
      expect.objectContaining({ accessScope }),
    )
    expect(result).toEqual({ status: "unavailable" })
  })

  test("masks email, phone and phone/email-like inbox ids for a member without emailAndPhone", async () => {
    const refreshed = contactRow({
      firstName: "Ada",
      email: "ada@example.com",
      phoneNumber: "+84900000001",
    })
    const run = async (canViewEmailAndPhone: boolean) => {
      mocks.findByIdOrFail.mockResolvedValueOnce({ id: CONTACT_ID })
      mocks.findContactInboxByUncached.mockResolvedValueOnce({
        id: CONTACT_INBOX_ID,
        contactId: CONTACT_ID,
        channel: "messenger",
        inboxId: "inbox-1",
        sourceId: "source-1",
        language: "en",
      })
      mocks.refresh.mockResolvedValueOnce({
        status: "updated",
        contact: refreshed,
      })
      return await refreshContactProfile({
        workspaceId: WORKSPACE_ID,
        contactId: CONTACT_ID,
        contactInboxId: CONTACT_INBOX_ID,
        canViewEmailAndPhone,
      })
    }

    const restricted = await run(false)
    expect(restricted).toMatchObject({
      status: "updated",
      contact: { firstName: "Ada", email: null, phoneNumber: null },
    })
    expect(JSON.stringify(restricted)).not.toContain("84900000001")
    expect(JSON.stringify(restricted)).not.toContain("ada@example.com")

    expect(await run(true)).toEqual({
      status: "updated",
      contact: clientView(refreshed),
      language: undefined,
    })
  })

  test("never returns the stored full-name text of the refreshed contact", async () => {
    mocks.findByIdOrFail.mockResolvedValueOnce({ id: CONTACT_ID })
    mocks.findContactInboxByUncached.mockResolvedValueOnce({
      id: CONTACT_INBOX_ID,
      contactId: CONTACT_ID,
      channel: "messenger",
      inboxId: "inbox-1",
      sourceId: "source-1",
    })
    mocks.refresh.mockResolvedValueOnce({
      status: "updated",
      contact: contactRow({
        fullName: "Nagy Laszlo Bence",
        displayName: "Nagy Laszlo Bence",
      }),
    })

    const result = await refreshContactProfile({
      workspaceId: WORKSPACE_ID,
      contactId: CONTACT_ID,
      contactInboxId: CONTACT_INBOX_ID,
      canViewEmailAndPhone: true,
    })

    expect(result).toMatchObject({
      contact: { fullName: "Nagy Laszlo Bence" },
    })
    expect(JSON.stringify(result)).not.toContain("displayName")
    expect(JSON.stringify(result)).not.toContain("tagsChangedAt")
    expect(JSON.stringify(result)).not.toContain("phoneNumberClearedAt")
  })

  test("forwards the refresh mode, and defaults to the service's automatic one", async () => {
    mocks.findByIdOrFail.mockResolvedValue({ id: CONTACT_ID })
    mocks.findContactInboxByUncached.mockResolvedValue({
      id: CONTACT_INBOX_ID,
      contactId: CONTACT_ID,
      channel: "messenger",
      inboxId: "inbox-1",
      sourceId: "source-1",
    })
    mocks.refresh.mockResolvedValue({ status: "unavailable" })
    const base = {
      workspaceId: WORKSPACE_ID,
      contactId: CONTACT_ID,
      contactInboxId: CONTACT_INBOX_ID,
      canViewEmailAndPhone: true,
    }

    await refreshContactProfile({ ...base, mode: "explicit" })
    await refreshContactProfile(base)

    expect(mocks.refresh.mock.calls[0]?.[0].mode).toBe("explicit")
    expect(mocks.refresh.mock.calls[1]?.[0].mode).toBeUndefined()
  })

  describe("without a contactInboxId", () => {
    const inboxRow = (
      id: string,
      channel: string,
      lastMessageAt: string | null,
      status: "connected" | "disconnected" = "connected",
    ) => ({
      id,
      contactId: CONTACT_ID,
      channel,
      inboxId: `inbox-${id}`,
      sourceId: `source-${id}`,
      language: null,
      lastMessageAt: lastMessageAt ? new Date(lastMessageAt) : null,
      inbox: { name: `Inbox ${id}`, status },
    })

    test("uses the newest on-demand-capable inbox of the contact, in this workspace", async () => {
      mocks.findByIdOrFail.mockResolvedValueOnce({ id: CONTACT_ID })
      mocks.listContactInboxes.mockResolvedValueOnce([
        inboxRow("ci-old", "messenger", "2026-01-01"),
        inboxRow("ci-web", "webchat", "2026-12-01"),
        inboxRow("ci-new", "messenger", "2026-06-01"),
      ])
      mocks.fetcherFactory.mockReturnValueOnce(vi.fn())
      mocks.refresh.mockResolvedValueOnce({ status: "unavailable" })

      await refreshContactProfile({
        workspaceId: WORKSPACE_ID,
        contactId: CONTACT_ID,
        mode: "explicit",
        canViewEmailAndPhone: true,
      })

      expect(mocks.listContactInboxes).toHaveBeenCalledWith({
        workspaceId: WORKSPACE_ID,
        contactId: CONTACT_ID,
      })
      expect(mocks.findContactInboxByUncached).not.toHaveBeenCalled()
      expect(mocks.refresh.mock.calls[0]?.[0].contactInbox.id).toBe("ci-new")
    })

    test("leaves out a disconnected inbox even when it is the newest", async () => {
      mocks.findByIdOrFail.mockResolvedValueOnce({ id: CONTACT_ID })
      mocks.listContactInboxes.mockResolvedValueOnce([
        inboxRow("ci-connected", "messenger", "2026-01-01"),
        inboxRow("ci-lost", "messenger", "2026-12-01", "disconnected"),
      ])
      mocks.fetcherFactory.mockReturnValueOnce(vi.fn())
      mocks.refresh.mockResolvedValueOnce({ status: "unavailable" })

      await refreshContactProfile({
        workspaceId: WORKSPACE_ID,
        contactId: CONTACT_ID,
        mode: "explicit",
        canViewEmailAndPhone: true,
      })

      expect(mocks.refresh.mock.calls[0]?.[0].contactInbox.id).toBe(
        "ci-connected",
      )
    })

    test("skips with channelNotCapable when every capable inbox is disconnected", async () => {
      mocks.findByIdOrFail.mockResolvedValueOnce({ id: CONTACT_ID })
      mocks.listContactInboxes.mockResolvedValueOnce([
        inboxRow("ci-lost", "messenger", "2026-12-01", "disconnected"),
      ])

      const result = await refreshContactProfile({
        workspaceId: WORKSPACE_ID,
        contactId: CONTACT_ID,
        mode: "explicit",
        canViewEmailAndPhone: true,
      })

      expect(result).toEqual({ status: "skipped", reason: "channelNotCapable" })
      expect(mocks.refresh).not.toHaveBeenCalled()
    })

    test("skips with channelNotCapable when no inbox can look the profile up", async () => {
      mocks.findByIdOrFail.mockResolvedValueOnce({ id: CONTACT_ID })
      mocks.listContactInboxes.mockResolvedValueOnce([
        inboxRow("ci-web", "webchat", "2026-12-01"),
      ])

      const result = await refreshContactProfile({
        workspaceId: WORKSPACE_ID,
        contactId: CONTACT_ID,
        mode: "explicit",
        canViewEmailAndPhone: true,
      })

      expect(result).toEqual({ status: "skipped", reason: "channelNotCapable" })
      expect(mocks.refresh).not.toHaveBeenCalled()
    })

    test("an out-of-scope contact fails before any inbox is read", async () => {
      mocks.findByIdOrFail.mockRejectedValueOnce(new Error("Contact not found"))

      await expect(
        refreshContactProfile({
          workspaceId: WORKSPACE_ID,
          contactId: CONTACT_ID,
          canViewEmailAndPhone: true,
        }),
      ).rejects.toThrow("Contact not found")
      expect(mocks.listContactInboxes).not.toHaveBeenCalled()
    })
  })

  test("a missing inbox id, or one that is not the contact's, is a 404 (the lookup is bound to the contact)", async () => {
    mocks.findByIdOrFail.mockResolvedValueOnce({ id: CONTACT_ID })
    mocks.findContactInboxByUncached.mockResolvedValueOnce(undefined)

    await expect(
      refreshContactProfile({
        workspaceId: WORKSPACE_ID,
        contactId: CONTACT_ID,
        contactInboxId: "ci-of-another-workspace",
        canViewEmailAndPhone: true,
      }),
    ).rejects.toThrow("Contact inbox not found")
    expect(mocks.findContactInboxByUncached).toHaveBeenCalledWith({
      where: { id: "ci-of-another-workspace", contactId: CONTACT_ID },
    })
    expect(mocks.refresh).not.toHaveBeenCalled()
  })
  describe("channel facts (follows the business, follower count...)", () => {
    const factsInboxRow = (
      id: string,
      channel: string,
      lastMessageAt: string,
      status: "connected" | "disconnected" = "connected",
    ) => ({
      id,
      contactId: CONTACT_ID,
      channel,
      inboxId: `inbox-${id}`,
      sourceId: `source-${id}`,
      language: null,
      lastMessageAt: new Date(lastMessageAt),
      inbox: { name: `Inbox ${id}`, status },
    })
    const snapshot = {
      followsBusiness: true,
      businessFollowsContact: false,
      accountVerified: null,
      followerCount: 42,
    }

    const arrange = (requestedChannel: string) => {
      // Drops any queued one-shot answer an earlier test left behind.
      for (const mock of [
        mocks.refresh,
        mocks.fetcherFactory,
        mocks.refreshSnapshot,
        mocks.storeSnapshot,
        mocks.describeRecent,
        mocks.recordFailure,
      ]) {
        mock.mockReset()
      }
      mocks.findByIdOrFail.mockResolvedValue({ id: CONTACT_ID })
      mocks.findContactInboxByUncached.mockImplementation(
        async ({ where }: { where: { id: string } }) => ({
          id: where.id,
          contactId: CONTACT_ID,
          channel: where.id === CONTACT_INBOX_ID ? requestedChannel : "zalo",
          inboxId: `inbox-${where.id}`,
          sourceId: `source-${where.id}`,
          language: null,
        }),
      )
      mocks.fetcherFactory.mockReturnValue(vi.fn())
      mocks.refresh.mockResolvedValue({ status: "unavailable" })
      mocks.refreshSnapshot.mockResolvedValue({ status: "updated", snapshot })
    }
    const run = (mode?: "automatic" | "explicit") =>
      refreshContactProfile({
        workspaceId: WORKSPACE_ID,
        contactId: CONTACT_ID,
        contactInboxId: CONTACT_INBOX_ID,
        mode,
        canViewEmailAndPhone: true,
      })

    test("one lookup carries the facts: they are stored from it and the channel is not called a second time", async () => {
      arrange("zalo")
      const fetchProfile = vi.fn().mockResolvedValue({
        sourceId: "source-ci-1",
        profileSnapshot: snapshot,
      })
      mocks.fetcherFactory.mockReturnValue(fetchProfile)
      let startedBefore = 0
      mocks.refresh.mockImplementation(
        async (input: { fetchProfile: () => Promise<unknown> }) => {
          startedBefore = Date.now()
          await input.fetchProfile()
          return { status: "unavailable" }
        },
      )
      mocks.storeSnapshot.mockResolvedValue({ status: "updated", snapshot })

      const result = await run("explicit")

      expect(mocks.fetcherFactory).toHaveBeenCalledWith(
        expect.objectContaining({ includeProfileSnapshot: true }),
      )
      expect(mocks.storeSnapshot).toHaveBeenCalledWith({
        contactInbox: expect.objectContaining({ id: CONTACT_INBOX_ID }),
        snapshot,
        observedAt: expect.any(Date),
      })
      // Taken before the lookup runs, so an event that lands meanwhile is newer.
      expect(
        mocks.storeSnapshot.mock.calls[0]?.[0].observedAt.getTime(),
      ).toBeLessThanOrEqual(startedBefore)
      expect(mocks.refreshSnapshot).not.toHaveBeenCalled()
      expect(result).toEqual({
        status: "unavailable",
        profileFacts: {
          status: "updated",
          contactInboxId: CONTACT_INBOX_ID,
          followsBusiness: true,
          followerCount: 42,
        },
      })
      // The requested row is reused: no list query, no second read.
      expect(mocks.listContactInboxes).not.toHaveBeenCalled()
      expect(mocks.findContactInboxByUncached).toHaveBeenCalledTimes(1)
    })

    test("a lookup that ran but failed reports the facts as failed without a second channel call", async () => {
      arrange("zalo")
      mocks.fetcherFactory.mockReturnValue(
        vi.fn().mockRejectedValue(new Error("down")),
      )
      mocks.refresh.mockImplementation(
        async (input: { fetchProfile: () => Promise<unknown> }) => {
          await input.fetchProfile().catch(() => undefined)
          return { status: "failed" }
        },
      )

      await expect(run("explicit")).resolves.toEqual({
        status: "failed",
        profileFacts: { status: "failed", contactInboxId: CONTACT_INBOX_ID },
      })
      expect(mocks.refreshSnapshot).not.toHaveBeenCalled()
      expect(mocks.storeSnapshot).not.toHaveBeenCalled()
      // Remembered, so the immediate retry that hits the cooldown reports it.
      expect(mocks.recordFailure).toHaveBeenCalledWith(CONTACT_INBOX_ID)

      mocks.refresh.mockResolvedValue({
        status: "skipped",
        reason: "coolingDown",
      })
      mocks.describeRecent.mockResolvedValue({ status: "failed" })
      await expect(run("explicit")).resolves.toMatchObject({
        profileFacts: { status: "failed", contactInboxId: CONTACT_INBOX_ID },
      })
    })

    test("a cooling-down lookup makes no channel call and reports what the recent refresh stored (read through the cooldown window)", async () => {
      arrange("zalo")
      mocks.refresh.mockResolvedValue({
        status: "skipped",
        reason: "coolingDown",
      })
      mocks.describeRecent.mockResolvedValue({
        status: "recentlyRefreshed",
        snapshot,
      })

      const result = await run("explicit")

      expect(mocks.describeRecent).toHaveBeenCalledWith({
        contactInbox: expect.objectContaining({ id: CONTACT_INBOX_ID }),
        windowMs: 300_000,
      })
      expect(mocks.refreshSnapshot).not.toHaveBeenCalled()
      expect(mocks.storeSnapshot).not.toHaveBeenCalled()
      expect(mocks.fetcherFactory).not.toHaveBeenCalled()
      expect(result).toEqual({
        status: "skipped",
        reason: "coolingDown",
        profileFacts: {
          status: "recentlyRefreshed",
          contactInboxId: CONTACT_INBOX_ID,
          followsBusiness: true,
          followerCount: 42,
        },
      })
    })

    test("a cooling-down lookup whose earlier attempt failed to store reports the facts as failed (store failure, then an immediate retry)", async () => {
      arrange("zalo")
      mocks.fetcherFactory.mockReturnValue(
        vi.fn().mockResolvedValue({ profileSnapshot: snapshot }),
      )
      mocks.refresh.mockImplementationOnce(
        async (input: { fetchProfile: () => Promise<unknown> }) => {
          await input.fetchProfile()
          return { status: "unavailable" }
        },
      )
      mocks.storeSnapshot.mockResolvedValue({ status: "failed" })

      const first = await run("explicit")
      expect(first).toMatchObject({
        profileFacts: { status: "failed", contactInboxId: CONTACT_INBOX_ID },
      })

      mocks.refresh.mockResolvedValue({
        status: "skipped",
        reason: "coolingDown",
      })
      mocks.describeRecent.mockResolvedValue({ status: "failed" })

      await expect(run("explicit")).resolves.toMatchObject({
        status: "skipped",
        profileFacts: { status: "failed", contactInboxId: CONTACT_INBOX_ID },
      })
      expect(mocks.fetcherFactory).toHaveBeenCalledTimes(1)
    })

    test("a cooling-down lookup with no recent refresh known omits the facts instead of claiming one", async () => {
      arrange("zalo")
      mocks.refresh.mockResolvedValue({
        status: "skipped",
        reason: "coolingDown",
      })
      mocks.describeRecent.mockResolvedValue({ status: "notRefreshed" })

      await expect(run("explicit")).resolves.toEqual({
        status: "skipped",
        reason: "coolingDown",
      })
    })

    test("an Instagram profile that fails stays failed even though its facts fetch works: the facts are their own, shared fetch", async () => {
      arrange("instagram")
      mocks.fetcherFactory.mockReturnValue(
        vi.fn().mockRejectedValue(new Error("profile down")),
      )
      mocks.refresh.mockImplementation(
        async (input: { fetchProfile: () => Promise<unknown> }) => {
          await input.fetchProfile().catch(() => undefined)
          return { status: "failed" }
        },
      )

      const result = await run("explicit")

      expect(mocks.fetcherFactory).toHaveBeenCalledWith(
        expect.not.objectContaining({ includeProfileSnapshot: true }),
      )
      expect(mocks.refreshSnapshot).toHaveBeenCalledWith({
        contactInbox: expect.objectContaining({ id: CONTACT_INBOX_ID }),
        workspaceId: WORKSPACE_ID,
        dedupeConcurrentFetches: true,
      })
      expect(result).toMatchObject({
        status: "failed",
        profileFacts: { status: "updated", contactInboxId: CONTACT_INBOX_ID },
      })
    })

    test("a fetch lost to another click is reported as recently refreshed, not updated", async () => {
      arrange("instagram")
      mocks.refresh.mockResolvedValue({
        status: "skipped",
        reason: "coolingDown",
      })
      mocks.refreshSnapshot.mockResolvedValue({
        status: "recentlyRefreshed",
        snapshot: null,
      })

      await expect(run("explicit")).resolves.toMatchObject({
        profileFacts: {
          status: "recentlyRefreshed",
          contactInboxId: CONTACT_INBOX_ID,
          followsBusiness: null,
          followerCount: null,
        },
      })
    })

    test("another connection's facts are fetched alongside the profile lookup, not after it", async () => {
      arrange("messenger")
      mocks.listContactInboxes.mockResolvedValue([
        factsInboxRow("ci-msg", "messenger", "2026-12-01"),
        factsInboxRow("ci-ig", "instagram", "2026-01-01"),
      ])
      let finishProfile: (value: unknown) => void = () => undefined
      mocks.refresh.mockReturnValue(
        new Promise((resolve) => {
          finishProfile = resolve
        }),
      )

      const pending = refreshContactProfile({
        workspaceId: WORKSPACE_ID,
        contactId: CONTACT_ID,
        mode: "explicit",
        canViewEmailAndPhone: true,
      })
      await vi.waitFor(() => expect(mocks.refreshSnapshot).toHaveBeenCalled())
      finishProfile({ status: "unavailable" })

      await expect(pending).resolves.toMatchObject({
        profileFacts: { status: "updated", contactInboxId: "ci-ig" },
      })
      expect(mocks.listContactInboxes).toHaveBeenCalledTimes(1)
      expect(mocks.refresh.mock.calls[0]?.[0].contactInbox.id).toBe("ci-msg")
      expect(mocks.refreshSnapshot).toHaveBeenCalledWith(
        expect.objectContaining({
          contactInbox: expect.objectContaining({ id: "ci-ig" }),
        }),
      )
    })

    test.each([
      ["automatic", "automatic" as const],
      ["no mode", undefined],
    ])("%s refresh never fetches facts", async (_name, mode) => {
      arrange("instagram")

      const result = await run(mode)

      expect(mocks.refreshSnapshot).not.toHaveBeenCalled()
      expect(result).not.toHaveProperty("profileFacts")
    })

    test("a requested inbox whose channel has no facts refreshes no other connection's facts", async () => {
      arrange("messenger")
      mocks.listContactInboxes.mockResolvedValue([
        factsInboxRow(CONTACT_INBOX_ID, "messenger", "2026-12-01"),
        factsInboxRow("ci-zalo-new", "zalo", "2026-06-01"),
      ])

      const result = await run("explicit")

      expect(mocks.refreshSnapshot).not.toHaveBeenCalled()
      expect(mocks.listContactInboxes).not.toHaveBeenCalled()
      expect(result).toEqual({ status: "unavailable" })
    })

    test("a channel that failed to answer is reported without hiding the profile result", async () => {
      arrange("instagram")
      mocks.refresh.mockResolvedValue({ status: "failed" })
      mocks.refreshSnapshot.mockResolvedValue({ status: "failed" })

      await expect(run("explicit")).resolves.toEqual({
        status: "failed",
        profileFacts: { status: "failed", contactInboxId: CONTACT_INBOX_ID },
      })
    })

    test("a not-supported outcome adds nothing to the result", async () => {
      arrange("instagram")
      mocks.refreshSnapshot.mockResolvedValue({ status: "notSupported" })

      await expect(run("explicit")).resolves.toEqual({ status: "unavailable" })
    })
  })
})
