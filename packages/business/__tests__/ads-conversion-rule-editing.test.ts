import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  create: vi.fn(),
  update: vi.fn(),
  findWorkspaceRule: vi.fn(),
  listByWorkspace: vi.fn(),
  lockDestination: vi.fn(),
  listEnabledRuleGroups: vi.fn(),
  listOwnedTemplateIds: vi.fn(),
  listMetaDestinations: vi.fn(),
  listActiveSendingMetaCapiEvent: vi.fn(),
  findMessengerIntegration: vi.fn(),
  resolveRuleDestination: vi.fn(),
  resolveRuleColumns: vi.fn(),
  findWorkspaceEventOrFail: vi.fn(),
  transaction: vi.fn(),
  invalidateCacheByTags: vi.fn(),
}))

vi.mock("@chatbotx.io/database/client", () => ({
  db: { transaction: mocks.transaction },
}))
vi.mock("@chatbotx.io/database/repositories", () => ({
  adsConversionRuleRepository: {
    create: mocks.create,
    update: mocks.update,
    findWorkspaceRule: mocks.findWorkspaceRule,
    listByWorkspace: mocks.listByWorkspace,
    lockDestination: mocks.lockDestination,
    listEnabledRuleGroups: mocks.listEnabledRuleGroups,
    listOwnedTemplateIds: mocks.listOwnedTemplateIds,
  },
  triggerRepository: {
    listActiveSendingMetaCapiEvent: mocks.listActiveSendingMetaCapiEvent,
  },
  adsConversionEventRepository: {},
  contactReferralEventRepository: {},
  contactInboxRepository: {},
  integrationFacebookAdsRepository: {},
  integrationWhatsappRepository: {},
  integrationInstagramRepository: {},
  integrationMessengerRepository: {
    findWorkspaceIntegration: mocks.findMessengerIntegration,
  },
}))
vi.mock("../src/meta-conversions/destination", () => ({
  listMetaDestinations: mocks.listMetaDestinations,
}))
vi.mock("../src/ads-conversion/rule-destination", () => ({
  resolveRuleDestination: mocks.resolveRuleDestination,
  resolveRuleColumns: mocks.resolveRuleColumns,
}))
vi.mock("../src/ads-conversion/event-reads", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../src/ads-conversion/event-reads")
  >()),
  findWorkspaceEventOrFail: mocks.findWorkspaceEventOrFail,
}))
vi.mock("@chatbotx.io/redis", () => ({
  withCache: (_key: string, fn: () => Promise<unknown>) => fn(),
  invalidateCacheByTags: mocks.invalidateCacheByTags,
  createRedisConnection: vi.fn(() => ({ on: vi.fn() })),
}))
vi.mock("@chatbotx.io/worker-config", async () => ({
  ...(await vi.importActual<typeof import("@chatbotx.io/worker-config")>(
    "@chatbotx.io/worker-config",
  )),
  enqueueIntegrationJob: vi.fn(),
}))

const { adsConversionService } = await import("../src/ads-conversion/service")
const { batchCreate, suggestRulesForDestination, suggestRulesForDestinations } =
  await import("../src/ads-conversion/rule-batch")

const READ_AT = new Date("2026-12-03T10:00:00.000Z")

const storedRule = {
  id: "301",
  workspaceId: "1",
  channel: "messenger" as const,
  integrationWhatsappId: null,
  integrationFacebookAdsId: null,
  integrationMessengerId: "201",
  integrationInstagramId: null,
  adAccountId: null,
  eventType: "lead" as const,
  trigger: { type: "tagApplied" as const, tagIds: ["t1"] },
  markAs: null,
  enabled: true,
  valueSource: "none" as const,
  frequency: "oncePerDay" as const,
  audience: "adAttributed" as const,
  value: null,
  currency: null,
  createdById: null,
  updatedById: null,
  updatedVia: null,
  createdAt: READ_AT,
  updatedAt: READ_AT,
}

const createInput = {
  workspaceId: "1",
  channel: "messenger" as const,
  integrationMessengerId: "201",
  eventType: "lead" as const,
  trigger: { type: "tagApplied" as const, tagIds: ["t1"] },
}

