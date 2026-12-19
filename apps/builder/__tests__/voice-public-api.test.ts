// @vitest-environment node
import { beforeAll, beforeEach, describe, expect, test, vi } from "vitest"

type CapturedProcedure = {
  route: {
    method: string
    path: string
    tags: string[]
    successStatus?: number
  }
  errors?: Record<string, { status?: number }>
  handler?: (...args: any[]) => any
}

const { orpcMock, capturedProcedures, scopes } = vi.hoisted(() => {
  const capturedProcedures: CapturedProcedure[] = []
  const scopes: string[] = []
  const makeProcedure = (route: CapturedProcedure["route"]) => {
    const record: CapturedProcedure = { route }
    capturedProcedures.push(record)
    const chain: Record<string, unknown> = {}
    for (const name of ["input", "output"]) {
      chain[name] = vi.fn(() => chain)
    }
    chain.errors = vi.fn((errors: CapturedProcedure["errors"]) => {
      record.errors = errors
      return chain
    })
    chain.handler = vi.fn((fn: (...args: any[]) => any) => {
      record.handler = fn
      return { handler: fn }
    })
    return chain
  }
  const api = { route: vi.fn((config: never) => makeProcedure(config)) }
  return {
    capturedProcedures,
    scopes,
    orpcMock: {
      workspaceTokenAuthAPIForScope: vi.fn((scope: string) => {
        scopes.push(scope)
        return api
      }),
    },
  }
})
vi.mock("@/orpc", () => orpcMock)

const twilio = vi.hoisted(() => ({
  listTwilioIncomingNumbers: vi.fn(),
  configureTwilioNumber: vi.fn(async () => undefined),
  restoreTwilioNumber: vi.fn(async () => undefined),
  restoreVoiceNumber: vi.fn(async () => "restored"),
}))
vi.mock("@chatbotx.io/integration-voice", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  ...twilio,
}))

const services = vi.hoisted(() => ({
  voice: {
    connectTwilioNumbers: vi.fn(),
    connectAudioCodesNumbers: vi.fn(),
    listByWorkspace: vi.fn(async () => [] as unknown[]),
    findByIdForWorkspace: vi.fn(),
    decryptTwilioAuthToken: vi.fn(async () => "secret-token"),
    disconnect: vi.fn(async () => undefined),
  },
  endpoint: {
    find: vi.fn(),
    regenerate: vi.fn(),
  },
  workspace: {
    findById: vi.fn(async () => ({ ownerId: "owner1" })),
    findOrFail: vi.fn(async () => ({ ownerId: "owner1" })),
  },
  user: { recordConnectionAuthorization: vi.fn(async () => undefined) },
  audit: { record: vi.fn(async () => undefined) },
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))
vi.mock("@chatbotx.io/business", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  voiceIntegrationService: services.voice,
  voiceAudioCodesEndpointService: services.endpoint,
  workspaceService: services.workspace,
  userService: services.user,
}))
vi.mock("@chatbotx.io/business/audit", () => ({
  auditService: services.audit,
}))
vi.mock("@/lib/log", () => ({ logger: services.logger }))
vi.mock("@/lib/oauth-broker", () => ({
  buildBrokerCallbackUrl: (path: string) => `https://hooks.test${path}`,
}))
vi.mock("@/lib/tenant/request-tenant", () => ({
  resolveRequestTenantId: vi.fn(async () => "1"),
}))
vi.mock("@/features/connections/lib/connect-flow", () => ({
  assertChannelCreatable: vi.fn(async () => undefined),
}))
vi.mock("@/features/channel-connect/lib/resolve-connect-owner", () => ({
  resolveConnectOwnerId: vi.fn(async () => "owner1"),
}))

const SECRET_PATTERN = /secret-token|authTokenEncrypted|"auth"/i
const INBOX_1_VOICE_URL = /\/integrations\/voice\/twilio\/inbox-1\/voice$/
const INBOX_1_STATUS_URL = /\/integrations\/voice\/twilio\/inbox-1\/status$/

