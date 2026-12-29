import { beforeEach, describe, expect, test, vi } from "vitest"

const HEX_64_PATTERN = /^[0-9a-f]{64}$/
const DEFAULT_NAME_PATTERN = /^Link \d{4}-\d{2}-\d{2}$/

const {
  transaction,
  tx,
  repository,
  memberRepo,
  connectLink,
  audit,
  supportAccess,
} = vi.hoisted(() => {
  const txClient = { tag: "tx", execute: vi.fn(async () => undefined) }
  return {
    tx: txClient,
    transaction: vi.fn(
      async (fn: (t: unknown) => Promise<unknown>) => await fn(txClient),
    ),
    memberRepo: { lockMembershipForShare: vi.fn() },
    repository: {
      insert: vi.fn(),
      countActive: vi.fn(),
      findById: vi.fn(),
      findByTokenHash: vi.fn(),
      lockByTokenHash: vi.fn(),
      lockChild: vi.fn(),
      revokeLockedChild: vi.fn(),
      clearBrowserNonces: vi.fn(),
      findChildBundleId: vi.fn(),
      lockIssuersForKeyShare: vi.fn(),
      summarizeAccounts: vi.fn(),
      findTokenEncrypted: vi.fn(),
      lockById: vi.fn(),
      update: vi.fn(),
      revoke: vi.fn(),
      touchOpened: vi.fn(),
      countConnectedAccounts: vi.fn(),
      countOccupiedChildren: vi.fn(),
      findChildByAttemptHash: vi.fn(),
      revokeUnfinishedChildren: vi.fn(),
      list: vi.fn(),
      databaseNow: vi.fn(),
      listAccounts: vi.fn(),
      upsertAccount: vi.fn(),
      clearExpiredTokens: vi.fn(),
      purgeFinishedStep: vi.fn(),
      findAttemptByBrowserCookie: vi.fn(),
      finishFailedChild: vi.fn(),
    },
    connectLink: {
      createBundleChild: vi.fn(),
      consumeOrThrow: vi.fn(),
      assertIssuerLive: vi.fn(async () => undefined),
      parseBrowserCookie: vi.fn(),
    },
    audit: vi.fn(async () => undefined),
    supportAccess: vi.fn(async () => false),
  }
})

vi.mock("@chatbotx.io/database/client", () => ({
  db: { transaction },
}))
vi.mock("@chatbotx.io/database/repositories", () => ({
  connectLinkBundleRepository: repository,
  workspaceMemberRepository: memberRepo,
}))
vi.mock("@chatbotx.io/encryption", () => ({
  encryptUtils: {
    encryptObject: vi.fn(async (value: unknown) => ({ sealed: value })),
    decryptObject: vi.fn(async (data: { sealed: unknown }) => data.sealed),
  },
}))
vi.mock("../src/connect-link", () => ({
  connectLinkService: connectLink,
}))
vi.mock("../src/audit/dispatcher", () => ({
  dispatchAuditRecord: audit,
}))
vi.mock("../src/workspace-support-access/consent", () => ({
  isSupportConsentRequired: async () => true,
}))
vi.mock("../src/workspace-support-access/resolve-access", () => ({
  hasSupportAdminAccess: supportAccess,
}))
vi.mock("../src/logger", () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() },
}))

const {
  CONNECT_LINK_BUNDLE_TOKEN_PREFIX,
  connectLinkBundleService,
  deriveConnectLinkBundleStatus,
} = await import("../src/connect-link-bundle/service")
const { hashToken } = await import("../src/workspace-api-token/credentials")

const HOUR = 60 * 60 * 1000
const NOW = Date.now()
const future = new Date(NOW + 24 * HOUR)
const past = new Date(NOW - HOUR)

const bundleRow = (overrides: Record<string, unknown> = {}) => ({
  id: "b1",
  workspaceId: "ws1",
  name: "Link",
  providers: ["messenger", "instagram"],
  expiresAt: future,
  revokedAt: null,
  lastOpenedAt: null,
  revision: 3,
  issuerUserId: "u1",
  issuerTokenId: null,
  issuerCredentialId: null,
  createdAt: new Date(NOW),
  updatedAt: new Date(NOW),
  ...overrides,
})

const TOKEN = `${CONNECT_LINK_BUNDLE_TOKEN_PREFIX}abc`

beforeEach(() => {
  vi.clearAllMocks()
  repository.databaseNow.mockResolvedValue(new Date(NOW))
  repository.countConnectedAccounts.mockResolvedValue(new Map())
  repository.countActive.mockResolvedValue(0)
  repository.lockIssuersForKeyShare.mockResolvedValue(true)
  memberRepo.lockMembershipForShare.mockResolvedValue({
    role: "owner",
    permissions: { superAdmin: true },
  })
  supportAccess.mockResolvedValue(false)
  repository.insert.mockImplementation(
    async (values: Record<string, unknown>) => bundleRow(values),
  )
  repository.update.mockImplementation(
    async (input: { values: Record<string, unknown> }) =>
      bundleRow({ ...input.values, revision: 4 }),
  )
})

describe("deriveConnectLinkBundleStatus", () => {
  test.each([
    ["active", { revokedAt: null, expiresAt: future }],
    ["active until turned off", { revokedAt: null, expiresAt: null }],
    ["expired", { revokedAt: null, expiresAt: past }],
    ["turned_off", { revokedAt: past, expiresAt: future }],
  ])("%s", (name, row) => {
    expect(deriveConnectLinkBundleStatus(row)).toBe(
      name.startsWith("active") ? "active" : (name as "expired" | "turned_off"),
    )
  })

  test("turned off wins over expired", () => {
    expect(
      deriveConnectLinkBundleStatus({ revokedAt: past, expiresAt: past }),
    ).toBe("turned_off")
  })
})

