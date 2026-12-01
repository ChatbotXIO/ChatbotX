import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => {
  const cache = new Map<string, { value: unknown; tags: string[] }>()
  const rows = new Map<string, Record<string, unknown>>()
  const policies = new Map<
    string,
    { model: string; capability: string; deductionMessages: number }[]
  >()
  return {
    cache,
    rows,
    policies,
    env: { PLATFORM_AI_PROVIDERS_ENABLED: true },
    verify: vi.fn(),
    storedModel: vi.fn(),
    platformManaged: vi.fn(),
    conformance: vi.fn(),
    audit: vi.fn(),
    admit: vi.fn(),
    decrypt: vi.fn(),
    loggerInfo: vi.fn(),
    loggerWarn: vi.fn(),
    findWorkspace: vi.fn(),
    findTenant: vi.fn(),
    canUseOwn: vi.fn(),
    repo: {
      findForOwner: vi.fn(),
      upsertForOwner: vi.fn(),
      removeForOwner: vi.fn(),
    },
  }
})

vi.mock("../src/keys", () => ({ keys: () => mocks.env }))
vi.mock("../src/ai-platform-credential/stored-model", () => ({
  findStoredAgentModel: mocks.storedModel,
  isPlatformManagedAgent: mocks.platformManaged,
}))
vi.mock("../src/logger", () => ({
  logger: {
    info: mocks.loggerInfo,
    warn: mocks.loggerWarn,
    error: vi.fn(),
    debug: vi.fn(),
  },
}))
vi.mock("../src/integration-ai-provider/verify", () => ({
  verifyAiProviderApiKey: mocks.verify,
}))
vi.mock("../src/decision/conformance", () => ({
  runDecisionConformanceTest: mocks.conformance,
}))
vi.mock("../src/audit/dispatcher", () => ({
  dispatchAuditRecordSafely: mocks.audit,
  dispatchAuditRecord: vi.fn(),
}))
vi.mock("../src/ai-platform-credential/admission", () => ({
  admitPlatformCall: mocks.admit,
}))
vi.mock("../src/workspace/service", () => ({
  workspaceService: { find: mocks.findWorkspace },
}))
vi.mock("../src/enterprise/tenant/service", () => ({
  tenantService: { findById: mocks.findTenant },
}))
vi.mock("../src/platform-credential/can-use-own-credentials", () => ({
  canUseOwnCredentials: mocks.canUseOwn,
}))
vi.mock("@chatbotx.io/encryption", () => ({
  encryptUtils: {
    encryptObject: async (object: unknown, aad: string) => ({
      v: 1,
      iv: "0".repeat(24),
      tag: "0".repeat(32),
      text: Buffer.from(JSON.stringify({ object, aad })).toString("base64"),
    }),
    decryptObject: mocks.decrypt,
  },
}))
vi.mock("@chatbotx.io/redis", () => ({
  withCache: async (
    key: string,
    fn: () => Promise<unknown>,
    options?: { tags?: string[] },
  ) => {
    const hit = mocks.cache.get(key)
    if (hit) {
      return hit.value
    }
    const value = await fn()
    mocks.cache.set(key, { value, tags: options?.tags ?? [] })
    return value
  },
  invalidateCacheByTags: (tags: string[]) => {
    for (const [key, entry] of mocks.cache) {
      if (entry.tags.some((tag) => tags.includes(tag))) {
        mocks.cache.delete(key)
      }
    }
    return Promise.resolve()
  },
}))
vi.mock("@chatbotx.io/database/repositories", () => {
  type Slot = { kind: string; provider: string; userId?: string }
  // Platform rows keep the bare `kind:provider` key; owner rows are prefixed.
  const key = (slot: Slot) =>
    slot.userId
      ? `${slot.userId}:${slot.kind}:${slot.provider}`
      : `${slot.kind}:${slot.provider}`
  const upsert = (values: Slot & Record<string, unknown>) => {
    const existing = mocks.rows.get(key(values))
    mocks.rows.set(key(values), {
      id: existing?.id ?? (values.userId ? "cred-owner-1" : "cred-1"),
      userId: values.userId ?? null,
      createdAt: new Date(),
      updatedAt: new Date(),
      kind: values.kind,
      provider: values.provider,
      enabled: values.enabled,
      secret: values.secret,
    })
    return { id: mocks.rows.get(key(values))?.id as string }
  }
  const byId = (id: string) =>
    [...mocks.rows.values()].find((row) => row.id === id) as
      | Record<string, unknown>
      | undefined
  const remove = (slot: Slot, platform: boolean) => {
    const rowKey = key(platform ? { ...slot, userId: undefined } : slot)
    const row = mocks.rows.get(rowKey)
    mocks.rows.delete(rowKey)
    if (row) {
      // FK cascade
      mocks.policies.delete(row.id as string)
    }
    return row?.id as string | undefined
  }
  return {
    platformAiCredentialRepository: {
      findPlatform: (slot: Slot) => Promise.resolve(mocks.rows.get(key(slot))),
      findForOwner: (slot: Slot) => {
        mocks.repo.findForOwner(slot)
        return Promise.resolve(mocks.rows.get(key(slot)))
      },
      listPlatform: () =>
        Promise.resolve(
          [...mocks.rows.values()].filter((row) => row.userId == null),
        ),
      listForOwner: ({ userId }: { userId: string }) =>
        Promise.resolve(
          [...mocks.rows.values()].filter((row) => row.userId === userId),
        ),
      upsertPlatform: (values: Slot & Record<string, unknown>) =>
        Promise.resolve(upsert({ ...values, userId: undefined })),
      upsertForOwner: (values: Slot & Record<string, unknown>) => {
        mocks.repo.upsertForOwner(values)
        return Promise.resolve(upsert(values))
      },
      saveWithPolicy: (
        values: Slot &
          Record<string, unknown> & {
            rows: {
              model: string
              capability: string
              deductionMessages: number
            }[]
          },
      ) => {
        if (values.userId) {
          mocks.repo.upsertForOwner(values)
        }
        const { id } = upsert(values)
        const previous = mocks.policies.get(id) ?? []
        mocks.policies.set(id, values.rows)
        return Promise.resolve({ id, previous })
      },
      removePlatform: (slot: Slot) => Promise.resolve(remove(slot, true)),
      removeForOwner: (slot: Slot) => {
        mocks.repo.removeForOwner(slot)
        return Promise.resolve(remove(slot, false))
      },
    },
    platformAiModelPolicyRepository: {
      listForCredential: ({ credentialId }: { credentialId: string }) =>
        Promise.resolve([...(mocks.policies.get(credentialId) ?? [])]),
      countByCredentialIds: ({ credentialIds }: { credentialIds: string[] }) =>
        Promise.resolve(
          new Map(
            credentialIds.map((id) => [
              id,
              mocks.policies.get(id)?.length ?? 0,
            ]),
          ),
        ),
      findGateRow: (props: {
        credentialId: string
        model: string
        capability: string
      }) => {
        const credential = byId(props.credentialId)
        if (!credential) {
          return Promise.resolve(undefined)
        }
        const policy = mocks.policies
          .get(props.credentialId)
          ?.find(
            (row) =>
              row.model === props.model && row.capability === props.capability,
          )
        return Promise.resolve({
          enabled: credential.enabled,
          deductionMessages: policy?.deductionMessages ?? null,
        })
      },
    },
  }
})