const twilioNumber = (sid: string, phoneNumber: string, overrides = {}) => ({
  sid,
  phoneNumber,
  friendlyName: phoneNumber,
  voiceCapable: true,
  voiceUrl: null,
  voiceMethod: null,
  statusCallback: null,
  statusCallbackMethod: null,
  voiceApplicationSid: null,
  trunkSid: null,
  smsCapable: false,
  mmsCapable: false,
  smsUrl: null,
  smsApplicationSid: null,
  ...overrides,
})

const row = {
  id: "10",
  inboxId: "20",
  workspaceId: "w1",
  name: "Main line",
  provider: "twilio",
  phoneNumber: "+15550000001",
  providerNumberId: "PN1",
  previousVoiceConfig: {
    voiceUrl: "https://old.example/voice",
    voiceMethod: "POST",
    statusCallback: null,
    statusCallbackMethod: null,
    voiceApplicationSid: null,
  },
  auth: {
    authType: "custom",
    provider: "twilio",
    accountSid: "AC1",
    authTokenEncrypted: "{}",
    webhookBaseUrl: "https://hooks.test",
  },
  createdAt: new Date("2026-01-01"),
  updatedAt: new Date("2026-01-01"),
}

const ctx = { context: { workspace: { id: "w1" } } }
const find = (method: string, path: string) => {
  const p = capturedProcedures.find(
    (c) => c.route.method === method && c.route.path === path,
  )
  if (!p?.handler) {
    throw new Error(`no ${method} ${path}`)
  }
  return p as Required<CapturedProcedure>
}