describe("create", () => {
  const base = {
    workspaceId: "ws1",
    providers: ["messenger", "instagram"] as const,
    eligibleProviders: ["messenger", "instagram", "threads"] as const,
    issuerUserId: "u1",
  }

  test("trims the name, deduplicates channels and seals the token under an AAD bound to workspace and id", async () => {
    const { token } = await connectLinkBundleService.create({
      ...base,
      name: "  Agency link  ",
      providers: ["messenger", "messenger", "instagram"],
    })

    const inserted = repository.insert.mock.calls[0][0]
    expect(inserted).toMatchObject({
      workspaceId: "ws1",
      name: "Agency link",
      providers: ["messenger", "instagram"],
      issuerUserId: "u1",
    })
    expect(token.startsWith(CONNECT_LINK_BUNDLE_TOKEN_PREFIX)).toBe(true)
    expect(inserted.tokenHash).not.toContain(token)
    expect(inserted.tokenEncrypted).toEqual({ sealed: { token } })
    const { encryptUtils } = await import("@chatbotx.io/encryption")
    expect(encryptUtils.encryptObject).toHaveBeenCalledWith(
      { token },
      `connect-link-bundle:ws1:${inserted.id}`,
    )
  })

  test("the 100th active link is allowed, the 101st is a 409, and the count runs under the workspace lock", async () => {
    repository.countActive.mockResolvedValue(99)
    await connectLinkBundleService.create(base)
    expect(repository.insert).toHaveBeenCalledTimes(1)
    expect(repository.countActive).toHaveBeenCalledWith(
      { workspaceId: "ws1" },
      tx,
    )
    expect(tx.execute.mock.invocationCallOrder[0]).toBeLessThan(
      repository.countActive.mock.invocationCallOrder[0],
    )

    repository.insert.mockClear()
    repository.countActive.mockResolvedValue(100)
    await expect(connectLinkBundleService.create(base)).rejects.toMatchObject({
      code: "connectLinkBundleLimitReached",
      httpStatusCode: 409,
    })
    expect(repository.insert).not.toHaveBeenCalled()
  })

  test("the issuers are locked before the cap lock, and a gone issuer creates nothing", async () => {
    await connectLinkBundleService.create({
      ...base,
      issuerCredentialId: "account:42",
    })
    expect(repository.lockIssuersForKeyShare).toHaveBeenCalledWith(
      {
        issuerUserId: "u1",
        issuerTokenId: null,
        issuerAccountTokenId: "42",
        issuerOauthGrant: null,
      },
      tx,
    )
    expect(
      repository.lockIssuersForKeyShare.mock.invocationCallOrder[0],
    ).toBeLessThan(tx.execute.mock.invocationCallOrder[0])

    repository.insert.mockClear()
    repository.lockIssuersForKeyShare.mockResolvedValue(false)
    await expect(
      connectLinkBundleService.create({
        ...base,
        issuerCredentialId: "account:42",
      }),
    ).rejects.toMatchObject({
      code: "INVALID_CHATBOT_TOKEN",
      httpStatusCode: 401,
    })
    expect(repository.insert).not.toHaveBeenCalled()
  })

  test.each([
    ["removed from the workspace", undefined],
    [
      "an agent without the admin permission",
      { role: "agent", permissions: {} },
    ],
  ])("creates nothing when the issuer is %s, and says 403 (the credential is fine)", async (_name, membership) => {
    memberRepo.lockMembershipForShare.mockResolvedValue(membership)

    await expect(connectLinkBundleService.create(base)).rejects.toMatchObject({
      code: "connectLinkIssuerNotAdmin",
      httpStatusCode: 403,
    })
    expect(repository.insert).not.toHaveBeenCalled()
  })

  test("a workspace token issuer needs no membership", async () => {
    await connectLinkBundleService.create({
      ...base,
      issuerUserId: null,
      issuerTokenId: "7",
    })

    expect(memberRepo.lockMembershipForShare).not.toHaveBeenCalled()
    expect(repository.insert).toHaveBeenCalled()
  })

  test("an MCP OAuth issuer's grant is locked before the cap lock", async () => {
    await connectLinkBundleService.create({
      ...base,
      issuerCredentialId: "oauth:client-1:u1",
    })

    expect(repository.lockIssuersForKeyShare).toHaveBeenCalledWith(
      expect.objectContaining({
        issuerOauthGrant: { clientId: "client-1", userId: "u1" },
      }),
      tx,
    )
  })

  test("a blank name falls back to 'Link <date>'", async () => {
    await connectLinkBundleService.create({ ...base, name: "   " })
    expect(repository.insert.mock.calls[0][0].name).toMatch(
      DEFAULT_NAME_PATTERN,
    )
  })

  test("defaults to seven days; null means until turned off", async () => {
    await connectLinkBundleService.create(base)
    const days =
      (repository.insert.mock.calls[0][0].expiresAt.getTime() - Date.now()) /
      (24 * HOUR)
    expect(Math.round(days)).toBe(7)

    await connectLinkBundleService.create({ ...base, expiresInDays: null })
    expect(repository.insert.mock.calls[1][0].expiresAt).toBeNull()
  })

  test("rejects an empty channel list and a channel that cannot be offered", async () => {
    await expect(
      connectLinkBundleService.create({ ...base, providers: [] }),
    ).rejects.toMatchObject({ field: "providers" })
    await expect(
      connectLinkBundleService.create({ ...base, providers: ["zalo"] }),
    ).rejects.toMatchObject({
      field: "providers",
      code: "connectLinkProviderNotConnectable",
      httpStatusCode: 422,
    })
    expect(repository.insert).not.toHaveBeenCalled()
  })

  test("names every rejected channel so the caller knows which to drop", async () => {
    await expect(
      connectLinkBundleService.create({
        ...base,
        providers: ["messenger", "zalo", "tiktok"],
      }),
    ).rejects.toMatchObject({
      field: "providers",
      message: expect.stringContaining("zalo, tiktok"),
    })
  })
})