beforeEach(() => {
  vi.resetAllMocks()
  mocks.findMessengerIntegration.mockResolvedValue({ id: "201" })
  mocks.findWorkspaceRule.mockResolvedValue(storedRule)
  mocks.create.mockImplementation((values: object) =>
    Promise.resolve({ ...storedRule, id: "999", ...values }),
  )
  mocks.update.mockImplementation((input: { values: object }) =>
    Promise.resolve({ ...storedRule, ...input.values }),
  )
  mocks.listByWorkspace.mockResolvedValue([])
  mocks.transaction.mockImplementation((work: (tx: object) => unknown) =>
    work({ tx: true }),
  )
})

describe("optimistic concurrency (expectedUpdatedAt)", () => {
  test("an existing order-total rule accepts an omitted currency and clears a legacy one", async () => {
    mocks.findWorkspaceRule.mockResolvedValue({
      ...storedRule,
      eventType: "purchase",
      trigger: { type: "orderStatus", statuses: ["orderPaid"] },
      valueSource: "orderTotal",
      currency: "USD",
    })

    await adsConversionService.update({
      id: "301",
      workspaceId: "1",
      markAs: "paid order",
    })

    expect(mocks.update).toHaveBeenCalledWith(
      expect.objectContaining({
        values: expect.objectContaining({ currency: null }),
      }),
      undefined,
    )
  })

  test("switching to order total clears a fixed value and currency", async () => {
    mocks.findWorkspaceRule.mockResolvedValue({
      ...storedRule,
      eventType: "purchase",
      trigger: { type: "contactReplied", firstReplyOnly: false },
      valueSource: "fixed",
      value: "10",
      currency: "USD",
    })

    await adsConversionService.update({
      id: "301",
      workspaceId: "1",
      trigger: { type: "orderStatus", statuses: ["orderPaid"] },
      valueSource: "orderTotal",
    })

    expect(mocks.update).toHaveBeenCalledWith(
      expect.objectContaining({
        values: expect.objectContaining({
          valueSource: "orderTotal",
          value: null,
          currency: null,
        }),
      }),
      undefined,
    )
  })

  test("update hands the expected version to the repository's compare-and-swap", async () => {
    await adsConversionService.update({
      id: "301",
      workspaceId: "1",
      markAs: "x",
      expectedUpdatedAt: READ_AT,
    })

    expect(mocks.update).toHaveBeenCalledWith(
      expect.objectContaining({ expectedUpdatedAt: READ_AT }),
      undefined,
    )
  })

  test("a stale version is a 409 while the rule still exists", async () => {
    mocks.update.mockResolvedValue(null)

    await expect(
      adsConversionService.update({
        id: "301",
        workspaceId: "1",
        markAs: "x",
        expectedUpdatedAt: READ_AT,
      }),
    ).rejects.toMatchObject({
      code: "ruleVersionConflict",
      httpStatusCode: 409,
    })
  })

  test("a rule deleted meanwhile is a 404, not a 409", async () => {
    mocks.update.mockResolvedValue(null)
    mocks.findWorkspaceRule
      .mockResolvedValueOnce(storedRule)
      .mockResolvedValueOnce(null)

    await expect(
      adsConversionService.update({
        id: "301",
        workspaceId: "1",
        markAs: "x",
        expectedUpdatedAt: READ_AT,
      }),
    ).rejects.toMatchObject({ code: "notFound", httpStatusCode: 404 })
  })

  test("toggle takes the same compare-and-swap and the same 404 / 409 split", async () => {
    await adsConversionService.toggleEnabled({
      id: "301",
      workspaceId: "1",
      enabled: false,
      expectedUpdatedAt: READ_AT,
    })
    expect(mocks.update).toHaveBeenCalledWith(
      expect.objectContaining({ expectedUpdatedAt: READ_AT }),
      undefined,
    )

    mocks.update.mockResolvedValue(null)
    await expect(
      adsConversionService.toggleEnabled({
        id: "301",
        workspaceId: "1",
        enabled: false,
        expectedUpdatedAt: READ_AT,
      }),
    ).rejects.toMatchObject({ code: "ruleVersionConflict" })
    mocks.findWorkspaceRule.mockResolvedValue(null)
    await expect(
      adsConversionService.toggleEnabled({
        id: "301",
        workspaceId: "1",
        enabled: false,
        expectedUpdatedAt: READ_AT,
      }),
    ).rejects.toMatchObject({ code: "notFound" })
  })

  test("legacy callers without a version keep a plain 404 and never read the rule again", async () => {
    mocks.update.mockResolvedValue(null)
    mocks.findWorkspaceRule.mockClear()

    await expect(
      adsConversionService.toggleEnabled({
        id: "301",
        workspaceId: "1",
        enabled: false,
      }),
    ).rejects.toMatchObject({ code: "notFound" })
    expect(mocks.findWorkspaceRule).not.toHaveBeenCalled()
  })
})

