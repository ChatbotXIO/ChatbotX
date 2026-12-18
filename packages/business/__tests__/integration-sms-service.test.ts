// @vitest-environment node
import "@chatbotx.io/vitest-config/setup-msw"
import { HttpResponse, http, server } from "@chatbotx.io/vitest-config/msw"
import { beforeEach, describe, expect, test, vi } from "vitest"

type Col = { t: string; c: string }
type Table = { __t: string }
type Cond = { t: string; c: string; val: unknown } | { and: Cond[] }
type Row = Record<string, unknown>

const h = vi.hoisted(() => {
  const col = (t: string) =>
    new Proxy({} as Record<string, unknown>, {
      get: (_target, c: string) => (c === "__t" ? t : { t, c }),
    })
  const state = {
    services: [] as Row[],
    numbers: [] as Row[],
    inboxCounter: 0,
    locks: new Map<string, Promise<unknown>>(),
    lockKeys: [] as string[],
    txDepth: 0,
    atServiceDelete: [] as Array<{
      txDepth: number
      numbers: number
      services: number
    }>,
  }
  return { col, state }
})

const tableRows = (t: string): Row[] =>
  t === "service" ? h.state.services : h.state.numbers
const matches = (row: Row, cond: Cond): boolean =>
  "and" in cond
    ? cond.and.every((c) => matches(row, c))
    : row[cond.c] === cond.val
const matchesWhere = (row: Row, where: Row | undefined) =>
  !where || Object.entries(where).every(([k, v]) => row[k] === v)

// Rows are copied on read, like a real database: a stale read must stay stale.
const copy = (row: Row | undefined) => (row ? { ...row } : row)

const fakeDb = {
  query: {
    integrationSmsServiceModel: {
      findFirst: async ({ where }: { where?: Row }) =>
        copy(h.state.services.find((r) => matchesWhere(r, where))),
      findMany: async ({ where }: { where?: Row }) =>
        h.state.services.filter((r) => matchesWhere(r, where)),
    },
    integrationSmsModel: {
      findFirst: async ({ where }: { where?: Row }) =>
        copy(h.state.numbers.find((r) => matchesWhere(r, where))),
      findMany: async ({ where }: { where?: Row }) =>
        h.state.numbers.filter((r) => matchesWhere(r, where)),
    },
  },
  insert: (model: Table) => ({
    values: (values: Row) => ({
      returning: () => {
        const row = { createdAt: new Date(), ...values }
        tableRows(model.__t).push(row)
        return Promise.resolve([row])
      },
    }),
  }),
  update: (model: Table) => ({
    set: (values: Row) => ({
      where: (cond: Cond) => {
        for (const row of tableRows(model.__t)) {
          if (matches(row, cond)) {
            Object.assign(row, values)
          }
        }
        return Promise.resolve()
      },
    }),
  }),
  delete: (model: Table) => ({
    where: (cond: Cond) => {
      const rows = tableRows(model.__t)
      for (let i = rows.length - 1; i >= 0; i--) {
        if (matches(rows[i] as Row, cond)) {
          rows.splice(i, 1)
        }
      }
      return Promise.resolve()
    },
  }),
  select: () => ({
    from: (model: Table) => ({
      where: (cond: Cond) => ({
        limit: async () =>
          tableRows(model.__t)
            .filter((r) => matches(r, cond))
            .map((r) => ({ id: r.id })),
      }),
    }),
  }),
  transaction: async (cb: (tx: unknown) => unknown) => {
    h.state.txDepth += 1
    try {
      return await cb(fakeDb)
    } finally {
      h.state.txDepth -= 1
    }
  },
}

const {
  mockCreateInbox,
  mockFindByProviderSourceId,
  mockUpsertConnectionRow,
  mockEncryptText,
  mockDecryptText,
  mockDisconnectInbox,
  mockLogger,
} = vi.hoisted(() => ({
  mockCreateInbox: vi.fn(),
  mockFindByProviderSourceId: vi.fn(async () => undefined),
  mockUpsertConnectionRow: vi.fn(),
  mockEncryptText: vi.fn(),
  mockDecryptText: vi.fn(),
  mockDisconnectInbox: vi.fn(async () => undefined),
  mockLogger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}))