describe("voice public api", () => {
  beforeAll(async () => {
    await import("@/features/integration-voice/api/public")
  }, 120_000)
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test("uses the channels scope, the Channels tag and declares errors on every route", () => {
    expect(scopes).toEqual(["channels"])
    expect(
      capturedProcedures.map((p) => `${p.route.method} ${p.route.path}`),
    ).toEqual([
      "POST /v1/voice-channels/twilio/numbers",
      "POST /v1/voice-channels/twilio",
      "GET /v1/voice-channels",
      "DELETE /v1/voice-channels/{id}",
      "POST /v1/voice-channels/audiocodes",
      "GET /v1/voice-channels/audiocodes/endpoint",
      "POST /v1/voice-channels/audiocodes/token",
    ])
    for (const p of capturedProcedures) {
      expect(p.errors).toBeDefined()
      expect(p.route.tags).toEqual(["Channels"])
    }
    expect(find("DELETE", "/v1/voice-channels/{id}").route.successStatus).toBe(
      204,
    )
  })

  test.each([
    [false, 1],
    [true, 0],
  ])("a failed Twilio configure (reconnect=%s) restores the previous config %i time(s)", async (reconnect, restores) => {
    twilio.listTwilioIncomingNumbers.mockResolvedValue([
      twilioNumber("PN1", "+15550000001"),
    ])
    twilio.configureTwilioNumber.mockRejectedValueOnce(new Error("timeout"))
    let thrown: unknown = null
    services.voice.connectTwilioNumbers.mockImplementation(
      async (input: any) => {
        try {
          await input.onNumberConnected({
            integrationId: "int-1",
            inboxId: "inbox-1",
            numberSid: "PN1",
            reconnect,
          })
        } catch (error) {
          thrown = error
        }
        return [{ phoneNumber: "+15550000001", status: "failed" }]
      },
    )

    await find("POST", "/v1/voice-channels/twilio").handler({
      ...ctx,
      input: {
        accountSid: "AC1",
        authToken: "secret-token",
        numberSids: ["PN1"],
      },
    })

    // The configure error still reaches the service, which rolls back.
    expect(thrown).toBeInstanceOf(Error)
    expect(twilio.restoreTwilioNumber).toHaveBeenCalledTimes(restores)
    if (restores) {
      expect(twilio.restoreTwilioNumber).toHaveBeenCalledWith(
        { accountSid: "AC1", authToken: "secret-token" },
        "PN1",
        {
          voiceUrl: null,
          voiceMethod: null,
          statusCallback: null,
          statusCallbackMethod: null,
          voiceApplicationSid: null,
        },
      )
    }
  })

  test("connectTwilio configures each number with the voice and status URLs of its inbox", async () => {
    twilio.listTwilioIncomingNumbers.mockResolvedValue([
      twilioNumber("PN1", "+15550000001"),
      twilioNumber("PN2", "+15550000002"),
      twilioNumber("PN3", "+15550000003"),
    ])
    services.voice.connectTwilioNumbers.mockImplementation(
      async (input: any) => {
        const results: unknown[] = []
        for (const [index, number] of input.numbers.entries()) {
          const inboxId = `inbox-${index + 1}`
          await input.onNumberConnected({
            integrationId: `int-${index + 1}`,
            inboxId,
            numberSid: number.sid,
            reconnect: false,
          })
          results.push({
            phoneNumber: number.phoneNumber,
            status: "connected",
            inboxId,
          })
        }
        return results
      },
    )

    const out = await find("POST", "/v1/voice-channels/twilio").handler({
      ...ctx,
      input: {
        accountSid: "AC1",
        authToken: "secret-token",
        numberSids: ["PN1", "PN2"],
      },
    })

    expect(services.voice.connectTwilioNumbers).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "w1",
        ownerId: "owner1",
        accountSid: "AC1",
        authToken: "secret-token",
        webhookBaseUrl: "https://hooks.test",
      }),
    )
    expect(twilio.configureTwilioNumber).toHaveBeenCalledTimes(2)
    expect(twilio.configureTwilioNumber).toHaveBeenNthCalledWith(
      1,
      { accountSid: "AC1", authToken: "secret-token" },
      "PN1",
      {
        voiceUrl: expect.stringMatching(INBOX_1_VOICE_URL),
        statusCallback: expect.stringMatching(INBOX_1_STATUS_URL),
      },
    )
    expect(twilio.configureTwilioNumber).toHaveBeenNthCalledWith(
      2,
      { accountSid: "AC1", authToken: "secret-token" },
      "PN2",
      {
        voiceUrl: "https://hooks.test/integrations/voice/twilio/inbox-2/voice",
        statusCallback:
          "https://hooks.test/integrations/voice/twilio/inbox-2/status",
      },
    )
    expect(
      out.data.map((r: { status: string; reason: string | null }) => [
        r.status,
        r.reason,
      ]),
    ).toEqual([
      ["connected", null],
      ["connected", null],
    ])
    expect(JSON.stringify(out)).not.toMatch(SECRET_PATTERN)
  })

  test("connectTwilio rejects invalid credentials with a typed 422 TWILIO_AUTH_FAILED", async () => {
    const { TwilioAuthError } = await import("@chatbotx.io/integration-voice")
    twilio.listTwilioIncomingNumbers.mockRejectedValue(new TwilioAuthError())

    const connect = find("POST", "/v1/voice-channels/twilio")
    await expect(
      connect.handler({
        ...ctx,
        input: { accountSid: "AC1", authToken: "bad", numberSids: ["PN1"] },
      }),
    ).rejects.toMatchObject({ code: "TWILIO_AUTH_FAILED", httpStatusCode: 422 })
    expect(connect.errors.TWILIO_AUTH_FAILED?.status).toBe(422)
    expect(services.voice.connectTwilioNumbers).not.toHaveBeenCalled()

    const list = find("POST", "/v1/voice-channels/twilio/numbers")
    await expect(
      list.handler({ ...ctx, input: { accountSid: "AC1", authToken: "bad" } }),
    ).rejects.toMatchObject({ code: "TWILIO_AUTH_FAILED", httpStatusCode: 422 })
    expect(list.errors.TWILIO_AUTH_FAILED?.status).toBe(422)
  })

  test("listTwilioNumbers marks a number with a voiceUrl as inUseBy", async () => {
    twilio.listTwilioIncomingNumbers.mockResolvedValue([
      twilioNumber("PN1", "+15550000001", {
        voiceUrl: "https://other.example/voice",
      }),
      twilioNumber("PN2", "+15550000002"),
    ])
    services.voice.listByWorkspace.mockResolvedValue([
      { ...row, phoneNumber: "+15550000002", inboxId: "77" },
    ])

    const out = await find("POST", "/v1/voice-channels/twilio/numbers").handler(
      { ...ctx, input: { accountSid: "AC1", authToken: "secret-token" } },
    )

    expect(out.data).toEqual([
      expect.objectContaining({
        sid: "PN1",
        inUseBy: "https://other.example/voice",
        connectedInboxId: null,
      }),
      expect.objectContaining({
        sid: "PN2",
        inUseBy: null,
        connectedInboxId: "77",
      }),
    ])
    expect(JSON.stringify(out)).not.toMatch(SECRET_PATTERN)
  })

  test("list never returns auth or the Auth Token", async () => {
    services.voice.listByWorkspace.mockResolvedValue([row])
    const out = await find("GET", "/v1/voice-channels").handler(ctx)
    expect(out.data).toEqual([
      expect.objectContaining({
        id: "10",
        inboxId: "20",
        phoneNumber: "+15550000001",
      }),
    ])
    expect(JSON.stringify(out)).not.toMatch(SECRET_PATTERN)
  })

  test("disconnect restores the number's previous Twilio config through the shared helper, then removes the channel", async () => {
    services.voice.findByIdForWorkspace.mockResolvedValue(row)

    await find("DELETE", "/v1/voice-channels/{id}").handler({
      ...ctx,
      input: { id: "10" },
    })

    // The same helper workspace teardown runs via the integration disconnect.
    expect(twilio.restoreVoiceNumber).toHaveBeenCalledWith({
      auth: row.auth,
      number: {
        provider: "twilio",
        providerNumberId: "PN1",
        previousVoiceConfig: row.previousVoiceConfig,
      },
      log: { workspaceId: "w1", integrationId: "10" },
    })
    expect(twilio.restoreVoiceNumber.mock.invocationCallOrder[0]).toBeLessThan(
      services.voice.disconnect.mock.invocationCallOrder[0] ?? 0,
    )
    expect(services.voice.disconnect).toHaveBeenCalledWith({
      workspaceId: "w1",
      id: "10",
      inboxId: "20",
      ownerId: "owner1",
    })
  })

  test("disconnect still removes the channel when the restore fails", async () => {
    services.voice.findByIdForWorkspace.mockResolvedValue({
      ...row,
      previousVoiceConfig: null,
    })
    twilio.restoreVoiceNumber.mockResolvedValueOnce("failed")

    await find("DELETE", "/v1/voice-channels/{id}").handler({
      ...ctx,
      input: { id: "10" },
    })

    expect(twilio.restoreVoiceNumber).toHaveBeenCalledWith(
      expect.objectContaining({
        number: expect.objectContaining({ previousVoiceConfig: null }),
      }),
    )
    expect(services.voice.disconnect).toHaveBeenCalled()
  })

  test("disconnect of an unknown id is a 404", async () => {
    services.voice.findByIdForWorkspace.mockResolvedValue(null)
    await expect(
      find("DELETE", "/v1/voice-channels/{id}").handler({
        ...ctx,
        input: { id: "99" },
      }),
    ).rejects.toMatchObject({ code: "notFound" })
    expect(services.voice.findByIdForWorkspace).toHaveBeenCalledWith({
      id: "99",
      workspaceId: "w1",
    })
    expect(services.voice.disconnect).not.toHaveBeenCalled()
  })

  test("disconnect over the API audits with the token's actor (no explicit user)", async () => {
    services.voice.findByIdForWorkspace.mockResolvedValue(row)
    await find("DELETE", "/v1/voice-channels/{id}").handler({
      ...ctx,
      input: { id: "10" },
    })
    expect(services.audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "disconnect",
        workspaceId: "w1",
        userId: undefined,
      }),
    )
  })

  test("connectTwilio never connects a SIP-trunk number and reports a reason code per number", async () => {
    twilio.listTwilioIncomingNumbers.mockResolvedValue([
      twilioNumber("PN1", "+15550000001"),
      twilioNumber("PN2", "+15550000002", { trunkSid: "TK1" }),
      twilioNumber("PN3", "+15550000003", { voiceCapable: false }),
      twilioNumber("PN4", "+15550000004"),
      twilioNumber("PN5", "+15550000005"),
    ])
    services.voice.connectTwilioNumbers.mockResolvedValue([
      { phoneNumber: "+15550000001", status: "duplicated" },
      {
        phoneNumber: "+15550000004",
        status: "failed",
        error: 'duplicate key value violates "IntegrationVoice_secret"',
      },
      { phoneNumber: "+15550000005", status: "connected", inboxId: "i5" },
    ])

    const out = await find("POST", "/v1/voice-channels/twilio").handler({
      ...ctx,
      input: {
        accountSid: "AC1",
        authToken: "secret-token",
        numberSids: ["PN1", "PN2", "PN3", "PN4", "PN5", "PN404"],
      },
    })

    const call = services.voice.connectTwilioNumbers.mock.calls[0]?.[0] as {
      numbers: Array<{ sid: string }>
    }
    expect(call.numbers.map((n) => n.sid)).toEqual(["PN1", "PN4", "PN5"])
    expect(out.data).toEqual([
      expect.objectContaining({
        numberSid: "PN1",
        status: "duplicated",
        reason: "duplicated",
      }),
      expect.objectContaining({
        numberSid: "PN2",
        status: "failed",
        reason: "trunkAttached",
        inboxId: null,
      }),
      expect.objectContaining({
        numberSid: "PN3",
        status: "failed",
        reason: "notVoiceCapable",
      }),
      expect.objectContaining({
        numberSid: "PN4",
        status: "failed",
        reason: "unknown",
      }),
      expect.objectContaining({
        numberSid: "PN5",
        status: "connected",
        reason: null,
        inboxId: "i5",
      }),
      expect.objectContaining({
        numberSid: "PN404",
        status: "failed",
        reason: "notFound",
        phoneNumber: null,
      }),
    ])
    expect(JSON.stringify(out)).not.toContain("IntegrationVoice_secret")
    expect(out.data[0]).not.toHaveProperty("error")
  })

  test("previous config: only this deployment's voice URL is treated as ours", async () => {
    const { toPreviousVoiceConfig } = await import(
      "@/features/integration-voice/lib/connect-twilio"
    )
    const own = toPreviousVoiceConfig(
      twilioNumber("PN1", "+1", {
        voiceUrl: "https://hooks.test/integrations/voice/twilio/5/voice",
        voiceMethod: "POST",
      }),
      "https://hooks.test",
    )
    expect(own.voiceUrl).toBeNull()
    expect(own.voiceMethod).toBeNull()

    const otherDeployment = toPreviousVoiceConfig(
      twilioNumber("PN1", "+1", {
        voiceUrl:
          "https://other-chatbotx.example/integrations/voice/twilio/5/voice",
        voiceMethod: "POST",
      }),
      "https://hooks.test",
    )
    expect(otherDeployment).toMatchObject({
      voiceUrl:
        "https://other-chatbotx.example/integrations/voice/twilio/5/voice",
      voiceMethod: "POST",
    })
  })
})