describe("update", () => {
  const input = { id: "b1", workspaceId: "ws1", expectedRevision: 3 }

  test("a stale revision is a 409 and writes nothing", async () => {
    repository.lockById.mockResolvedValue(bundleRow({ revision: 4 }))

    await expect(
      connectLinkBundleService.update({ ...input, name: "x" }),
    ).rejects.toMatchObject({
      code: "connectLinkBundleStale",
      httpStatusCode: 409,
    })
    expect(repository.update).not.toHaveBeenCalled()
    expect(repository.revokeUnfinishedChildren).not.toHaveBeenCalled()
  })

  test("an update the compare-and-set loses is also a 409", async () => {
    repository.lockById.mockResolvedValue(bundleRow())
    repository.update.mockResolvedValue(undefined)

    await expect(
      connectLinkBundleService.update({ ...input, name: "x" }),
    ).rejects.toMatchObject({ httpStatusCode: 409 })
  })

  test.each([
    ["turned off", { revokedAt: past }],
    ["expired", { expiresAt: past }],
  ])("a %s link is a 410", async (_name, overrides) => {
    repository.lockById.mockResolvedValue(bundleRow(overrides))
    await expect(
      connectLinkBundleService.update({ ...input, name: "x" }),
    ).rejects.toMatchObject({
      code: "connectLinkUnavailable",
      httpStatusCode: 410,
    })
  })

  test("an unknown link is a 404", async () => {
    repository.lockById.mockResolvedValue(undefined)
    await expect(
      connectLinkBundleService.update({ ...input, name: "x" }),
    ).rejects.toMatchObject({ httpStatusCode: 404 })
  })

  test("unticking a channel revokes only that channel's attempts, under the lock", async () => {
    repository.lockById.mockResolvedValue(bundleRow())

    await connectLinkBundleService.update({
      ...input,
      providers: ["messenger"],
      eligibleProviders: ["messenger"],
    })

    expect(repository.revokeUnfinishedChildren).toHaveBeenCalledWith(
      {
        workspaceId: "ws1",
        bundleId: "b1",
        providers: ["instagram"],
        // The address is unchanged, so the browser mid-attempt keeps its cookie to be told why.
        keepBrowserNonce: true,
      },
      tx,
    )
    expect(repository.update.mock.calls[0][0].values.providers).toEqual([
      "messenger",
    ])
  })

  test("records what the edit changed in the audit log, never the token", async () => {
    repository.lockById.mockResolvedValue(bundleRow())
    repository.update.mockResolvedValue(
      bundleRow({ name: "Renamed", providers: ["messenger", "tiktok"] }),
    )

    await connectLinkBundleService.update({
      ...input,
      name: "Renamed",
      providers: ["messenger", "tiktok"],
      eligibleProviders: ["messenger", "tiktok"],
    })

    expect(audit).toHaveBeenCalledTimes(1)
    expect(audit).toHaveBeenCalledWith({
      action: "update",
      detail:
        'updated connect link bundle "b1": renamed to "Renamed"; added tiktok; removed instagram',
    })
  })

  test("an update that changes neither the name nor the channels is a validation error", async () => {
    await expect(connectLinkBundleService.update(input)).rejects.toMatchObject({
      field: "name",
    })
    expect(transaction).not.toHaveBeenCalled()
  })

  test("renaming alone cancels nothing", async () => {
    repository.lockById.mockResolvedValue(bundleRow())
    await connectLinkBundleService.update({ ...input, name: "New" })
    expect(repository.revokeUnfinishedChildren).not.toHaveBeenCalled()
  })

  test("the last channel cannot be unticked", async () => {
    repository.lockById.mockResolvedValue(bundleRow())
    await expect(
      connectLinkBundleService.update({
        ...input,
        providers: [],
        eligibleProviders: [],
      }),
    ).rejects.toMatchObject({ field: "providers" })
    expect(repository.revokeUnfinishedChildren).not.toHaveBeenCalled()
  })

  test("a channel no longer offered may stay ticked, but cannot be added", async () => {
    repository.lockById.mockResolvedValue(bundleRow())
    // `instagram` stays although it is no longer eligible.
    await connectLinkBundleService.update({
      ...input,
      providers: ["messenger", "instagram"],
      eligibleProviders: ["messenger"],
    })
    expect(repository.update).toHaveBeenCalledTimes(1)

    await expect(
      connectLinkBundleService.update({
        ...input,
        providers: ["messenger", "instagram", "threads"],
        eligibleProviders: ["messenger"],
      }),
    ).rejects.toMatchObject({ field: "providers" })
  })
})

describe("rotate", () => {
  const input = { id: "b1", workspaceId: "ws1", expectedRevision: 3 }

  test("replaces the token on the same row and revokes every unfinished attempt of the old one", async () => {
    repository.lockById.mockResolvedValue(bundleRow())

    const { token } = await connectLinkBundleService.rotate(input)

    expect(repository.revokeUnfinishedChildren).toHaveBeenCalledWith(
      { workspaceId: "ws1", bundleId: "b1" },
      tx,
    )
    // Finished attempts lose their cookie too, so the old browser is not handed the new address.
    expect(repository.clearBrowserNonces).toHaveBeenCalledWith(
      { workspaceId: "ws1", bundleId: "b1" },
      tx,
    )
    const { values } = repository.update.mock.calls[0][0]
    expect(values.tokenEncrypted).toEqual({ sealed: { token } })
    expect(values).not.toHaveProperty("providers")
  })

  test("a stale revision is a 409 and keeps the old token and attempts", async () => {
    repository.lockById.mockResolvedValue(bundleRow({ revision: 9 }))
    await expect(connectLinkBundleService.rotate(input)).rejects.toMatchObject({
      httpStatusCode: 409,
    })
    expect(repository.revokeUnfinishedChildren).not.toHaveBeenCalled()
    expect(repository.update).not.toHaveBeenCalled()
  })

  test("an expired or turned-off link cannot be re-keyed (410)", async () => {
    repository.lockById.mockResolvedValue(bundleRow({ revokedAt: past }))
    await expect(connectLinkBundleService.rotate(input)).rejects.toMatchObject({
      httpStatusCode: 410,
    })
  })
})