const { aiPlatformCredentialService } = await import(
  "../src/ai-platform-credential/service"
)

// A throw inside the executor rejects the promise, like the real async decrypt.
const decryptFromFake = (
  encrypted: { text: string },
  schema: { parse: (value: unknown) => unknown },
  aad: string,
) =>
  new Promise((resolve) => {
    const { object, aad: storedAad } = JSON.parse(
      Buffer.from(encrypted.text, "base64").toString(),
    )
    if (storedAad !== aad) {
      throw new Error("bad aad")
    }
    resolve(schema.parse(object))
  })

const actor = { userId: "admin-1" }
const chatRow = (model = "gpt-5.4-mini", deductionMessages = 1) => ({
  model,
  capability: "chat",
  deductionMessages,
})
const agentRows: Record<string, ReturnType<typeof chatRow>[]> = {
  openai: [chatRow()],
  gemini: [chatRow("gemini-3.5-flash")],
  claude: [chatRow("claude-sonnet-5")],
  muse: [chatRow("muse-spark-1.3")],
}
const routerRows = [
  {
    model: "router-model",
    capability: "routerEvaluation",
    deductionMessages: 1,
  },
]
/** A save input that turns the key on with the model its kind needs. */
const inputFor = (provider: string) => ({
  enabled: true,
  rows: agentRows[provider] ?? routerRows,
})