describe("a templateSent rule lists templates of its own destination", () => {
  const templateTrigger = {
    type: "templateSent" as const,
    templateIds: ["own", "foreign"],
  }

  test("create refuses a template of another destination and stores nothing", async () => {
    mocks.listOwnedTemplateIds.mockResolvedValue(["own"])

    await expect(
      adsConversionService.create({ ...createInput, trigger: templateTrigger }),
    ).rejects.toMatchObject({ code: "templateNotInDestination" })
    expect(mocks.create).not.toHaveBeenCalled()
  })

  test("create accepts templates that all belong to the destination", async () => {
    mocks.listOwnedTemplateIds.mockResolvedValue(["own", "foreign"])

    await adsConversionService.create({
      ...createInput,
      trigger: templateTrigger,
    })

    expect(mocks.create).toHaveBeenCalledTimes(1)
  })

  test("update refuses switching to a template of another destination", async () => {
    mocks.listOwnedTemplateIds.mockResolvedValue(["own"])

    await expect(
      adsConversionService.update({
        id: "301",
        workspaceId: "1",
        trigger: templateTrigger,
      }),
    ).rejects.toMatchObject({ code: "templateNotInDestination" })
    expect(mocks.update).not.toHaveBeenCalled()
  })

  test("a rule on any other trigger never reads the templates", async () => {
    await adsConversionService.create(createInput)

    expect(mocks.listOwnedTemplateIds).not.toHaveBeenCalled()
  })
})

describe("editor audit", () => {
  test("create stamps the member on both columns and marks them `member`; a token call stamps no member and marks `api`", async () => {
    await adsConversionService.create(createInput, undefined, {
      kind: "member",
      userId: "u1",
    })
    expect(mocks.create).toHaveBeenLastCalledWith(
      expect.objectContaining({
        createdById: "u1",
        updatedById: "u1",
        updatedVia: "member",
      }),
      undefined,
    )

    await adsConversionService.create(createInput, undefined, { kind: "api" })
    expect(mocks.create).toHaveBeenLastCalledWith(
      expect.objectContaining({
        createdById: null,
        updatedById: null,
        updatedVia: "api",
      }),
      undefined,
    )
  })

  test("update and toggle write updatedById in the same compare-and-swap, never createdById", async () => {
    await adsConversionService.update(
      { id: "301", workspaceId: "1", markAs: "x" },
      undefined,
      { kind: "member", userId: "u2" },
    )
    const values = mocks.update.mock.calls[0]?.[0].values
    expect(values).toMatchObject({ updatedById: "u2", updatedVia: "member" })
    expect(values).not.toHaveProperty("createdById")

    await adsConversionService.toggleEnabled(
      { id: "301", workspaceId: "1", enabled: false },
      undefined,
      { kind: "api" },
    )
    expect(mocks.update.mock.calls[1]?.[0].values).toEqual({
      enabled: false,
      updatedById: null,
      updatedVia: "api",
    })
  })

  test("a refused compare-and-swap writes no editor: the stamp rides in the statement that lost", async () => {
    mocks.update.mockResolvedValue(null)

    await expect(
      adsConversionService.toggleEnabled(
        {
          id: "301",
          workspaceId: "1",
          enabled: false,
          expectedUpdatedAt: READ_AT,
        },
        undefined,
        { kind: "member", userId: "u3" },
      ),
    ).rejects.toBeDefined()
    // One statement carried both; nothing else wrote the editor.
    expect(mocks.update).toHaveBeenCalledTimes(1)
  })

  test("legacy callers (no editor) leave the audit columns alone", async () => {
    await adsConversionService.toggleEnabled({
      id: "301",
      workspaceId: "1",
      enabled: false,
    })
    expect(mocks.update.mock.calls[0]?.[0].values).toEqual({ enabled: false })
  })
})