describe("revoke (turn off)", () => {
  const input = { id: "b1", workspaceId: "ws1" }

  test("revokes every unfinished attempt and turns the link off, in one transaction", async () => {
    repository.lockById.mockResolvedValue(bundleRow())
    repository.revoke.mockResolvedValue(bundleRow({ revokedAt: new Date() }))

    const view = await connectLinkBundleService.revoke(input)

    expect(transaction).toHaveBeenCalledTimes(1)
    expect(repository.revokeUnfinishedChildren).toHaveBeenCalledWith(
      { workspaceId: "ws1", bundleId: "b1", keepBrowserNonce: true },
      tx,
    )
    // The cookies stay so a browser coming back from a provider is told the link is off.
    expect(repository.clearBrowserNonces).not.toHaveBeenCalled()
    expect(view.status).toBe("turned_off")
    expect(audit).toHaveBeenCalledTimes(1)
  })

  test("is idempotent for a link that is already off", async () => {
    repository.lockById.mockResolvedValue(bundleRow({ revokedAt: past }))

    const view = await connectLinkBundleService.revoke(input)

    expect(view.status).toBe("turned_off")
    expect(repository.revoke).not.toHaveBeenCalled()
    expect(audit).not.toHaveBeenCalled()
  })

  test("an expired link is read-only (410)", async () => {
    repository.lockById.mockResolvedValue(bundleRow({ expiresAt: past }))
    await expect(connectLinkBundleService.revoke(input)).rejects.toMatchObject({
      httpStatusCode: 410,
    })
  })
})