const everythingLogged = () =>
  JSON.stringify([
    mocks.loggerInfo.mock.calls,
    mocks.loggerWarn.mock.calls,
    mocks.audit.mock.calls,
  ])

beforeEach(() => {
  mocks.cache.clear()
  mocks.rows.clear()
  mocks.policies.clear()
  mocks.env.PLATFORM_AI_PROVIDERS_ENABLED = true
  vi.clearAllMocks()
  mocks.verify.mockResolvedValue("valid")
  mocks.conformance.mockResolvedValue({ status: "passed" })
  mocks.decrypt.mockImplementation(decryptFromFake)
  mocks.canUseOwn.mockResolvedValue(true)
  mocks.storedModel.mockResolvedValue(undefined)
  mocks.platformManaged.mockResolvedValue(false)
  mocks.findWorkspace.mockResolvedValue({
    id: "ws-1",
    ownerId: "owner-1",
    tenantId: "1",
    scheduledDeletionAt: null,
    purgeStartedAt: null,
  })
})

describe("aiPlatformCredentialService admin", () => {
  test("verifies a new key and keeps the stored key when left blank", async () => {
    await aiPlatformCredentialService.saveProvider({
      provider: "openai",
      input: { ...inputFor("openai"), apiKey: "sk-first" },
      actor,
    })
    expect(mocks.verify).toHaveBeenCalledWith("openai", "sk-first")

    await aiPlatformCredentialService.saveProvider({
      provider: "openai",
      input: { ...inputFor("openai"), enabled: false },
      actor,
    })
    expect(mocks.verify).toHaveBeenCalledTimes(1)
    const row = mocks.rows.get("agent:openai") as {
      enabled: boolean
      secret: { text: string }
    }
    expect(row.enabled).toBe(false)
    expect(
      await decryptFromFake(
        row.secret,
        { parse: (value) => value },
        "platform-ai:agent:openai",
      ),
    ).toEqual({ apiKey: "sk-first" })
  })

  test("rejects an invalid key and a first save without a key", async () => {
    mocks.verify.mockResolvedValue("invalid")
    await expect(
      aiPlatformCredentialService.saveProvider({
        provider: "claude",
        input: { ...inputFor("claude"), apiKey: "bad" },
        actor,
      }),
    ).rejects.toMatchObject({ code: "aiApiKeyInvalid" })
    await expect(
      aiPlatformCredentialService.saveProvider({
        provider: "claude",
        input: inputFor("claude"),
        actor,
      }),
    ).rejects.toMatchObject({ code: "aiApiKeyRequired" })
    expect(mocks.rows.size).toBe(0)
  })

  test("audit, logs and cache never contain the key", async () => {
    await aiPlatformCredentialService.saveProvider({
      provider: "openai",
      input: { ...inputFor("openai"), apiKey: "sk-secret-value" },
      actor,
    })
    await aiPlatformCredentialService.getAvailability({
      workspaceId: "ws-1",
      provider: "openai",
    })
    await aiPlatformCredentialService.resolvePlatformLlmGrant({
      workspaceId: "ws-1",
      provider: "openai",
    })
    expect(mocks.audit).toHaveBeenCalled()
    expect(everythingLogged()).not.toContain("sk-secret-value")
    const cached = JSON.stringify([...mocks.cache.values()])
    expect(cached).not.toContain("sk-secret-value")
    expect(cached).not.toContain('"secret"')
  })

  test("save invalidates the slot's cache", async () => {
    await aiPlatformCredentialService.saveProvider({
      provider: "gemini",
      input: { ...inputFor("gemini"), apiKey: "k" },
      actor,
    })
    await aiPlatformCredentialService.getAvailability({
      workspaceId: "ws-1",
      provider: "gemini",
    })
    await aiPlatformCredentialService.saveProvider({
      provider: "gemini",
      input: { ...inputFor("gemini"), enabled: false },
      actor,
    })
    await expect(
      aiPlatformCredentialService.getAvailability({
        workspaceId: "ws-1",
        provider: "gemini",
      }),
    ).resolves.toMatchObject({ available: false, reason: "disabled" })
  })

  test("gate off blocks save, remove, opt-in and decrypt", async () => {
    await aiPlatformCredentialService.saveProvider({
      provider: "openai",
      input: { ...inputFor("openai"), apiKey: "sk" },
      actor,
    })
    mocks.env.PLATFORM_AI_PROVIDERS_ENABLED = false
    mocks.decrypt.mockClear()

    await expect(
      aiPlatformCredentialService.saveProvider({
        provider: "openai",
        input: { ...inputFor("openai"), apiKey: "sk2" },
        actor,
      }),
    ).rejects.toMatchObject({ data: { reason: "notConfigured" } })
    await expect(
      aiPlatformCredentialService.removeProvider({ provider: "openai", actor }),
    ).rejects.toMatchObject({ code: "aiPlatformUnavailable" })
    await expect(
      aiPlatformCredentialService.assertPlatformConnectionAllowed({
        workspaceId: "ws-1",
        provider: "openai",
      }),
    ).rejects.toMatchObject({ data: { reason: "notConfigured" } })
    await expect(
      aiPlatformCredentialService.getAvailability({
        workspaceId: "ws-1",
        provider: "openai",
      }),
    ).resolves.toMatchObject({ available: false, reason: "notConfigured" })
    await expect(
      aiPlatformCredentialService.resolvePlatformLlmGrant({
        workspaceId: "ws-1",
        provider: "openai",
      }),
    ).resolves.toEqual({ ok: false, reason: "notConfigured" })
    expect(mocks.decrypt).not.toHaveBeenCalled()
    expect(mocks.rows.has("agent:openai")).toBe(true)
  })

  test("router save runs the conformance test without admission", async () => {
    await aiPlatformCredentialService.saveRouter({
      providerKind: "typesafe",
      input: {
        enabled: true,
        apiKey: "or-key",
        rows: [
          {
            model: "m-0",
            capability: "routerEvaluation",
            deductionMessages: 1,
          },
          {
            model: "m-1",
            capability: "routerEvaluation",
            deductionMessages: 1,
          },
        ],
      },
      actor,
    })
    // The key is checked with the first evaluation model of its own policy.
    expect(mocks.conformance).toHaveBeenCalledWith({
      authorization: "or-key",
      endpoint: null,
      model: "m-0",
      providerKind: "typesafe",
    })
    expect(mocks.admit).not.toHaveBeenCalled()

    await expect(
      aiPlatformCredentialService.saveRouter({
        providerKind: "typesafe",
        input: { enabled: false, apiKey: "ts-key", rows: [] },
        actor,
      }),
    ).rejects.toMatchObject({ code: "aiPlatformRequiredModelMissing" })

    mocks.conformance.mockResolvedValue({ status: "failed" })
    await expect(
      aiPlatformCredentialService.saveRouter({
        providerKind: "typesafe",
        input: { ...inputFor("typesafe"), apiKey: "ts-key" },
        actor,
      }),
    ).rejects.toMatchObject({ code: "aiApiKeyInvalid" })
  })

  test("admin listing exposes no key", async () => {
    await aiPlatformCredentialService.saveProvider({
      provider: "muse",
      input: { ...inputFor("muse"), apiKey: "muse-secret" },
      actor,
    })
    const settings = await aiPlatformCredentialService.listSettings({
      userId: undefined,
    })
    expect(settings).toHaveLength(6)
    expect(settings.find((slot) => slot.provider === "muse")).toMatchObject({
      configured: true,
      enabled: true,
    })
    expect(JSON.stringify(settings)).not.toContain("muse-secret")
  })

  test("opt-in requires the workspace's explicit confirmation", async () => {
    await aiPlatformCredentialService.saveProvider({
      provider: "openai",
      input: { ...inputFor("openai"), apiKey: "sk" },
      actor,
    })
    for (const acceptedPlatformKey of [undefined, false, "true", 1]) {
      await expect(
        aiPlatformCredentialService.acceptPlatformConnection({
          workspaceId: "ws-1",
          provider: "openai",
          acceptedPlatformKey,
        }),
      ).rejects.toMatchObject({
        code: "aiPlatformKeyNotConfirmed",
        httpStatusCode: 422,
      })
    }
    await expect(
      aiPlatformCredentialService.acceptPlatformConnection({
        workspaceId: "ws-1",
        provider: "openai",
        acceptedPlatformKey: true,
      }),
    ).resolves.toEqual({ defaultModel: "gpt-5.4-mini" })
    await expect(
      aiPlatformCredentialService.acceptPlatformConnection({
        workspaceId: "ws-1",
        provider: "openaiCompatible",
        acceptedPlatformKey: true,
      }),
    ).rejects.toMatchObject({ code: "aiPlatformUnavailable" })
    expect(mocks.admit).not.toHaveBeenCalled()
    expect(mocks.decrypt).not.toHaveBeenCalled()
  })

  test("the own-key list is scoped to that owner and exposes no key", async () => {
    await aiPlatformCredentialService.saveProvider({
      provider: "muse",
      input: { ...inputFor("muse"), apiKey: "platform-muse" },
      actor,
    })
    await aiPlatformCredentialService.saveProvider({
      provider: "openai",
      input: { ...inputFor("openai"), apiKey: "reseller-openai" },
      actor: { userId: "reseller-1" },
      userId: "reseller-1",
    })
    const own = await aiPlatformCredentialService.listSettings({
      userId: "reseller-1",
    })
    expect(
      own.filter((slot) => slot.configured).map((s) => s.provider),
    ).toEqual(["openai"])
    expect(JSON.stringify(own)).not.toContain("reseller-openai")
    const platform = await aiPlatformCredentialService.listSettings({
      userId: undefined,
    })
    expect(
      platform.filter((slot) => slot.configured).map((s) => s.provider),
    ).toEqual(["muse"])
  })

  test("saving an own key needs the own-credentials entitlement; removing does not", async () => {
    mocks.canUseOwn.mockResolvedValue(false)
    await expect(
      aiPlatformCredentialService.saveProvider({
        provider: "openai",
        input: { ...inputFor("openai"), apiKey: "sk" },
        actor: { userId: "reseller-1" },
        userId: "reseller-1",
      }),
    ).rejects.toMatchObject({ code: "unauthorized", httpStatusCode: 403 })
    expect(mocks.verify).not.toHaveBeenCalled()
    expect(mocks.repo.upsertForOwner).not.toHaveBeenCalled()

    mocks.canUseOwn.mockClear()
    await expect(
      aiPlatformCredentialService.removeProvider({
        provider: "openai",
        actor: { userId: "reseller-1" },
        userId: "reseller-1",
      }),
    ).resolves.toBeUndefined()
    expect(mocks.repo.removeForOwner).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "reseller-1" }),
    )
    expect(mocks.canUseOwn).not.toHaveBeenCalledWith("reseller-1")
  })

  test("an own-key save binds the secret to its owner and audits the owner", async () => {
    await aiPlatformCredentialService.saveProvider({
      provider: "openai",
      input: { ...inputFor("openai"), apiKey: "sk-own" },
      actor: { userId: "reseller-1" },
      userId: "reseller-1",
    })
    const row = mocks.rows.get("reseller-1:agent:openai") as {
      secret: { text: string }
      userId: string
    }
    expect(row.userId).toBe("reseller-1")
    expect(
      JSON.parse(Buffer.from(row.secret.text, "base64").toString()).aad,
    ).toBe("user-ai:reseller-1:agent:openai")
    expect(mocks.audit.mock.calls.at(-1)?.[0].detail).toContain(
      "for owner reseller-1",
    )
    // Platform row untouched.
    expect(mocks.rows.has("agent:openai")).toBe(false)
  })
})