describe("batchCreate", () => {
  const rule = {
    eventType: "lead" as const,
    trigger: { type: "tagApplied" as const, tagIds: ["t1"] },
  }
  const destination = (key: string, overrides = {}) => ({
    destinationKey: key,
    channel: "messenger" as const,
    integrationId: "201",
    connected: true,
    ...overrides,
  })

  test("creates one independent rule per destination, stamped with the editor, under the destination lock", async () => {
    mocks.resolveRuleDestination
      .mockResolvedValueOnce(
        destination("meta:messenger:1", { integrationId: "201" }),
      )
      .mockResolvedValueOnce(
        destination("meta:messenger:2", { integrationId: "202" }),
      )

    const results = await batchCreate(
      {
        workspaceId: "1",
        rule,
        destinationKeys: ["meta:messenger:1", "meta:messenger:2"],
      },
      { kind: "member", userId: "u1" },
    )

    expect(results.map((r) => r.status)).toEqual(["created", "created"])
    expect(mocks.lockDestination.mock.calls.map((call) => call[0])).toEqual([
      "meta:messenger:1",
      "meta:messenger:2",
    ])
    expect(
      mocks.create.mock.calls.map((call) => call[0].integrationMessengerId),
    ).toEqual(["201", "202"])
    expect(mocks.create.mock.calls[0]?.[0]).toMatchObject({
      createdById: "u1",
      updatedById: "u1",
      integrationWhatsappId: null,
    })
  })

  test("a preview reports what each destination would get, writes nothing and takes no lock", async () => {
    mocks.resolveRuleDestination
      .mockResolvedValueOnce(destination("meta:messenger:1"))
      .mockResolvedValueOnce(
        destination("meta:messenger:2", { integrationId: "202" }),
      )
      .mockResolvedValueOnce(
        destination("meta:messenger:3", { connected: false }),
      )
    mocks.listByWorkspace
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        { ...storedRule, id: "88", trigger: rule.trigger },
      ])

    const results = await batchCreate({
      workspaceId: "1",
      rule,
      destinationKeys: [
        "meta:messenger:1",
        "meta:messenger:2",
        "meta:messenger:3",
      ],
      dryRun: true,
    })

    expect(
      results.map(({ destinationKey, status }) => [destinationKey, status]),
    ).toEqual([
      ["meta:messenger:1", "wouldCreate"],
      ["meta:messenger:2", "alreadyExists"],
      ["meta:messenger:3", "rejected"],
    ])
    expect(mocks.create).not.toHaveBeenCalled()
    expect(mocks.lockDestination).not.toHaveBeenCalled()
  })

  test("drops the workspace's has-rule gate once when at least one destination got a rule", async () => {
    mocks.resolveRuleDestination.mockResolvedValue(
      destination("meta:messenger:1"),
    )
    mocks.listByWorkspace
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        { ...storedRule, id: "77", trigger: rule.trigger },
      ])

    const results = await batchCreate({
      workspaceId: "1",
      rule,
      destinationKeys: ["meta:messenger:1", "meta:messenger:2"],
    })

    expect(results.map((r) => r.status)).toEqual(["created", "alreadyExists"])
    expect(mocks.invalidateCacheByTags).toHaveBeenCalledTimes(1)
    expect(mocks.invalidateCacheByTags).toHaveBeenCalledWith([
      "ads-conversion:has-trigger-rule:1",
    ])
  })

  test("keeps the has-rule gate when every destination already had the rule or only a preview ran", async () => {
    mocks.resolveRuleDestination.mockResolvedValue(
      destination("meta:messenger:1"),
    )
    mocks.listByWorkspace.mockResolvedValue([
      { ...storedRule, id: "77", trigger: rule.trigger },
    ])

    const existing = await batchCreate({
      workspaceId: "1",
      rule,
      destinationKeys: ["meta:messenger:1"],
    })
    mocks.listByWorkspace.mockResolvedValue([])
    const preview = await batchCreate({
      workspaceId: "1",
      rule,
      destinationKeys: ["meta:messenger:1"],
      dryRun: true,
    })

    expect(existing.map((r) => r.status)).toEqual(["alreadyExists"])
    expect(preview.map((r) => r.status)).toEqual(["wouldCreate"])
    expect(mocks.invalidateCacheByTags).not.toHaveBeenCalled()
  })

  test("the lock and the equivalence check use the canonical key, so two spellings of one destination cannot both create", async () => {
    mocks.resolveRuleDestination.mockResolvedValue(
      destination("meta:messenger:123"),
    )
    mocks.listByWorkspace
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        { ...storedRule, id: "77", trigger: rule.trigger },
      ])

    const results = await batchCreate({
      workspaceId: "1",
      rule,
      destinationKeys: ["meta:messenger:0123", "meta:messenger:123"],
    })

    expect(mocks.lockDestination.mock.calls.map((call) => call[0])).toEqual([
      "meta:messenger:123",
      "meta:messenger:123",
    ])
    expect(results.map((r) => [r.destinationKey, r.status])).toEqual([
      ["meta:messenger:0123", "created"],
      ["meta:messenger:123", "alreadyExists"],
    ])
  })

  test("a templateSent rule is created only with templates of the destination's own integration", async () => {
    mocks.resolveRuleDestination.mockResolvedValue(
      destination("meta:messenger:1"),
    )
    const templateRule = {
      eventType: "lead" as const,
      trigger: {
        type: "templateSent" as const,
        templateIds: ["own", "foreign", "own"],
      },
    }
    mocks.listOwnedTemplateIds.mockResolvedValueOnce(["own"])

    const [rejected] = await batchCreate({
      workspaceId: "1",
      rule: templateRule,
      destinationKeys: ["meta:messenger:1"],
    })

    expect(rejected).toMatchObject({
      status: "rejected",
      error: { code: "templateNotInDestination" },
    })
    expect(mocks.listOwnedTemplateIds).toHaveBeenCalledWith(
      {
        channel: "messenger",
        integrationId: "201",
        templateIds: ["own", "foreign"],
      },
      undefined,
    )
    expect(mocks.create).not.toHaveBeenCalled()

    mocks.listOwnedTemplateIds.mockResolvedValueOnce(["own", "foreign"])
    const [created] = await batchCreate({
      workspaceId: "1",
      rule: templateRule,
      destinationKeys: ["meta:messenger:1"],
    })
    expect(created?.status).toBe("created")
  })

  test("an every-customer rule is rejected on a destination that only serves ad customers", async () => {
    mocks.resolveRuleDestination.mockResolvedValue(
      destination("meta:whatsapp:1", { channel: "whatsapp" }),
    )

    for (const dryRun of [true, false]) {
      const [result] = await batchCreate({
        workspaceId: "1",
        rule: { ...rule, audience: "everyone" },
        destinationKeys: ["meta:whatsapp:1"],
        dryRun,
      })
      expect(result).toMatchObject({
        status: "rejected",
        error: { code: "audienceNotSupported" },
      })
    }
    expect(mocks.create).not.toHaveBeenCalled()
  })

  test("a destination that fails unexpectedly is that destination's rejected result and the others still run", async () => {
    mocks.resolveRuleDestination
      .mockResolvedValueOnce(
        destination("meta:messenger:1", { integrationId: "201" }),
      )
      .mockResolvedValueOnce(
        destination("meta:messenger:2", { integrationId: "202" }),
      )
    mocks.listOwnedTemplateIds
      .mockRejectedValueOnce(new Error("db hiccup"))
      .mockResolvedValueOnce(["1"])

    const results = await batchCreate({
      workspaceId: "1",
      rule: {
        eventType: "lead",
        trigger: { type: "templateSent", templateIds: ["1"] },
      },
      destinationKeys: ["meta:messenger:1", "meta:messenger:2"],
    })

    expect(results.map((r) => [r.status, r.error?.code])).toEqual([
      ["rejected", "destinationFailed"],
      ["created", undefined],
    ])
  })

  test("an equivalent rule makes the destination alreadyExists and creates nothing", async () => {
    mocks.resolveRuleDestination.mockResolvedValue(
      destination("meta:messenger:1"),
    )
    mocks.listByWorkspace.mockResolvedValue([
      {
        ...storedRule,
        id: "55",
        trigger: { type: "tagApplied", tagIds: ["t1", "t1"] },
      },
    ])

    const results = await batchCreate({
      workspaceId: "1",
      rule,
      destinationKeys: ["meta:messenger:1"],
    })

    expect(results).toEqual([
      {
        destinationKey: "meta:messenger:1",
        status: "alreadyExists",
        ruleId: "55",
      },
    ])
    expect(mocks.create).not.toHaveBeenCalled()
  })

  test("a rule with another value is not equivalent", async () => {
    mocks.resolveRuleDestination.mockResolvedValue(
      destination("meta:messenger:1"),
    )
    mocks.listByWorkspace.mockResolvedValue([
      { ...storedRule, valueSource: "fixed", value: "5", currency: "USD" },
    ])

    const [result] = await batchCreate({
      workspaceId: "1",
      rule,
      destinationKeys: ["meta:messenger:1"],
    })

    expect(result?.status).toBe("created")
  })

  test("a repeated key is created once: the second sees the first's rule", async () => {
    mocks.resolveRuleDestination.mockResolvedValue(
      destination("meta:messenger:1"),
    )
    mocks.listByWorkspace
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ ...storedRule, id: "999" }])

    const results = await batchCreate({
      workspaceId: "1",
      rule,
      destinationKeys: ["meta:messenger:1", "meta:messenger:1"],
    })

    expect(results.map((r) => r.status)).toEqual(["created", "alreadyExists"])
  })

  test("unknown, cross-workspace, disconnected and unsupported-trigger destinations are rejected without touching the others", async () => {
    mocks.resolveRuleDestination
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(
        destination("meta:messenger:2", { connected: false }),
      )
      .mockResolvedValueOnce(
        destination("meta:instagram:3", {
          channel: "instagram",
          integrationId: "301",
        }),
      )
      .mockResolvedValueOnce(
        destination("meta:messenger:4", { integrationId: "204" }),
      )

    mocks.listOwnedTemplateIds.mockResolvedValue(["tpl"])

    const results = await batchCreate({
      workspaceId: "1",
      rule: {
        eventType: "lead",
        trigger: { type: "templateSent", templateIds: ["tpl"] },
      },
      destinationKeys: [
        "meta:messenger:9",
        "meta:messenger:2",
        "meta:instagram:3",
        "meta:messenger:4",
      ],
    })

    expect(results.map((r) => [r.status, r.error?.code])).toEqual([
      ["rejected", "destinationNotFound"],
      ["rejected", "destinationNotConnected"],
      ["rejected", "systemError"],
      ["created", undefined],
    ])
    expect(mocks.create).toHaveBeenCalledTimes(1)
  })

  test("rejects an invalid value setup per destination", async () => {
    mocks.resolveRuleDestination.mockResolvedValue(
      destination("meta:messenger:1"),
    )

    const [result] = await batchCreate({
      workspaceId: "1",
      rule: {
        eventType: "purchase",
        trigger: rule.trigger,
        valueSource: "orderTotal",
        currency: "USD",
      },
      destinationKeys: ["meta:messenger:1"],
    })

    expect(result).toMatchObject({
      status: "rejected",
      error: { code: "orderTotalNeedsOrderTrigger" },
    })
  })

  test("creates the paid-order starter suggestion", async () => {
    mocks.resolveRuleDestination.mockResolvedValue(
      destination("meta:messenger:1"),
    )

    const [result] = await batchCreate({
      workspaceId: "1",
      rule: {
        eventType: "purchase",
        trigger: { type: "orderStatus", statuses: ["orderPaid"] },
        valueSource: "orderTotal",
        value: null,
        currency: null,
      },
      destinationKeys: ["meta:messenger:1"],
    })

    expect(result?.status).toBe("created")
  })

  test("refuses more than 50 destinations", async () => {
    await expect(
      batchCreate({
        workspaceId: "1",
        rule,
        destinationKeys: Array.from(
          { length: 51 },
          (_, i) => `meta:messenger:${i}`,
        ),
      }),
    ).rejects.toThrow()
  })
})