describe("createAttempt", () => {
  const found = bundleRow()
  const issuerless = bundleRow({ issuerUserId: null })

  beforeEach(() => {
    repository.findByTokenHash.mockResolvedValue(found)
    repository.lockIssuersForKeyShare.mockResolvedValue(true)
    repository.lockByTokenHash.mockResolvedValue(found)
    repository.countOccupiedChildren.mockResolvedValue(0)
    repository.findChildByAttemptHash.mockResolvedValue(undefined)
    connectLink.createBundleChild.mockImplementation(async (values) => ({
      link: { id: "c1", ...values },
      token: "cbx_cl_child",
    }))
  })

  test("mints a one-hour single-use child for a ticked channel, under the bundle lock, copying the issuer", async () => {
    const attempt = await connectLinkBundleService.createAttempt({
      token: TOKEN,
      provider: "messenger",
    })

    expect(attempt).toMatchObject({ kind: "created", token: "cbx_cl_child" })
    // Locked by the token's hash, not by an id resolved earlier.
    expect(repository.lockByTokenHash).toHaveBeenCalledWith(
      { tokenHash: expect.stringMatching(HEX_64_PATTERN) },
      tx,
    )
    // The issuer is locked first, then the bundle, by the token itself.
    expect(repository.lockIssuersForKeyShare).toHaveBeenCalledWith(
      {
        issuerUserId: "u1",
        issuerTokenId: null,
        issuerAccountTokenId: null,
        issuerOauthGrant: null,
      },
      tx,
    )
    expect(
      repository.lockIssuersForKeyShare.mock.invocationCallOrder[0],
    ).toBeLessThan(repository.lockByTokenHash.mock.invocationCallOrder[0])
    expect(repository.countConnectedAccounts).not.toHaveBeenCalled()
    const [child, childTx] = connectLink.createBundleChild.mock.calls[0]
    expect(childTx).toBe(tx)
    expect(child).toMatchObject({
      workspaceId: "ws1",
      bundleId: "b1",
      provider: "messenger",
      issuerUserId: "u1",
    })
    const ttl = child.expiresAt.getTime() - Date.now()
    expect(ttl).toBeGreaterThan(HOUR - 5000)
    expect(ttl).toBeLessThanOrEqual(HOUR)
  })

  test.each([
    [
      "the issuer row is gone",
      () => repository.lockIssuersForKeyShare.mockResolvedValue(false),
    ],
    [
      "the link's issuer changed between the read and the lock",
      () =>
        repository.lockByTokenHash.mockResolvedValue(
          bundleRow({ issuerUserId: null }),
        ),
    ],
    [
      "a New link replaced the address before the lock",
      () => repository.lockByTokenHash.mockResolvedValue(undefined),
    ],
    [
      "the link is not known",
      () => repository.findByTokenHash.mockResolvedValue(undefined),
    ],
  ])("starts no attempt when %s", async (_name, arrange) => {
    arrange()
    await expect(
      connectLinkBundleService.createAttempt({
        token: TOKEN,
        provider: "messenger",
      }),
    ).rejects.toMatchObject({ httpStatusCode: 410 })
    expect(connectLink.createBundleChild).not.toHaveBeenCalled()
  })

  test("a child never outlives a link that expires sooner", async () => {
    const soon = new Date(NOW + 5 * 60 * 1000)
    repository.lockByTokenHash.mockResolvedValue(bundleRow({ expiresAt: soon }))

    await connectLinkBundleService.createAttempt({
      token: TOKEN,
      provider: "messenger",
    })

    expect(connectLink.createBundleChild.mock.calls[0][0].expiresAt).toEqual(
      soon,
    )
  })

  test("the tenth live attempt is allowed, the eleventh is a 429", async () => {
    repository.countOccupiedChildren.mockResolvedValue(9)
    await expect(
      connectLinkBundleService.createAttempt({
        token: TOKEN,
        provider: "messenger",
      }),
    ).resolves.toMatchObject({ kind: "created" })

    repository.countOccupiedChildren.mockResolvedValue(10)
    await expect(
      connectLinkBundleService.createAttempt({
        token: TOKEN,
        provider: "messenger",
      }),
    ).rejects.toMatchObject({
      code: "connectLinkBundleBusy",
      httpStatusCode: 429,
    })
  })

  test("a channel unticked since the page loaded is a 409, not a child", async () => {
    await expect(
      connectLinkBundleService.createAttempt({
        token: TOKEN,
        provider: "threads",
      }),
    ).rejects.toMatchObject({ code: "connectLinkBundleProviderUnavailable" })
    expect(connectLink.createBundleChild).not.toHaveBeenCalled()
  })

  test.each([
    ["an unknown or re-keyed token", undefined],
    ["a turned-off link", bundleRow({ revokedAt: past })],
    ["an expired link", bundleRow({ expiresAt: past })],
  ])("%s is a 410", async (_name, row) => {
    repository.lockByTokenHash.mockResolvedValue(row)
    await expect(
      connectLinkBundleService.createAttempt({
        token: TOKEN,
        provider: "messenger",
      }),
    ).rejects.toMatchObject({ httpStatusCode: 410 })
    expect(connectLink.createBundleChild).not.toHaveBeenCalled()
  })

  test("a link whose issuer was deleted is not usable", async () => {
    repository.lockByTokenHash.mockResolvedValue(issuerless)
    await expect(
      connectLinkBundleService.createAttempt({
        token: TOKEN,
        provider: "messenger",
      }),
    ).rejects.toMatchObject({ httpStatusCode: 410 })
  })

  test.each([
    ["removed from the workspace", undefined],
    [
      "an agent without the admin permission",
      { role: "agent", permissions: {} },
    ],
  ])("starts no attempt when the issuer is %s", async (_name, membership) => {
    memberRepo.lockMembershipForShare.mockResolvedValue(membership)

    await expect(
      connectLinkBundleService.createAttempt({
        token: TOKEN,
        provider: "messenger",
      }),
    ).rejects.toMatchObject({ httpStatusCode: 410 })
    expect(memberRepo.lockMembershipForShare).toHaveBeenCalledWith(
      { userId: "u1", workspaceId: "ws1" },
      tx,
    )
    expect(connectLink.createBundleChild).not.toHaveBeenCalled()
  })

  test("an issuer with no membership row is still served while a platform-support session is open", async () => {
    memberRepo.lockMembershipForShare.mockResolvedValue(undefined)
    supportAccess.mockResolvedValue(true)

    await expect(
      connectLinkBundleService.createAttempt({
        token: TOKEN,
        provider: "messenger",
      }),
    ).resolves.toMatchObject({ kind: "created" })
    expect(supportAccess).toHaveBeenCalledWith({
      userId: "u1",
      workspaceId: "ws1",
      tx,
      supportConsentRequired: true,
    })
  })

  test("an MCP OAuth issuer's grant is locked with the other issuers", async () => {
    repository.findByTokenHash.mockResolvedValue(
      bundleRow({ issuerCredentialId: "oauth:client-1:u1" }),
    )

    await connectLinkBundleService.createAttempt({
      token: TOKEN,
      provider: "messenger",
    })

    expect(repository.lockIssuersForKeyShare).toHaveBeenCalledWith(
      {
        issuerUserId: "u1",
        issuerTokenId: null,
        issuerAccountTokenId: null,
        issuerOauthGrant: { clientId: "client-1", userId: "u1" },
      },
      tx,
    )
  })

  test("an account token's deletion ends the link's attempts: the token row is locked and a gone one starts nothing", async () => {
    repository.findByTokenHash.mockResolvedValue(
      bundleRow({ issuerCredentialId: "account:42" }),
    )

    await connectLinkBundleService.createAttempt({
      token: TOKEN,
      provider: "messenger",
    })
    expect(repository.lockIssuersForKeyShare).toHaveBeenCalledWith(
      expect.objectContaining({ issuerAccountTokenId: "42" }),
      tx,
    )

    repository.lockIssuersForKeyShare.mockResolvedValue(false)
    await expect(
      connectLinkBundleService.createAttempt({
        token: TOKEN,
        provider: "messenger",
      }),
    ).rejects.toMatchObject({ httpStatusCode: 410 })
  })

  test("a token without the bundle prefix never reaches the database", async () => {
    await expect(
      connectLinkBundleService.createAttempt({
        token: "cbx_cl_legacy",
        provider: "messenger",
      }),
    ).rejects.toMatchObject({ httpStatusCode: 410 })
    expect(repository.lockByTokenHash).not.toHaveBeenCalled()
  })

  test("replaying an attempt token returns the same child without minting or counting", async () => {
    const existing = { id: "c1", provider: "messenger" }
    repository.findChildByAttemptHash.mockResolvedValue(existing)

    const attempt = await connectLinkBundleService.createAttempt({
      token: TOKEN,
      provider: "messenger",
      attemptToken: "card-1",
    })

    expect(attempt).toEqual({ kind: "replayed", link: existing })
    expect(connectLink.createBundleChild).not.toHaveBeenCalled()
    expect(repository.countOccupiedChildren).not.toHaveBeenCalled()
  })

  test("an attempt token replayed for another channel is rejected, never handed the first child", async () => {
    repository.findChildByAttemptHash.mockResolvedValue({
      id: "c1",
      provider: "instagram",
    })

    await expect(
      connectLinkBundleService.createAttempt({
        token: TOKEN,
        provider: "messenger",
        attemptToken: "card-1",
      }),
    ).rejects.toMatchObject({ code: "validation" })
  })

  test("stores only a hash of the attempt token", async () => {
    await connectLinkBundleService.createAttempt({
      token: TOKEN,
      provider: "messenger",
      attemptToken: "card-1",
    })
    const hash = connectLink.createBundleChild.mock.calls[0][0].attemptTokenHash
    expect(hash).toMatch(HEX_64_PATTERN)
    expect(hash).not.toContain("card-1")
  })
})