describe("aiPlatformCredentialService model policy", () => {
  const save = (
    rows: unknown,
    overrides: Partial<{ enabled: boolean; apiKey: string }> = {},
    userId?: string,
  ) =>
    aiPlatformCredentialService.saveProvider({
      provider: "openai",
      input: { enabled: true, apiKey: "sk-1", ...overrides, rows },
      actor,
      ...(userId ? { userId } : {}),
    })
  const credentialIdOf = (userId?: string) =>
    [...mocks.rows.values()].find(
      (candidate) =>
        candidate.provider === "openai" &&
        (candidate.userId ?? undefined) === userId,
    )?.id as string
  const gate = (credentialId: string, model = "gpt-5.4-mini") =>
    aiPlatformCredentialService.readModelGate({
      credentialId,
      model,
      capability: "chat",
    })

  test("rejects an invalid policy before verifying the key or touching the database", async () => {
    for (const rows of [
      [{ model: "gpt-5.4-mini", capability: "chat", deductionMessages: 0 }],
      [{ model: "not-a-model", capability: "chat", deductionMessages: 1 }],
      [
        {
          model: "gpt-5.4-mini",
          capability: "embedding",
          deductionMessages: 1,
        },
      ],
      [chatRow("gpt-5.4-mini", 1), chatRow("gpt-5.4-mini", 2)],
    ]) {
      await expect(save(rows)).rejects.toMatchObject({
        code: "aiPlatformPolicyInvalid",
      })
    }
    expect(mocks.verify).not.toHaveBeenCalled()
    expect(mocks.rows.size).toBe(0)
  })

  test("a key can only be on when it serves the model its kind needs", async () => {
    await expect(save([])).rejects.toMatchObject({
      code: "aiPlatformRequiredModelMissing",
      httpStatusCode: 422,
      data: { capability: "chat" },
    })
    // Image, audio and embedding rows do not make an AI Agent key usable.
    await expect(
      save([
        {
          model: "text-embedding-ada-002",
          capability: "embedding",
          deductionMessages: 0,
        },
      ]),
    ).rejects.toMatchObject({ code: "aiPlatformRequiredModelMissing" })
    await expect(
      aiPlatformCredentialService.saveRouter({
        providerKind: "typesafe",
        input: { enabled: true, apiKey: "ts-key", rows: [] },
        actor,
      }),
    ).rejects.toMatchObject({
      code: "aiPlatformRequiredModelMissing",
      data: { capability: "routerEvaluation" },
    })
    // Rejected before the key is verified and before anything is stored.
    expect(mocks.verify).not.toHaveBeenCalled()
    expect(mocks.conformance).not.toHaveBeenCalled()
    expect(mocks.rows.size).toBe(0)
    expect(mocks.policies.size).toBe(0)

    // A key that is off may be saved without models (a draft).
    await save([], { enabled: false })
    expect(mocks.rows.size).toBe(1)
  })

  test("embedding may be free alongside the required chat model", async () => {
    await save([
      chatRow(),
      {
        model: "text-embedding-ada-002",
        capability: "embedding",
        deductionMessages: 0,
      },
    ])
    expect(mocks.policies.get(credentialIdOf())).toHaveLength(2)
  })

  test("a save takes effect on the next gate read and is audited with old and new deductions", async () => {
    await save([chatRow("gpt-5.4-mini", 3)])
    const credentialId = credentialIdOf()
    await expect(gate(credentialId)).resolves.toEqual({
      ok: true,
      deductionMessages: 3,
    })
    mocks.audit.mockClear()
    await save([chatRow("gpt-5.4-mini", 5)], { apiKey: "" })
    await expect(gate(credentialId)).resolves.toEqual({
      ok: true,
      deductionMessages: 5,
    })
    expect(mocks.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: actor.userId,
        detail: expect.stringContaining("chat:gpt-5.4-mini: 3 → 5"),
      }),
      expect.any(String),
    )
  })

  test("the gate caches negative results and the deleted sentinel under the policy tag", async () => {
    await save([chatRow()])
    const credentialId = credentialIdOf()
    await expect(gate(credentialId, "gpt-4.1")).resolves.toEqual({
      ok: false,
      reason: "modelNotEnabled",
    })
    const entry = mocks.cache.get(
      `platform-ai-gate:${credentialId}:gpt-4.1:chat`,
    )
    expect(entry?.tags).toEqual([`platform-ai-policy:${credentialId}`])
    await expect(gate("missing-credential")).resolves.toEqual({
      ok: false,
      reason: "notConfigured",
    })
    expect(
      mocks.cache.get("platform-ai-gate:missing-credential:gpt-5.4-mini:chat")
        ?.value,
    ).toEqual({ exists: false })
    expect(JSON.stringify([...mocks.cache.values()])).not.toContain("sk-1")
  })

  test("switching the key off, replacing it and removing it clear the gate", async () => {
    await save([chatRow()])
    const credentialId = credentialIdOf()
    await expect(gate(credentialId)).resolves.toMatchObject({ ok: true })

    await save([chatRow()], { enabled: false, apiKey: "" })
    await expect(gate(credentialId)).resolves.toEqual({
      ok: false,
      reason: "disabled",
    })

    // A key replace keeps the same row and its policy.
    await save([chatRow()], { apiKey: "sk-2" })
    await expect(gate(credentialId)).resolves.toMatchObject({ ok: true })

    await aiPlatformCredentialService.removeProvider({
      provider: "openai",
      actor,
    })
    await expect(gate(credentialId)).resolves.toEqual({
      ok: false,
      reason: "notConfigured",
    })
  })

  test("a reseller reads and writes only its own credential's policy", async () => {
    await save([chatRow("gpt-5.4-mini", 9)])
    const platformId = credentialIdOf()
    await expect(
      aiPlatformCredentialService.getPolicy({
        kind: "agent",
        provider: "openai",
        userId: "reseller-1",
      }),
    ).resolves.toEqual({ configured: false, rows: [] })
    await save([chatRow("gpt-5.4-mini", 2)], {}, "reseller-1")
    expect(mocks.policies.get(platformId)).toEqual([chatRow("gpt-5.4-mini", 9)])
    expect(mocks.policies.get(credentialIdOf("reseller-1"))).toEqual([
      chatRow("gpt-5.4-mini", 2),
    ])
  })

  test("listSettings counts enabled models; availability lists them", async () => {
    await save([], { enabled: false })
    expect(
      (await aiPlatformCredentialService.listSettings({ userId: undefined }))
        .filter((slot) => slot.provider === "openai")
        .map((slot) => slot.modelCount),
    ).toEqual([0])
    await save([chatRow("gpt-5.4-mini", 2)], { apiKey: "" })
    expect(
      (await aiPlatformCredentialService.listSettings({ userId: undefined }))
        .filter((slot) => slot.provider === "openai")
        .map((slot) => slot.modelCount),
    ).toEqual([1])
    await expect(
      aiPlatformCredentialService.getAvailability({
        workspaceId: "ws-1",
        provider: "openai",
      }),
    ).resolves.toEqual({
      provider: "openai",
      available: true,
      models: [
        { model: "gpt-5.4-mini", capability: "chat", deductionMessages: 2 },
      ],
      usesPlatformKey: false,
    })
  })

  test("the save-time gate refuses a model the serving credential has not enabled", async () => {
    await save([chatRow("gpt-5.4-nano", 1)])
    await expect(
      aiPlatformCredentialService.assertPlatformModelAllowed({
        workspaceId: "ws-1",
        provider: "openai",
        model: "gpt-5.4-mini",
        capability: "chat",
      }),
    ).rejects.toMatchObject({
      code: "aiPlatformModelNotEnabled",
      httpStatusCode: 422,
    })
    await expect(
      aiPlatformCredentialService.assertPlatformModelAllowed({
        workspaceId: "ws-1",
        provider: "openai",
        model: "gpt-5.4-nano",
        capability: "chat",
      }),
    ).resolves.toBeUndefined()
  })
})