const connectedDestination = (
  channel: "messenger" | "whatsapp" | "instagram",
  integrationId: string,
  inboxId = integrationId,
) => ({
  channel,
  integrationId,
  inboxId,
  destinationKey: `meta:${channel}:${inboxId}`,
  connection: "connected" as const,
})

describe("suggestRulesForDestination", () => {
  const otherRow = (destinationId: string, overrides = {}) => ({
    destinations: [`messenger:${destinationId}`],
    eventType: "lead" as const,
    trigger: { type: "tagApplied" as const, tagIds: ["t9"] },
    valueSource: "none" as const,
    value: null,
    currency: null,
    frequency: "oncePerDay" as const,
    audience: "adAttributed" as const,
    ...overrides,
  })
  const readCount = () =>
    mocks.listMetaDestinations.mock.calls.length +
    mocks.listByWorkspace.mock.calls.length +
    mocks.listEnabledRuleGroups.mock.calls.length

  beforeEach(() => {
    mocks.listMetaDestinations.mockResolvedValue([
      connectedDestination("messenger", "201"),
      connectedDestination("messenger", "202"),
      connectedDestination("messenger", "203"),
      connectedDestination("whatsapp", "301"),
      {
        ...connectedDestination("messenger", "204"),
        connection: "notConnected",
      },
    ])
    mocks.listByWorkspace.mockResolvedValue([storedRule])
    mocks.listEnabledRuleGroups.mockResolvedValue([])
  })

  test("a stored rule whose trigger no longer parses is skipped instead of failing the suggestions", async () => {
    mocks.listByWorkspace.mockResolvedValue([
      storedRule,
      { ...storedRule, id: "9", trigger: { type: "retiredTrigger" } },
    ])
    mocks.listEnabledRuleGroups.mockResolvedValue([otherRow("202")])

    await expect(
      suggestRulesForDestination({
        workspaceId: "1",
        destinationKey: "meta:messenger:201",
      }),
    ).resolves.toHaveLength(1)
  })

  test("reads the groups of the connected destinations once and excludes the target's own rules", async () => {
    mocks.listEnabledRuleGroups.mockResolvedValue([
      otherRow("202", { destinations: ["messenger:202", "messenger:203"] }),
      otherRow("202", { trigger: { type: "tagApplied", tagIds: ["t1"] } }),
      // Only the target uses it: nothing is left to suggest from it.
      otherRow("201", { trigger: { type: "tagApplied", tagIds: ["t7"] } }),
    ])

    const suggestions = await suggestRulesForDestination({
      workspaceId: "1",
      destinationKey: "meta:messenger:201",
    })

    expect(mocks.listEnabledRuleGroups).toHaveBeenCalledTimes(1)
    expect(mocks.listEnabledRuleGroups).toHaveBeenCalledWith({
      workspaceId: "1",
      connectedIntegrationIds: {
        integrationWhatsappId: ["301"],
        integrationMessengerId: ["201", "202", "203"],
        integrationInstagramId: [],
      },
      // the target's one own configuration widens the group cap by one
      extraLimit: 1,
    })
    expect(suggestions).toHaveLength(1)
    expect(suggestions[0]).toMatchObject({
      usedByCount: 2,
      origin: "workspace",
    })
  })

  test("a batch costs the same reads as one key and resolves each key by its canonical inbox id", async () => {
    mocks.listEnabledRuleGroups.mockResolvedValue([otherRow("202")])
    await suggestRulesForDestination({
      workspaceId: "1",
      destinationKey: "meta:messenger:201",
    })
    const single = readCount()
    vi.clearAllMocks()
    mocks.listMetaDestinations.mockResolvedValue([
      connectedDestination("messenger", "201"),
      connectedDestination("messenger", "202"),
    ])
    mocks.listByWorkspace.mockResolvedValue([])
    mocks.listEnabledRuleGroups.mockResolvedValue([otherRow("202")])

    const keys = [
      "meta:messenger:0201",
      "meta:messenger:202",
      ...Array.from({ length: 18 }, (_, i) => `meta:messenger:9${i}`),
    ]
    const results = await suggestRulesForDestinations({
      workspaceId: "1",
      destinationKeys: keys,
    })

    expect(readCount()).toBe(single)
    expect(mocks.resolveRuleDestination).not.toHaveBeenCalled()
    expect(results).toHaveLength(20)
    expect(results[0]?.suggestions?.[0]).toMatchObject({ usedByCount: 1 })
    // The destination 202 is the only user of the rule: it has nothing to borrow.
    expect(results[1]?.suggestions?.[0]?.origin).toBe("starter")
    expect(results.slice(2).every((r) => r.suggestions === null)).toBe(true)
  })

  test("orders by usedByCount, drops unsupported triggers and returns at most 10", async () => {
    mocks.listEnabledRuleGroups.mockResolvedValue([
      ...Array.from({ length: 12 }, (_, i) =>
        otherRow("202", { trigger: { type: "tagApplied", tagIds: [`x${i}`] } }),
      ),
      otherRow("202", {
        destinations: ["messenger:202", "messenger:203"],
        trigger: { type: "tagApplied", tagIds: ["popular"] },
      }),
      otherRow("202", {
        trigger: { type: "unknownTrigger" },
      }),
    ])

    const suggestions = await suggestRulesForDestination({
      workspaceId: "1",
      destinationKey: "meta:messenger:201",
    })

    expect(suggestions).toHaveLength(10)
    expect(suggestions[0]?.usedByCount).toBe(2)
    expect(suggestions.every((s) => s.trigger.type === "tagApplied")).toBe(true)
  })

  test("nothing to suggest gives the starter rules; a destination that is not in the workspace is a 404", async () => {
    const suggestions = await suggestRulesForDestination({
      workspaceId: "1",
      destinationKey: "meta:messenger:201",
    })
    expect(suggestions.every((s) => s.origin === "starter")).toBe(true)
    expect(suggestions.length).toBeGreaterThan(0)

    await expect(
      suggestRulesForDestination({
        workspaceId: "1",
        destinationKey: "meta:messenger:9",
      }),
    ).rejects.toMatchObject({
      code: "destinationNotFound",
      httpStatusCode: 404,
    })
  })

  test("applies nothing", async () => {
    mocks.listEnabledRuleGroups.mockResolvedValue([otherRow("202")])

    await suggestRulesForDestination({
      workspaceId: "1",
      destinationKey: "meta:messenger:201",
    })

    expect(mocks.create).not.toHaveBeenCalled()
  })
})