describe("releaseAttempt", () => {
  const CHILD_TOKEN = "cbx_cl_child-token"

  test("revokes an attempt that has no session yet", async () => {
    repository.lockChild.mockResolvedValue({
      id: "c1",
      tokenHash: await hashToken(CHILD_TOKEN),
      activeSessionId: null,
    })

    const heldByAnother = await connectLinkBundleService.releaseAttempt({
      linkId: "c1",
      workspaceId: "ws1",
      childToken: CHILD_TOKEN,
    })

    expect(heldByAnother).toBe(false)
    expect(repository.lockChild).toHaveBeenCalledWith(
      { id: "c1", workspaceId: "ws1" },
      tx,
    )
    expect(repository.revokeLockedChild).toHaveBeenCalledWith({ id: "c1" }, tx)
  })

  test("never revokes an attempt whose session another request already bound", async () => {
    repository.lockChild.mockResolvedValue({
      id: "c1",
      tokenHash: await hashToken(CHILD_TOKEN),
      activeSessionId: "s1",
    })

    const heldByAnother = await connectLinkBundleService.releaseAttempt({
      linkId: "c1",
      workspaceId: "ws1",
      childToken: CHILD_TOKEN,
    })

    // Reported, so the caller can tell "another request owns it" from "gone".
    expect(heldByAnother).toBe(true)
    expect(repository.revokeLockedChild).not.toHaveBeenCalled()
  })

  test("a legacy link, a finished attempt or another workspace's child is left alone", async () => {
    repository.lockChild.mockResolvedValue(undefined)
    await connectLinkBundleService.releaseAttempt({
      linkId: "c1",
      workspaceId: "ws1",
      childToken: CHILD_TOKEN,
    })
    expect(repository.revokeLockedChild).not.toHaveBeenCalled()
  })

  test("a caller without the attempt's own token cannot release someone else's attempt", async () => {
    repository.lockChild.mockResolvedValue({
      id: "c1",
      tokenHash: await hashToken(CHILD_TOKEN),
      activeSessionId: null,
    })

    const heldByAnother = await connectLinkBundleService.releaseAttempt({
      linkId: "c1",
      workspaceId: "ws1",
      childToken: "cbx_cl_a-stranger-guess",
    })

    // A stranger learns nothing about whether a session is bound.
    expect(heldByAnother).toBe(false)
    expect(repository.revokeLockedChild).not.toHaveBeenCalled()
  })
})

describe("findByToken", () => {
  test("returns the row and its status without counting connected accounts", async () => {
    repository.findByTokenHash.mockResolvedValue(bundleRow({ revokedAt: past }))

    const found = await connectLinkBundleService.findByToken(TOKEN)

    expect(found?.status).toBe("turned_off")
    expect(repository.countConnectedAccounts).not.toHaveBeenCalled()
  })

  test("a foreign token is not looked up", async () => {
    expect(
      await connectLinkBundleService.findByToken("cbx_cl_x"),
    ).toBeUndefined()
    expect(repository.findByTokenHash).not.toHaveBeenCalled()
  })
})

describe("isAttemptOfBundle", () => {
  test("compares the attempt's bundle and reveals nothing else", async () => {
    repository.findChildBundleId.mockResolvedValue("b1")
    expect(
      await connectLinkBundleService.isAttemptOfBundle({
        linkId: "42",
        bundleId: "b1",
      }),
    ).toBe(true)
    expect(
      await connectLinkBundleService.isAttemptOfBundle({
        linkId: "42",
        bundleId: "b2",
      }),
    ).toBe(false)
  })

  test.each([
    "1 or 1=1",
    "99999999999999999999",
    "9223372036854775808",
  ])("an id that is not a 64-bit id (%s) is never queried", async (linkId) => {
    expect(
      await connectLinkBundleService.isAttemptOfBundle({
        linkId,
        bundleId: "b1",
      }),
    ).toBe(false)
    expect(repository.findChildBundleId).not.toHaveBeenCalled()
  })
})

describe("findAttemptByBrowserCookie", () => {
  const found = (overrides: Record<string, unknown> = {}) => ({
    child: { id: "42", bundleId: "b1" },
    bundle: bundleRow(),
    tokenEncrypted: { sealed: { token: "t-now" } },
    ...overrides,
  })

  beforeEach(() => {
    connectLink.parseBrowserCookie.mockResolvedValue({
      linkId: "42",
      nonceHash: "h",
    })
  })

  test("reads the attempt, its link and the address in one repository call, with the AAD bound to the link", async () => {
    repository.findAttemptByBrowserCookie.mockResolvedValue(found())

    const result =
      await connectLinkBundleService.findAttemptByBrowserCookie("42.n")

    expect(result).toMatchObject({ status: "active", linkToken: "t-now" })
    expect(repository.findAttemptByBrowserCookie).toHaveBeenCalledTimes(1)
    expect(repository.findAttemptByBrowserCookie).toHaveBeenCalledWith({
      linkId: "42",
      nonceHash: "h",
    })
    expect(repository.findTokenEncrypted).not.toHaveBeenCalled()
    expect(repository.findById).not.toHaveBeenCalled()
    const { encryptUtils } = await import("@chatbotx.io/encryption")
    expect(encryptUtils.decryptObject).toHaveBeenCalledWith(
      { sealed: { token: "t-now" } },
      expect.anything(),
      "connect-link-bundle:ws1:b1",
    )
  })

  test.each([
    ["turned off", bundleRow({ revokedAt: past })],
    ["expired", bundleRow({ expiresAt: past })],
  ])("a %s link gives no address", async (_name, bundle) => {
    repository.findAttemptByBrowserCookie.mockResolvedValue(found({ bundle }))
    const { encryptUtils } = await import("@chatbotx.io/encryption")
    vi.mocked(encryptUtils.decryptObject).mockClear()

    const result =
      await connectLinkBundleService.findAttemptByBrowserCookie("42.n")

    expect(result?.linkToken).toBeNull()
    expect(encryptUtils.decryptObject).not.toHaveBeenCalled()
  })

  test("a cookie that matches nothing (the nonce was cleared, or it is past the window) has no address", async () => {
    repository.findAttemptByBrowserCookie.mockResolvedValue(undefined)
    await expect(
      connectLinkBundleService.findAttemptByBrowserCookie("42.n"),
    ).resolves.toBeUndefined()
  })

  test("a malformed cookie reaches no query", async () => {
    connectLink.parseBrowserCookie.mockResolvedValue(undefined)
    await expect(
      connectLinkBundleService.findAttemptByBrowserCookie("junk"),
    ).resolves.toBeUndefined()
    expect(repository.findAttemptByBrowserCookie).not.toHaveBeenCalled()
  })
})