describe("platform model save gates", () => {
  const enable = async (rows: unknown[]) => {
    await aiPlatformCredentialService.saveProvider({
      provider: "openai",
      input: { enabled: true, apiKey: "sk-1", rows },
      actor,
    })
  }

  test("a platform connection needs its model enabled; the stored model is used when none is sent", async () => {
    await enable([
      { model: "gpt-5.4-mini", capability: "chat", deductionMessages: 1 },
    ])
    await expect(
      aiPlatformCredentialService.acceptPlatformConnection({
        workspaceId: "ws-1",
        provider: "openai",
        acceptedPlatformKey: true,
        model: "gpt-4o",
      }),
    ).rejects.toMatchObject({ code: "aiPlatformModelNotEnabled" })
    await expect(
      aiPlatformCredentialService.acceptPlatformConnection({
        workspaceId: "ws-1",
        provider: "openai",
        acceptedPlatformKey: true,
        model: "gpt-5.4-mini",
      }),
    ).resolves.toEqual({})

    mocks.storedModel.mockResolvedValueOnce("gpt-4o")
    await expect(
      aiPlatformCredentialService.acceptPlatformConnection({
        workspaceId: "ws-1",
        provider: "openai",
        acceptedPlatformKey: true,
      }),
    ).rejects.toMatchObject({ code: "aiPlatformModelNotEnabled" })
  })

  test("with no model sent or stored, the connection starts on the first enabled chat model in catalog order", async () => {
    // Saved in a different order, with a non-chat row first: only chat rows
    // count, and `gpt-5.4-mini` precedes `gpt-5.4-nano` in the catalog.
    await enable([
      {
        model: "gpt-image-2",
        capability: "imageGenerate",
        deductionMessages: 5,
      },
      { model: "gpt-5.4-nano", capability: "chat", deductionMessages: 1 },
      { model: "gpt-5.4-mini", capability: "chat", deductionMessages: 1 },
    ])
    await expect(
      aiPlatformCredentialService.acceptPlatformConnection({
        workspaceId: "ws-1",
        provider: "openai",
        acceptedPlatformKey: true,
      }),
    ).resolves.toEqual({ defaultModel: "gpt-5.4-mini" })

    // A model the caller chose is checked, never replaced.
    await expect(
      aiPlatformCredentialService.acceptPlatformConnection({
        workspaceId: "ws-1",
        provider: "openai",
        acceptedPlatformKey: true,
        model: "gpt-5.4-nano",
      }),
    ).resolves.toEqual({})
  })

  test("the flow gate checks only providers on the platform key and skips drafts' other steps", async () => {
    const { findFlowPlatformModelProblems, collectFlowAiModelUses } =
      await import("../src/ai-platform-credential/flow-models")
    await enable([
      { model: "gpt-5.4-mini", capability: "chat", deductionMessages: 1 },
    ])
    const nodes = [
      {
        data: {
          name: "Node A",
          details: {
            steps: [
              {
                stepType: "aiGenerateText",
                provider: "openai",
                model: "gpt-5.4-mini",
              },
              {
                stepType: "aiGenerateImage",
                provider: "openai",
                model: "gpt-image-2",
              },
              { stepType: "aiSegmentImage" },
              { stepType: "sendText", text: "hi" },
            ],
          },
        },
      },
    ] as never
    expect(collectFlowAiModelUses(nodes).map((use) => use.capability)).toEqual([
      "chat",
      "imageGenerate",
      "imageSegment",
    ])

    // Own key: never gated.
    mocks.platformManaged.mockResolvedValue(false)
    await expect(
      findFlowPlatformModelProblems({ workspaceId: "ws-1", nodes }),
    ).resolves.toEqual([])

    mocks.platformManaged.mockImplementation(
      async (_workspaceId: string, provider: string) => provider === "openai",
    )
    const problems = await findFlowPlatformModelProblems({
      workspaceId: "ws-1",
      nodes,
    })
    expect(problems).toEqual([
      expect.objectContaining({
        nodeName: "Node A",
        model: "gpt-image-2",
        capability: "imageGenerate",
        reason: "modelNotEnabled",
      }),
    ])
  })
})