describe("findDuplicateWarnings", () => {
  test("names a sibling rule on the same destination and a trigger already sending the event", async () => {
    mocks.listByWorkspace.mockResolvedValue([
      storedRule,
      { ...storedRule, id: "302", valueSource: "none" },
      {
        ...storedRule,
        id: "303",
        trigger: { type: "tagApplied", tagIds: ["other"] },
      },
    ])
    mocks.listActiveSendingMetaCapiEvent.mockResolvedValue([
      { id: "9", name: "Send lead" },
    ])

    const warnings =
      await adsConversionService.findDuplicateWarnings(storedRule)

    expect(warnings).toEqual([
      { kind: "sameRule", ruleId: "302" },
      { kind: "triggerAction", triggerId: "9", triggerName: "Send lead" },
    ])
    expect(mocks.listActiveSendingMetaCapiEvent).toHaveBeenCalledWith(
      {
        workspaceId: "1",
        metaEventName: "LeadSubmitted",
        events: [{ type: "tagApplied", sourceIds: ["t1"] }],
      },
      undefined,
    )
  })

  test("no warning when nothing duplicates it", async () => {
    mocks.listByWorkspace.mockResolvedValue([storedRule])
    mocks.listActiveSendingMetaCapiEvent.mockResolvedValue([])

    expect(
      await adsConversionService.findDuplicateWarnings(storedRule),
    ).toEqual([])
  })
})