describe("finishFailedAttempt", () => {
  test("ends the attempt that is bound to the failed session", async () => {
    await connectLinkBundleService.finishFailedAttempt({
      linkId: "42",
      sessionId: "s1",
    })
    expect(repository.finishFailedChild).toHaveBeenCalledWith({
      id: "42",
      sessionId: "s1",
    })
  })
})

describe("recordOpened (beacon)", () => {
  test("records when the throttle window allows", async () => {
    repository.touchOpened.mockResolvedValue(true)
    await expect(
      connectLinkBundleService.recordOpened(TOKEN),
    ).resolves.toBeUndefined()
    expect(repository.findByTokenHash).not.toHaveBeenCalled()
  })

  test("is throttled, not rejected, for an active link opened within the window", async () => {
    repository.touchOpened.mockResolvedValue(false)
    repository.findByTokenHash.mockResolvedValue(bundleRow())
    await expect(
      connectLinkBundleService.recordOpened(TOKEN),
    ).resolves.toBeUndefined()
    expect(repository.findByTokenHash).toHaveBeenCalledTimes(1)
  })

  test.each([
    ["unknown", undefined],
    ["turned off", bundleRow({ revokedAt: past })],
    ["expired", bundleRow({ expiresAt: past })],
  ])("rejects a %s link with 410", async (_name, row) => {
    repository.touchOpened.mockResolvedValue(false)
    repository.findByTokenHash.mockResolvedValue(row)
    await expect(
      connectLinkBundleService.recordOpened(TOKEN),
    ).rejects.toMatchObject({ httpStatusCode: 410 })
  })

  test("a foreign token is rejected before any query", async () => {
    await expect(
      connectLinkBundleService.recordOpened("cbx_cl_x"),
    ).rejects.toMatchObject({ httpStatusCode: 410 })
    expect(repository.touchOpened).not.toHaveBeenCalled()
  })
})

describe("revealToken", () => {
  test("decrypts with the AAD bound to workspace and id, without re-reading the link", async () => {
    repository.findTokenEncrypted.mockResolvedValue({ sealed: { token: "t" } })
    await expect(
      connectLinkBundleService.revealToken(bundleRow()),
    ).resolves.toBe("t")
    expect(repository.findById).not.toHaveBeenCalled()
    const { encryptUtils } = await import("@chatbotx.io/encryption")
    expect(encryptUtils.decryptObject).toHaveBeenCalledWith(
      { sealed: { token: "t" } },
      expect.anything(),
      "connect-link-bundle:ws1:b1",
    )
  })

  test.each([
    ["turned off", bundleRow({ revokedAt: past })],
    ["expired", bundleRow({ expiresAt: past })],
  ])("never reveals the token of a %s link", async (_name, row) => {
    await expect(connectLinkBundleService.revealToken(row)).resolves.toBeNull()
    expect(repository.findTokenEncrypted).not.toHaveBeenCalled()
  })

  test("returns null once the ciphertext was cleared", async () => {
    repository.findTokenEncrypted.mockResolvedValue(null)
    await expect(
      connectLinkBundleService.revealToken(bundleRow()),
    ).resolves.toBeNull()
  })
})

describe("list", () => {
  test("passes the provider allow-list and cursor to SQL and returns a next cursor from the last row of the page", async () => {
    repository.list.mockResolvedValue([
      { ...bundleRow({ id: "b3" }), rank: 0 },
      { ...bundleRow({ id: "b2", expiresAt: past }), rank: 1 },
      { ...bundleRow({ id: "b1", expiresAt: past }), rank: 1 },
    ])
    repository.countConnectedAccounts.mockResolvedValue(new Map([["b3", 2]]))

    const asOf = new Date(NOW - 5000)
    const page = await connectLinkBundleService.list({
      workspaceId: "ws1",
      limit: 2,
      cursor: `${asOf.getTime()}:0:99`,
      allowedProviders: ["messenger", "instagram"],
    })

    expect(repository.list).toHaveBeenCalledWith({
      workspaceId: "ws1",
      asOf,
      after: { rank: 0, id: "99" },
      limit: 3,
      allowedProviders: ["messenger", "instagram"],
      status: undefined,
    })
    expect(
      page.data.map((row) => [
        row.bundle.id,
        row.status,
        row.connectedAccountCount,
      ]),
    ).toEqual([
      ["b3", "active", 2],
      ["b2", "expired", 0],
    ])
    // The walk keeps the first page's instant, so a link expiring mid-walk keeps its rank.
    expect(page.nextCursor).toBe(`${asOf.getTime()}:1:b2`)
    expect(page.data[0].bundle).not.toHaveProperty("rank")
  })

  test("the status is judged now, not at the cursor's instant", async () => {
    const asOf = new Date(NOW - 3 * HOUR)
    // Active when the walk started, expired since.
    repository.list.mockResolvedValue([
      { ...bundleRow({ expiresAt: past }), rank: 0 },
    ])

    const page = await connectLinkBundleService.list({
      workspaceId: "ws1",
      cursor: `${asOf.getTime()}:0:99`,
    })

    expect(page.data[0].status).toBe("expired")
  })

  test.each([
    "garbage",
    "9999999999999999:0:1",
    "1:2:3",
    "1:0:9223372036854775808",
    "1:0:99999999999999999999",
  ])("a tampered cursor %s is a validation error, not a crash", async (cursor) => {
    await expect(
      connectLinkBundleService.list({ workspaceId: "ws1", cursor }),
    ).rejects.toMatchObject({ field: "cursor" })
    expect(repository.list).not.toHaveBeenCalled()
  })

  test("a first page takes asOf from the database clock", async () => {
    repository.list.mockResolvedValue([])
    await connectLinkBundleService.list({ workspaceId: "ws1" })
    expect(repository.list).toHaveBeenCalledWith(
      expect.objectContaining({ asOf: new Date(NOW) }),
    )
  })

  test("the last page has no cursor", async () => {
    repository.list.mockResolvedValue([{ ...bundleRow(), rank: 0 }])
    const page = await connectLinkBundleService.list({ workspaceId: "ws1" })
    expect(page.nextCursor).toBeNull()
  })
})