describe("voice public api: audiocodes", () => {
  beforeAll(async () => {
    await import("@/features/integration-voice/api/public")
  }, 120_000)
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test("connectAudioCodes returns per-number results and the token once", async () => {
    services.voice.connectAudioCodesNumbers.mockResolvedValueOnce({
      results: [
        { phoneNumber: "+15551234567", status: "connected", inboxId: "i1" },
        { phoneNumber: "+15551234568", status: "duplicated" },
      ],
      endpoint: {
        created: true,
        token: "cbx_voice_abc",
        tokenPrefix: "cbx_voice_ab",
      },
    })
    const connect = find("POST", "/v1/voice-channels/audiocodes")
    const first = await connect.handler({
      ...ctx,
      input: { phoneNumbers: ["+15551234567", "+15551234568", "+15551234567"] },
    })
    expect(services.voice.connectAudioCodesNumbers).toHaveBeenCalledWith({
      workspaceId: "w1",
      ownerId: "owner1",
      phoneNumbers: ["+15551234567", "+15551234568"],
    })
    expect(first.data).toEqual([
      {
        phoneNumber: "+15551234567",
        status: "connected",
        inboxId: "i1",
        reason: null,
      },
      {
        phoneNumber: "+15551234568",
        status: "duplicated",
        inboxId: null,
        reason: "duplicated",
      },
    ])
    expect(first.endpoint).toEqual({
      botUrl: "https://hooks.test/integrations/voice/audiocodes/w1",
      tokenPrefix: "cbx_voice_ab",
      token: "cbx_voice_abc",
    })
    expect(services.audit.record).toHaveBeenCalledTimes(1)

    services.voice.connectAudioCodesNumbers.mockResolvedValueOnce({
      results: [
        {
          phoneNumber: "+15551234567",
          status: "connected",
          inboxId: "i1",
          alreadyConnected: true,
        },
      ],
      endpoint: { created: false, tokenPrefix: "cbx_voice_ab" },
    })
    const second = await connect.handler({
      ...ctx,
      input: { phoneNumbers: ["+15551234567"] },
    })
    expect(second.endpoint.token).toBeNull()
    expect(second.endpoint.tokenPrefix).toBe("cbx_voice_ab")
    expect(second.data).toEqual([
      {
        phoneNumber: "+15551234567",
        status: "connected",
        inboxId: "i1",
        reason: null,
      },
    ])
    // Connecting a number the workspace already holds is not audited again.
    expect(services.audit.record).toHaveBeenCalledTimes(1)
  })

  test("connectAudioCodes with nothing connected returns the existing endpoint or null", async () => {
    services.voice.connectAudioCodesNumbers.mockResolvedValue({
      results: [{ phoneNumber: "+15551234567", status: "failed" }],
      endpoint: null,
    })
    services.endpoint.find.mockResolvedValueOnce(null)
    const connect = find("POST", "/v1/voice-channels/audiocodes")
    const none = await connect.handler({
      ...ctx,
      input: { phoneNumbers: ["+15551234567"] },
    })
    expect(none.endpoint).toBeNull()
    services.endpoint.find.mockResolvedValueOnce({
      tokenPrefix: "cbx_voice_ab",
      tokenHash: "h",
    })
    const some = await connect.handler({
      ...ctx,
      input: { phoneNumbers: ["+15551234567"] },
    })
    expect(some.endpoint).toEqual({
      botUrl: "https://hooks.test/integrations/voice/audiocodes/w1",
      tokenPrefix: "cbx_voice_ab",
      token: null,
    })
  })

  test("rejects a non-E.164 number with a validation error", async () => {
    const { connectAudioCodesRequest } = await import(
      "@/features/integration-voice/schema/request"
    )
    for (const bad of ["15551234567", "+0555", "abc", "+1 555 123"]) {
      expect(
        connectAudioCodesRequest.safeParse({ phoneNumbers: [bad] }).success,
      ).toBe(false)
    }
    expect(
      connectAudioCodesRequest.safeParse({ phoneNumbers: [] }).success,
    ).toBe(false)
    expect(
      connectAudioCodesRequest.safeParse({ phoneNumbers: ["+15551234567"] })
        .success,
    ).toBe(true)
  })

  test("getAudioCodesEndpoint is 404 before any connect and never returns the token", async () => {
    const get = find("GET", "/v1/voice-channels/audiocodes/endpoint")
    services.endpoint.find.mockResolvedValueOnce(null)
    await expect(get.handler(ctx)).rejects.toMatchObject({ code: "notFound" })
    services.endpoint.find.mockResolvedValueOnce({
      tokenPrefix: "cbx_voice_ab",
      tokenHash: "SECRETHASH",
    })
    const out = await get.handler(ctx)
    expect(out.data).toEqual({
      botUrl: "https://hooks.test/integrations/voice/audiocodes/w1",
      tokenPrefix: "cbx_voice_ab",
      token: null,
    })
    expect(JSON.stringify(out)).not.toContain("SECRETHASH")
  })

  test("regenerateAudioCodesToken returns a new token and audits; 404 without an endpoint", async () => {
    const regen = find("POST", "/v1/voice-channels/audiocodes/token")
    services.endpoint.regenerate.mockResolvedValueOnce(null)
    await expect(regen.handler(ctx)).rejects.toMatchObject({ code: "notFound" })
    expect(services.audit.record).not.toHaveBeenCalled()
    services.endpoint.regenerate.mockResolvedValueOnce({
      token: "cbx_voice_new",
      tokenPrefix: "cbx_voice_ne",
    })
    const out = await regen.handler(ctx)
    expect(out.data).toEqual({
      botUrl: "https://hooks.test/integrations/voice/audiocodes/w1",
      tokenPrefix: "cbx_voice_ne",
      token: "cbx_voice_new",
    })
    expect(services.audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: "w1", action: "update" }),
    )
  })

  // Endpoint removal with the last number is proven at service level:
  // packages/business/__tests__/voice-audiocodes-disconnect.test.ts (Task 3).
  test("getAudioCodesEndpoint is NOT_FOUND when the service finds no endpoint", async () => {
    services.endpoint.find.mockResolvedValueOnce(null)
    await expect(
      find("GET", "/v1/voice-channels/audiocodes/endpoint").handler(ctx),
    ).rejects.toMatchObject({ code: "notFound" })
    expect(services.endpoint.find).toHaveBeenCalledWith({ workspaceId: "w1" })
  })

  // "The old token fails verify" is covered by the service DB test
  // packages/business/__tests__/voice-audiocodes-endpoint.test.ts; here the
  // handler must call regenerate and return its token.
  test("regenerate calls the service and returns its new token", async () => {
    services.endpoint.regenerate.mockResolvedValueOnce({
      token: "cbx_voice_new2",
      tokenPrefix: "cbx_voice_ne",
    })
    const out = await find(
      "POST",
      "/v1/voice-channels/audiocodes/token",
    ).handler(ctx)
    expect(services.endpoint.regenerate).toHaveBeenCalledWith({
      workspaceId: "w1",
    })
    expect(out.data.token).toBe("cbx_voice_new2")
  })

  test("a read_only token is refused on both AudioCodes write routes", async () => {
    const { isReadOnlyTokenAllowedMethod } = await import(
      "@/lib/workspace/authorize-workspace-access"
    )
    expect(
      isReadOnlyTokenAllowedMethod("POST", "/v1/voice-channels/audiocodes"),
    ).toBe(false)
    expect(
      isReadOnlyTokenAllowedMethod(
        "POST",
        "/v1/voice-channels/audiocodes/token",
      ),
    ).toBe(false)
    expect(
      isReadOnlyTokenAllowedMethod(
        "GET",
        "/v1/voice-channels/audiocodes/endpoint",
      ),
    ).toBe(true)
  })
})