describe("rules saved from a request (public route and Conversions page)", () => {
  test("create resolves the destination's columns, drops destinationKey and returns the duplicate warnings", async () => {
    mocks.resolveRuleColumns.mockResolvedValue({
      channel: "messenger",
      integrationMessengerId: "201",
    })
    mocks.listActiveSendingMetaCapiEvent.mockResolvedValue([])
    const {
      workspaceId: _workspaceId,
      channel: _channel,
      ...request
    } = createInput

    const saved = await adsConversionService.createFromRequest({
      workspaceId: "1",
      editor: { kind: "api" },
      request: { ...request, destinationKey: "meta:messenger:9" },
    })

    expect(mocks.resolveRuleColumns).toHaveBeenCalledWith({
      workspaceId: "1",
      destinationKey: "meta:messenger:9",
      channel: undefined,
    })
    const [values] = mocks.create.mock.calls.at(-1) ?? []
    expect(values).not.toHaveProperty("destinationKey")
    expect(values).toMatchObject({ workspaceId: "1", channel: "messenger" })
    expect(saved.duplicateWarnings).toEqual([])
  })

  test("update re-resolves the columns only when a destinationKey is sent", async () => {
    mocks.resolveRuleColumns.mockResolvedValue({ channel: "messenger" })
    mocks.listActiveSendingMetaCapiEvent.mockResolvedValue([])

    await adsConversionService.updateFromRequest({
      workspaceId: "1",
      editor: { kind: "api" },
      request: { id: "301", enabled: false },
    })
    expect(mocks.resolveRuleColumns).not.toHaveBeenCalled()

    await adsConversionService.updateFromRequest({
      workspaceId: "1",
      editor: { kind: "api" },
      request: { id: "301", destinationKey: "meta:messenger:9" },
    })
    expect(mocks.resolveRuleColumns).toHaveBeenCalledWith({
      workspaceId: "1",
      destinationKey: "meta:messenger:9",
    })
  })

  test("a send in progress reads as pending to public callers", async () => {
    mocks.findWorkspaceEventOrFail.mockResolvedValue({
      id: "e1",
      capiStatus: "sending",
    })

    expect(
      await adsConversionService.findWorkspaceEventForPublic({
        id: "e1",
        workspaceId: "1",
      }),
    ).toMatchObject({ capiStatus: "pending" })
  })
})