vi.mock("@chatbotx.io/database/client", () => ({
  db: fakeDb,
  and: (...and: unknown[]) => ({ and }),
  eq: (col: Col, val: unknown) => ({ t: col.t, c: col.c, val }),
}))
vi.mock("@chatbotx.io/database/partials", () => ({
  integrationTypes: { enum: { sms: "sms" } },
}))
vi.mock("@chatbotx.io/database/schema", () => ({
  integrationSmsServiceModel: h.col("service"),
  integrationSmsModel: h.col("number"),
}))
vi.mock("@chatbotx.io/database/repositories", () => ({
  connectionRepository: { findByProviderSourceId: mockFindByProviderSourceId },
}))
vi.mock("@chatbotx.io/encryption", () => ({
  encryptUtils: { encryptText: mockEncryptText, decryptText: mockDecryptText },
}))
vi.mock("@chatbotx.io/redis", () => ({
  distributedLock: {
    runExclusive: async ({
      key,
      fn,
    }: {
      key: string
      fn: () => Promise<unknown>
    }) => {
      h.state.lockKeys.push(key)
      const prev = h.state.locks.get(key) ?? Promise.resolve()
      const run = prev.then(fn, fn)
      h.state.locks.set(
        key,
        run.catch(() => undefined),
      )
      return await run
    },
  },
}))
vi.mock("../src/connection", () => ({
  CONNECTION_STORE_BINDINGS: { sms: {} },
  upsertConnectionRow: mockUpsertConnectionRow,
  withQuotaCompensation: async (
    _input: unknown,
    operation: () => Promise<unknown>,
  ) => await operation(),
}))
vi.mock("../src/connection/state-service", () => ({
  connectionStateService: { disconnectInbox: mockDisconnectInbox },
}))
vi.mock("../src/inbox/service", () => ({
  inboxService: { create: mockCreateInbox },
}))
vi.mock("../src/logger", () => ({ logger: mockLogger }))

const { integrationSmsService } = await import("../src/integration-sms/service")

const SERVICES = "https://messaging.twilio.com/v1/Services"
const calls: string[] = []
const twilio = {
  serviceExists: true,
  addResult: {} as Record<string, "ok" | "21710" | "21712" | "500">,
  mgCounter: 0,
}
const forbidden: string[] = []

const installTwilio = () => {
  server.use(
    http.post(SERVICES, () => {
      calls.push("POST /Services")
      twilio.mgCounter += 1
      return HttpResponse.json({ sid: `MG${twilio.mgCounter}` })
    }),
    http.get(`${SERVICES}/:sid`, ({ params }) => {
      calls.push(`GET /Services/${params.sid}`)
      return twilio.serviceExists
        ? HttpResponse.json({ sid: params.sid })
        : new HttpResponse(null, { status: 404 })
    }),
    http.post(`${SERVICES}/:sid/PhoneNumbers`, async ({ request, params }) => {
      const pn = new URLSearchParams(await request.text()).get("PhoneNumberSid")
      calls.push(`POST /Services/${params.sid}/PhoneNumbers ${pn}`)
      const mode = twilio.addResult[pn ?? ""] ?? "ok"
      if (mode === "21710") {
        return HttpResponse.json({ code: 21_710 }, { status: 409 })
      }
      if (mode === "21712") {
        return HttpResponse.json({ code: 21_712 }, { status: 409 })
      }
      if (mode === "500") {
        return HttpResponse.json({ message: "boom" }, { status: 500 })
      }
      return HttpResponse.json({ sid: pn })
    }),
    http.delete(`${SERVICES}/:sid/PhoneNumbers/:pn`, ({ params }) => {
      calls.push(`DELETE /Services/${params.sid}/PhoneNumbers/${params.pn}`)
      return new HttpResponse(null, { status: 204 })
    }),
    http.delete(`${SERVICES}/:sid`, ({ params }) => {
      calls.push(`DELETE /Services/${params.sid}`)
      h.state.atServiceDelete.push({
        txDepth: h.state.txDepth,
        numbers: h.state.numbers.length,
        services: h.state.services.length,
      })
      return new HttpResponse(null, { status: 204 })
    }),
    http.all(
      "https://api.twilio.com/2010-04-01/Accounts/:sid/IncomingPhoneNumbers/*",
      ({ request }) => {
        forbidden.push(`${request.method} ${request.url}`)
        return new HttpResponse(null, { status: 500 })
      },
    ),
  )
}