describe("getBundle", () => {
  test("reads the row alone: no connected-account count", async () => {
    repository.findById.mockResolvedValue(bundleRow())
    await expect(
      connectLinkBundleService.getBundle({ id: "b1", workspaceId: "ws1" }),
    ).resolves.toMatchObject({ id: "b1" })
    expect(repository.countConnectedAccounts).not.toHaveBeenCalled()
  })

  test("a link of another workspace is a 404", async () => {
    repository.findById.mockResolvedValue(undefined)
    await expect(
      connectLinkBundleService.getBundle({ id: "b1", workspaceId: "ws2" }),
    ).rejects.toMatchObject({ httpStatusCode: 404 })
  })
})

describe("listAccounts", () => {
  test("pages the live accounts of a link the caller already read, with no second read of it", async () => {
    repository.listAccounts.mockResolvedValue([
      { id: "a3" },
      { id: "a2" },
      { id: "a1" },
    ])

    const page = await connectLinkBundleService.listAccounts({
      bundle: bundleRow(),
      limit: 2,
    })

    expect(page.data).toHaveLength(2)
    expect(page.nextCursor).toBe("a2")
    expect(repository.findById).not.toHaveBeenCalled()
    expect(repository.listAccounts).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: "ws1", bundleId: "b1" }),
    )
  })
})

describe("completeConnect", () => {
  const input = {
    linkId: "l1",
    sessionId: "s1",
    resultConnectionId: "conn1",
    resultInboxId: "inbox1",
    resultExternalAccountId: "page1",
  }

  test("rechecks the issuer in the caller's transaction before the link is consumed, so no caller can skip the rule", async () => {
    connectLink.consumeOrThrow.mockResolvedValue({
      workspaceId: "ws1",
      provider: "messenger",
      bundleId: null,
    })

    await connectLinkBundleService.completeConnect({
      ...input,
      tx: tx as never,
      issuerPolicy: { supportConsentRequired: true },
    })

    expect(connectLink.assertIssuerLive).toHaveBeenCalledWith({
      id: "l1",
      tx,
      policy: { supportConsentRequired: true },
    })
    expect(
      connectLink.assertIssuerLive.mock.invocationCallOrder[0],
    ).toBeLessThan(connectLink.consumeOrThrow.mock.invocationCallOrder[0])
  })

  test("a connect whose issuer is gone consumes nothing and writes no account", async () => {
    connectLink.assertIssuerLive.mockRejectedValueOnce(new Error("issuer gone"))

    await expect(
      connectLinkBundleService.completeConnect({
        ...input,
        tx: tx as never,
        issuerPolicy: { supportConsentRequired: true },
      }),
    ).rejects.toThrow("issuer gone")
    expect(connectLink.consumeOrThrow).not.toHaveBeenCalled()
    expect(repository.upsertAccount).not.toHaveBeenCalled()
  })

  test("consumes an attempt and writes its account through the caller's transaction", async () => {
    connectLink.consumeOrThrow.mockResolvedValue({
      workspaceId: "ws1",
      provider: "messenger",
      bundleId: "b1",
    })

    await connectLinkBundleService.completeConnect({
      ...input,
      tx: tx as never,
      issuerPolicy: { supportConsentRequired: true },
    })

    expect(connectLink.consumeOrThrow).toHaveBeenCalledWith({
      id: "l1",
      sessionId: "s1",
      resultConnectionId: "conn1",
      resultInboxId: "inbox1",
      resultExternalAccountId: "page1",
      tx,
    })
    expect(repository.upsertAccount).toHaveBeenCalledWith(
      {
        workspaceId: "ws1",
        bundleId: "b1",
        provider: "messenger",
        connectionId: "conn1",
      },
      tx,
    )
  })

  test("a legacy single-channel link writes no account", async () => {
    connectLink.consumeOrThrow.mockResolvedValue({ bundleId: null })

    await connectLinkBundleService.completeConnect({
      ...input,
      tx: tx as never,
      issuerPolicy: { supportConsentRequired: true },
    })

    expect(repository.upsertAccount).not.toHaveBeenCalled()
  })

  test("a link that cannot be consumed writes no account and rolls the connect back", async () => {
    connectLink.consumeOrThrow.mockRejectedValue(new Error("link revoked"))

    await expect(
      connectLinkBundleService.completeConnect({
        ...input,
        tx: tx as never,
      }),
    ).rejects.toThrow("link revoked")
    expect(repository.upsertAccount).not.toHaveBeenCalled()
  })
})

describe("sweep", () => {
  test("clears expired tokens, then purges in bounded steps until nothing is left", async () => {
    repository.clearExpiredTokens.mockResolvedValue(2)
    repository.purgeFinishedStep
      .mockResolvedValueOnce({ accounts: 5, links: 5, bundles: 0 })
      .mockResolvedValueOnce({ accounts: 0, links: 0, bundles: 3 })
      .mockResolvedValueOnce({ accounts: 0, links: 0, bundles: 0 })

    await expect(connectLinkBundleService.sweep()).resolves.toEqual({
      tokensCleared: 2,
      purged: 3,
    })
    expect(repository.purgeFinishedStep).toHaveBeenCalledTimes(3)
  })

  test("never loops more than the step cap", async () => {
    repository.clearExpiredTokens.mockResolvedValue(0)
    repository.purgeFinishedStep.mockResolvedValue({
      accounts: 1,
      links: 0,
      bundles: 0,
    })
    await connectLinkBundleService.sweep()
    expect(repository.purgeFinishedStep).toHaveBeenCalledTimes(5)
  })
})