const numbers = [
  { sid: "PN1", phoneNumber: "+15550000001", friendlyName: "One" },
  { sid: "PN2", phoneNumber: "+15550000002", friendlyName: "Two" },
]
const connectInput = (over: Record<string, unknown> = {}) => ({
  workspaceId: "ws-1",
  workspaceName: "Acme",
  ownerId: "owner-1",
  accountSid: "AC1",
  authToken: "secret-token",
  webhookBaseUrl: "https://hooks.test",
  numbers,
  buildUrls: (id: string) => ({
    inbound: `https://hooks.test/integrations/sms/twilio/${id}/inbound`,
    status: `https://hooks.test/integrations/sms/twilio/${id}/status`,
  }),
  ...over,
})

describe("integrationSmsService", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    calls.length = 0
    forbidden.length = 0
    h.state.services.length = 0
    h.state.numbers.length = 0
    h.state.inboxCounter = 0
    h.state.locks.clear()
    h.state.lockKeys.length = 0
    h.state.txDepth = 0
    h.state.atServiceDelete.length = 0
    twilio.serviceExists = true
    twilio.addResult = {}
    twilio.mgCounter = 0
    installTwilio()
    mockEncryptText.mockImplementation(async (text: string) => ({
      v: 1,
      iv: "iv",
      tag: "tag",
      text: Buffer.from(text).toString("hex"),
    }))
    mockDecryptText.mockImplementation(async (data: { text: string }) =>
      Buffer.from(data.text, "hex").toString(),
    )
    mockCreateInbox.mockImplementation(() => {
      h.state.inboxCounter += 1
      return Promise.resolve({
        inbox: { id: `inbox-${h.state.inboxCounter}` },
        wasCreated: true,
      })
    })
    // Stands in for the connection engine writing the satellite row.
    mockUpsertConnectionRow.mockImplementation(
      (p: {
        workspaceId: string
        inboxId: string
        auth: unknown
        descriptor: { sourceId: string; displayName: string }
        extraConfig: Row
      }) => {
        if (h.state.numbers.some((n) => n.inboxId === p.inboxId)) {
          return Promise.resolve({ id: "conn" })
        }
        h.state.numbers.push({
          id: `sms-${p.inboxId}`,
          workspaceId: p.workspaceId,
          inboxId: p.inboxId,
          auth: p.auth,
          phoneNumber: p.descriptor.sourceId,
          name: p.descriptor.displayName,
          ...p.extraConfig,
        })
        return Promise.resolve({ id: "conn" })
      },
    )
  })

  test("connect creates one service and adds each number", async () => {
    const results = await integrationSmsService.connectTwilioNumbers(
      connectInput(),
    )

    expect(results).toEqual([
      {
        numberSid: "PN1",
        phoneNumber: "+15550000001",
        status: "connected",
        inboxId: "inbox-1",
      },
      {
        numberSid: "PN2",
        phoneNumber: "+15550000002",
        status: "connected",
        inboxId: "inbox-2",
      },
    ])
    expect(calls.filter((c) => c === "POST /Services")).toHaveLength(1)
    expect(calls).toContain("POST /Services/MG1/PhoneNumbers PN1")
    expect(calls).toContain("POST /Services/MG1/PhoneNumbers PN2")
    expect(h.state.services).toHaveLength(1)
    expect(h.state.services[0]).toMatchObject({
      workspaceId: "ws-1",
      accountSid: "AC1",
      messagingServiceSid: "MG1",
      webhookBaseUrl: "https://hooks.test",
    })
    for (const call of mockCreateInbox.mock.calls) {
      expect(call[0].data.channel).toBe("sms")
      expect(call[0].skipQuota).toBe(true)
    }
    expect(mockUpsertConnectionRow.mock.calls[0]?.[0].extraConfig).toEqual({
      serviceId: h.state.services[0]?.id,
      providerNumberId: "PN1",
    })
    expect(h.state.lockKeys[0]).toBe("sms-service:ws-1:AC1")
  })

  test("authTokenEncrypted !== authToken", async () => {
    await integrationSmsService.connectTwilioNumbers(connectInput())
    const { authTokenEncrypted } = (
      h.state.services[0] as { auth: { authTokenEncrypted: string } }
    ).auth
    expect(authTokenEncrypted).not.toBe("secret-token")
    expect(authTokenEncrypted).not.toContain("secret-token")
    const service = h.state.services[0] as never
    expect(await integrationSmsService.decryptAuthToken(service)).toBe(
      "secret-token",
    )
  })

  test("connect with an existing row re-saves the token and recreates a service Twilio no longer has", async () => {
    await integrationSmsService.connectTwilioNumbers(
      connectInput({ numbers: [numbers[0]] }),
    )
    calls.length = 0
    twilio.serviceExists = false

    await integrationSmsService.connectTwilioNumbers(
      connectInput({ authToken: "rotated-token", numbers: [numbers[1]] }),
    )

    expect(h.state.services).toHaveLength(1)
    expect(calls).toContain("POST /Services")
    expect(h.state.services[0]?.messagingServiceSid).toBe("MG2")
    expect(calls).toContain("POST /Services/MG2/PhoneNumbers PN2")
    const service = h.state.services[0] as never
    expect(await integrationSmsService.decryptAuthToken(service)).toBe(
      "rotated-token",
    )
  })

  test("an existing row whose service Twilio still has creates no service", async () => {
    await integrationSmsService.connectTwilioNumbers(
      connectInput({ numbers: [numbers[0]] }),
    )
    calls.length = 0
    await integrationSmsService.connectTwilioNumbers(
      connectInput({ numbers: [numbers[1]] }),
    )
    expect(calls).not.toContain("POST /Services")
    expect(calls).toContain("POST /Services/MG1/PhoneNumbers PN2")
  })

  test("21710 counts as connected", async () => {
    twilio.addResult.PN1 = "21710"
    const results = await integrationSmsService.connectTwilioNumbers(
      connectInput({ numbers: [numbers[0]] }),
    )
    expect(results[0]).toMatchObject({ status: "connected" })
    expect(mockDisconnectInbox).not.toHaveBeenCalled()
  })

  test("21712 -> failed/inOtherService and the inbox is rolled back", async () => {
    twilio.addResult.PN1 = "21712"
    const results = await integrationSmsService.connectTwilioNumbers(
      connectInput({ numbers: [numbers[0], numbers[1]] }),
    )
    expect(results[0]).toEqual({
      numberSid: "PN1",
      phoneNumber: "+15550000001",
      status: "failed",
      reason: "inOtherService",
    })
    expect(results[1]).toMatchObject({ status: "connected" })
    expect(mockDisconnectInbox).toHaveBeenCalledWith(
      expect.objectContaining({ inboxId: "inbox-1", workspaceId: "ws-1" }),
    )
    expect(h.state.numbers.map((n) => n.phoneNumber)).toEqual(["+15550000002"])
  })

  test("another Twilio error -> failed/unknown, rolled back, raw error only logged", async () => {
    twilio.addResult.PN1 = "500"
    const results = await integrationSmsService.connectTwilioNumbers(
      connectInput({ numbers: [numbers[0]] }),
    )
    expect(results[0]).toMatchObject({ status: "failed", reason: "unknown" })
    expect(JSON.stringify(results)).not.toContain("boom")
    expect(mockLogger.error).toHaveBeenCalledWith(
      expect.objectContaining({ err: expect.any(Error) }),
      expect.any(String),
    )
    expect(mockDisconnectInbox).toHaveBeenCalled()
  })

  test("number held by another workspace -> duplicated", async () => {
    h.state.numbers.push({
      id: "other",
      workspaceId: "ws-2",
      serviceId: "svc-other",
      phoneNumber: "+15550000001",
      inboxId: "inbox-x",
    })
    const results = await integrationSmsService.connectTwilioNumbers(
      connectInput({ numbers: [numbers[0], numbers[1]] }),
    )
    expect(results[0]).toEqual({
      numberSid: "PN1",
      phoneNumber: "+15550000001",
      status: "duplicated",
      reason: "duplicated",
    })
    expect(results[1]?.status).toBe("connected")
    expect(calls.some((c) => c.endsWith("PhoneNumbers PN1"))).toBe(false)
  })

  test("reconnect of a held number creates no inbox", async () => {
    await integrationSmsService.connectTwilioNumbers(
      connectInput({ numbers: [numbers[0]] }),
    )
    mockCreateInbox.mockClear()
    calls.length = 0
    twilio.addResult.PN1 = "21710"

    const results = await integrationSmsService.connectTwilioNumbers(
      connectInput({ authToken: "rotated", numbers: [numbers[0]] }),
    )

    expect(results).toEqual([
      {
        numberSid: "PN1",
        phoneNumber: "+15550000001",
        status: "connected",
        inboxId: "inbox-1",
        alreadyConnected: true,
      },
    ])
    expect(mockCreateInbox).not.toHaveBeenCalled()
    expect(calls).toContain("POST /Services/MG1/PhoneNumbers PN1")
    expect(h.state.numbers).toHaveLength(1)
  })

  test("service created in this call with no connected number is deleted", async () => {
    twilio.addResult.PN1 = "21712"
    const results = await integrationSmsService.connectTwilioNumbers(
      connectInput({ numbers: [numbers[0]] }),
    )
    expect(results[0]?.status).toBe("failed")
    expect(calls).toContain("DELETE /Services/MG1")
    expect(h.state.services).toHaveLength(0)
  })

  test("a failed rollback keeps the new service its number still references and still returns the results", async () => {
    twilio.addResult.PN1 = "21712"
    // The rollback transaction fails: the number row stays (a real rollback
    // undoes its delete), still referencing the service created by this call.
    mockDisconnectInbox.mockImplementationOnce(
      ({ inboxId }: { inboxId: string }) => {
        h.state.numbers.push({
          id: `sms-${inboxId}`,
          workspaceId: "ws-1",
          inboxId,
          serviceId: h.state.services[0]?.id,
          phoneNumber: "+15550000001",
        })
        return Promise.reject(new Error("db blip"))
      },
    )

    const results = await integrationSmsService.connectTwilioNumbers(
      connectInput({ numbers: [numbers[0]] }),
    )

    expect(results).toEqual([
      {
        numberSid: "PN1",
        phoneNumber: "+15550000001",
        status: "failed",
        reason: "inOtherService",
      },
    ])
    expect(h.state.services).toHaveLength(1)
    expect(calls).not.toContain("DELETE /Services/MG1")
  })

  test("two concurrent connects create one Twilio service", async () => {
    await Promise.all([
      integrationSmsService.connectTwilioNumbers(
        connectInput({ numbers: [numbers[0]] }),
      ),
      integrationSmsService.connectTwilioNumbers(
        connectInput({ numbers: [numbers[1]] }),
      ),
    ])
    expect(calls.filter((c) => c === "POST /Services")).toHaveLength(1)
    expect(h.state.services).toHaveLength(1)
    expect(h.state.numbers).toHaveLength(2)
  })

  test("disconnect of the last number deletes the Twilio service and the row", async () => {
    await integrationSmsService.connectTwilioNumbers(
      connectInput({ numbers: [numbers[0]] }),
    )
    calls.length = 0
    const row = h.state.numbers[0] as { id: string }

    await integrationSmsService.disconnect({
      workspaceId: "ws-1",
      id: row.id,
      ownerId: "owner-1",
    })

    expect(calls).toEqual([
      "DELETE /Services/MG1/PhoneNumbers/PN1",
      "DELETE /Services/MG1",
    ])
    expect(h.state.numbers).toHaveLength(0)
    expect(h.state.services).toHaveLength(0)
    expect(mockDisconnectInbox).toHaveBeenCalledWith(
      expect.objectContaining({ inboxId: "inbox-1" }),
    )
  })

  test("the Twilio service delete runs after the number delete committed, outside a transaction, before the service row goes", async () => {
    await integrationSmsService.connectTwilioNumbers(
      connectInput({ numbers: [numbers[0]] }),
    )
    h.state.atServiceDelete.length = 0
    const row = h.state.numbers[0] as { id: string }

    await integrationSmsService.disconnect({
      workspaceId: "ws-1",
      id: row.id,
      ownerId: "owner-1",
    })

    expect(h.state.atServiceDelete).toEqual([
      { txDepth: 0, numbers: 0, services: 1 },
    ])
    expect(h.state.services).toHaveLength(0)
  })

  test("deleteEmptyServices and the created-but-nothing-connected cleanup call Twilio outside a transaction, before the row delete", async () => {
    twilio.addResult.PN1 = "21712"
    await integrationSmsService.connectTwilioNumbers(
      connectInput({ numbers: [numbers[0]] }),
    )
    h.state.services.push({
      id: "svc-empty",
      workspaceId: "ws-1",
      accountSid: "AC2",
      messagingServiceSid: "MG9",
      auth: {
        authType: "custom",
        provider: "twilio",
        accountSid: "AC2",
        authTokenEncrypted: JSON.stringify(await mockEncryptText("t2")),
      },
    })
    await integrationSmsService.deleteEmptyServices({ workspaceId: "ws-1" })

    expect(h.state.atServiceDelete).toHaveLength(2)
    expect(h.state.atServiceDelete[0]).toMatchObject({
      txDepth: 0,
      services: 1,
    })
    expect(h.state.atServiceDelete[1]).toEqual({
      txDepth: 0,
      numbers: 0,
      services: 1,
    })
    expect(h.state.services).toHaveLength(0)
  })

  test("reconnecting a held number revives its connection through upsertConnectionRow on the existing inbox", async () => {
    await integrationSmsService.connectTwilioNumbers(
      connectInput({ numbers: [numbers[0]] }),
    )
    mockUpsertConnectionRow.mockClear()
    mockCreateInbox.mockClear()
    mockFindByProviderSourceId.mockResolvedValueOnce({
      id: "conn-1",
      status: "disconnected",
    } as never)

    const results = await integrationSmsService.connectTwilioNumbers(
      connectInput({ numbers: [numbers[0]] }),
    )

    expect(results[0]).toMatchObject({
      status: "connected",
      inboxId: "inbox-1",
      alreadyConnected: true,
    })
    expect(mockCreateInbox).not.toHaveBeenCalled()
    expect(mockUpsertConnectionRow).toHaveBeenCalledTimes(1)
    expect(mockUpsertConnectionRow.mock.calls[0]?.[0]).toMatchObject({
      provider: "sms",
      inboxId: "inbox-1",
      existing: { id: "conn-1" },
      extraConfig: { providerNumberId: "PN1" },
    })
  })

  test("recreating a missing Messaging Service puts the other held numbers back in the pool", async () => {
    await integrationSmsService.connectTwilioNumbers(connectInput())
    calls.length = 0
    twilio.serviceExists = false
    twilio.addResult.PN1 = "21710"

    await integrationSmsService.connectTwilioNumbers(
      connectInput({ numbers: [numbers[1]] }),
    )

    expect(h.state.services[0]?.messagingServiceSid).toBe("MG2")
    expect(calls).toContain("POST /Services/MG2/PhoneNumbers PN1")
    expect(calls).toContain("POST /Services/MG2/PhoneNumbers PN2")
  })

  test("a failed re-add after a recreate is logged and does not stop the connect", async () => {
    await integrationSmsService.connectTwilioNumbers(connectInput())
    twilio.serviceExists = false
    twilio.addResult.PN1 = "500"

    const results = await integrationSmsService.connectTwilioNumbers(
      connectInput({ numbers: [numbers[1]] }),
    )

    expect(results[0]?.status).toBe("connected")
    expect(mockLogger.error).toHaveBeenCalled()
  })

  test("a disconnect waiting for the lock uses the service a concurrent connect recreated", async () => {
    await integrationSmsService.connectTwilioNumbers(connectInput())
    calls.length = 0
    h.state.lockKeys.length = 0
    twilio.serviceExists = false
    const row = h.state.numbers[0] as { id: string }

    await Promise.all([
      integrationSmsService.connectTwilioNumbers(
        connectInput({ authToken: "rotated", numbers: [numbers[1]] }),
      ),
      integrationSmsService.disconnect({
        workspaceId: "ws-1",
        id: row.id,
        ownerId: "owner-1",
      }),
    ])

    expect(calls).toContain("DELETE /Services/MG2/PhoneNumbers/PN1")
    expect(calls).not.toContain("DELETE /Services/MG1")
    expect(calls).not.toContain("DELETE /Services/MG2")
    expect(calls).not.toContain("DELETE /Services/MG1/PhoneNumbers/PN1")
    expect(h.state.services).toHaveLength(1)
    expect(h.state.services[0]?.messagingServiceSid).toBe("MG2")
    expect(h.state.lockKeys).toEqual([
      "sms-service:ws-1:AC1",
      "sms-service:ws-1:AC1",
    ])
  })

  test("deleteEmptyServices takes the service lock and reads the row again under it", async () => {
    await integrationSmsService.connectTwilioNumbers(
      connectInput({ numbers: [numbers[0]] }),
    )
    h.state.numbers.length = 0
    h.state.lockKeys.length = 0

    await integrationSmsService.deleteEmptyServices({ workspaceId: "ws-1" })

    expect(h.state.lockKeys).toEqual(["sms-service:ws-1:AC1"])
    expect(h.state.services).toHaveLength(0)
  })

  test("disconnect keeps the service while another number remains", async () => {
    await integrationSmsService.connectTwilioNumbers(connectInput())
    calls.length = 0
    const row = h.state.numbers[0] as { id: string }

    await integrationSmsService.disconnect({
      workspaceId: "ws-1",
      id: row.id,
      ownerId: "owner-1",
    })

    expect(calls).toEqual(["DELETE /Services/MG1/PhoneNumbers/PN1"])
    expect(h.state.numbers).toHaveLength(1)
    expect(h.state.services).toHaveLength(1)
  })

  test("a failed pool removal is logged and the disconnect continues", async () => {
    await integrationSmsService.connectTwilioNumbers(
      connectInput({ numbers: [numbers[0]] }),
    )
    server.use(
      http.delete(`${SERVICES}/:sid/PhoneNumbers/:pn`, () =>
        HttpResponse.json({ message: "down" }, { status: 500 }),
      ),
    )
    const row = h.state.numbers[0] as { id: string }

    await integrationSmsService.disconnect({
      workspaceId: "ws-1",
      id: row.id,
      ownerId: "owner-1",
    })

    expect(mockLogger.warn).toHaveBeenCalled()
    expect(h.state.numbers).toHaveLength(0)
  })

  test("connect and disconnect never POST to IncomingPhoneNumbers", async () => {
    await integrationSmsService.connectTwilioNumbers(connectInput())
    for (const row of [...h.state.numbers] as { id: string }[]) {
      await integrationSmsService.disconnect({
        workspaceId: "ws-1",
        id: row.id,
        ownerId: "owner-1",
      })
    }
    expect(forbidden).toEqual([])
  })

  test("deleteEmptyServices deletes only services without numbers and never throws", async () => {
    await integrationSmsService.connectTwilioNumbers(
      connectInput({ numbers: [numbers[0]] }),
    )
    // A second service (other account) whose numbers were all torn down.
    h.state.services.push({
      id: "svc-empty",
      workspaceId: "ws-1",
      accountSid: "AC2",
      messagingServiceSid: "MG9",
      auth: {
        authType: "custom",
        provider: "twilio",
        accountSid: "AC2",
        authTokenEncrypted: JSON.stringify(await mockEncryptText("t2")),
      },
    })
    calls.length = 0

    await integrationSmsService.deleteEmptyServices({ workspaceId: "ws-1" })

    expect(calls).toEqual(["DELETE /Services/MG9"])
    expect(h.state.services.map((s) => s.id)).not.toContain("svc-empty")
    expect(h.state.services).toHaveLength(1)

    server.use(http.delete(`${SERVICES}/:sid`, () => HttpResponse.error()))
    h.state.numbers.length = 0
    await expect(
      integrationSmsService.deleteEmptyServices({ workspaceId: "ws-1" }),
    ).resolves.toBeUndefined()
    expect(h.state.services).toHaveLength(0)
  })
})
