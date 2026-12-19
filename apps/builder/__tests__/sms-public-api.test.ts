// @vitest-environment node
import { beforeAll, beforeEach, describe, expect, test, vi } from "vitest"

type CapturedProcedure = {
  route: {
    method: string
    path: string
    tags: string[]
    description?: string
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

const twilio = vi.hoisted(() => ({ listTwilioIncomingNumbers: vi.fn() }))
vi.mock("@chatbotx.io/twilio", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  ...twilio,
}))

const services = vi.hoisted(() => ({
  sms: {
    connectTwilioNumbers: vi.fn(),
    listByWorkspace: vi.fn(async () => [] as unknown[]),
    findByIdForWorkspace: vi.fn(),
    disconnect: vi.fn(async () => undefined),
  },
  workspace: {
    findById: vi.fn(async () => ({ ownerId: "owner1", name: "Acme" })),
    findOrFail: vi.fn(async () => ({ ownerId: "owner1", name: "Acme" })),
  },
  user: { recordConnectionAuthorization: vi.fn(async () => undefined) },
  audit: { record: vi.fn(async () => undefined) },
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))
vi.mock("@chatbotx.io/business", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  integrationSmsService: services.sms,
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
const assertChannelCreatable = vi.hoisted(() => vi.fn(async () => undefined))
vi.mock("@/features/connections/lib/connect-flow", () => ({
  assertChannelCreatable,
}))
vi.mock("@/features/channel-connect/lib/resolve-connect-owner", () => ({
  resolveConnectOwnerId: vi.fn(async () => "owner1"),
}))

const SECRET_PATTERN = /secret-token|authTokenEncrypted|"auth"/i
const INBOUND_URL = /\/integrations\/sms\/twilio\/svc-1\/inbound$/
const STATUS_URL = /\/integrations\/sms\/twilio\/svc-1\/status$/

const twilioNumber = (sid: string, phoneNumber: string, overrides = {}) => ({
  sid,
  phoneNumber,
  friendlyName: phoneNumber,
  voiceCapable: false,
  voiceUrl: null,
  voiceMethod: null,
  statusCallback: null,
  statusCallbackMethod: null,
  voiceApplicationSid: null,
  trunkSid: null,
  smsCapable: true,
  mmsCapable: true,
  smsUrl: null,
  smsApplicationSid: null,
  ...overrides,
})

const row = {
  id: "10",
  inboxId: "20",
  workspaceId: "w1",
  serviceId: "svc-1",
  name: "Main line",
  phoneNumber: "+15550000001",
  providerNumberId: "PN1",
  auth: {
    authType: "custom",
    provider: "twilio",
    serviceId: "svc-1",
    authTokenEncrypted: "{}",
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

describe("sms public api", () => {
  beforeAll(async () => {
    await import("@/features/integration-sms/api/public")
  }, 120_000)
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test("uses the channels scope, the Channels tag and declares errors on every route", () => {
    expect(scopes).toEqual(["channels"])
    expect(
      capturedProcedures.map((p) => `${p.route.method} ${p.route.path}`),
    ).toEqual([
      "POST /v1/sms-channels/twilio/numbers",
      "POST /v1/sms-channels/twilio",
      "GET /v1/sms-channels",
      "DELETE /v1/sms-channels/{id}",
    ])
    for (const p of capturedProcedures) {
      expect(p.errors).toBeDefined()
      expect(p.route.tags).toEqual(["Channels"])
    }
    expect(find("DELETE", "/v1/sms-channels/{id}").route.successStatus).toBe(
      204,
    )
  })

  test("the connect description states credentials, plan channel and opt-in", () => {
    const description =
      find("POST", "/v1/sms-channels/twilio").route.description ?? ""
    expect(description).toContain("Credentials travel only in this POST body")
    expect(description).toContain("uses one channel of the plan")
    expect(description).toContain("until they are opted in")
    expect(description).toContain("Set SMS Opt-In")
    expect(description).toContain("START")
    expect(description).toContain("`contacts.update` with `smsOptIn`")
  })

  test("connectTwilio with 2 sids creates one Messaging Service whose webhooks end /integrations/sms/twilio/<serviceRowId>/inbound and /status", async () => {
    twilio.listTwilioIncomingNumbers.mockResolvedValue([
      twilioNumber("PN1", "+15550000001"),
      twilioNumber("PN2", "+15550000002"),
    ])
    let urls: { inbound: string; status: string } | null = null
    services.sms.connectTwilioNumbers.mockImplementation((input: any) => {
      urls = input.buildUrls("svc-1")
      return Promise.resolve(
        input.numbers.map((n: any, i: number) => ({
          numberSid: n.sid,
          phoneNumber: n.phoneNumber,
          status: "connected",
          inboxId: `inbox-${i + 1}`,
        })),
      )
    })

    const out = await find("POST", "/v1/sms-channels/twilio").handler({
      ...ctx,
      input: {
        accountSid: "AC1",
        authToken: "secret-token",
        numberSids: ["PN1", "PN2"],
      },
    })

    expect(services.sms.connectTwilioNumbers).toHaveBeenCalledTimes(1)
    expect(services.sms.connectTwilioNumbers).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "w1",
        workspaceName: "Acme",
        ownerId: "owner1",
        accountSid: "AC1",
        webhookBaseUrl: "https://hooks.test",
      }),
    )
    const built = urls as unknown as { inbound: string; status: string }
    expect(built.inbound).toMatch(INBOUND_URL)
    expect(built.status).toMatch(STATUS_URL)
    expect(assertChannelCreatable).toHaveBeenCalledWith("w1", "sms")
    expect(services.user.recordConnectionAuthorization).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: "sms",
        phase: "credentialsValidated",
      }),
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
    expect(services.audit.record).toHaveBeenCalledTimes(2)
    expect(JSON.stringify(out)).not.toMatch(SECRET_PATTERN)
  })

  test("invalid credentials -> 422 TWILIO_AUTH_FAILED", async () => {
    const { TwilioAuthError } = await import("@chatbotx.io/twilio")
    twilio.listTwilioIncomingNumbers.mockRejectedValue(new TwilioAuthError())

    const connect = find("POST", "/v1/sms-channels/twilio")
    await expect(
      connect.handler({
        ...ctx,
        input: { accountSid: "AC1", authToken: "bad", numberSids: ["PN1"] },
      }),
    ).rejects.toMatchObject({ code: "TWILIO_AUTH_FAILED", httpStatusCode: 422 })
    expect(connect.errors.TWILIO_AUTH_FAILED?.status).toBe(422)
    expect(services.sms.connectTwilioNumbers).not.toHaveBeenCalled()

    const list = find("POST", "/v1/sms-channels/twilio/numbers")
    await expect(
      list.handler({ ...ctx, input: { accountSid: "AC1", authToken: "bad" } }),
    ).rejects.toMatchObject({ code: "TWILIO_AUTH_FAILED", httpStatusCode: 422 })
  })

  test("a voice-only number -> failed/notSmsCapable, unknown sid -> failed/notFound, service reasons pass through", async () => {
    twilio.listTwilioIncomingNumbers.mockResolvedValue([
      twilioNumber("PN1", "+15550000001"),
      twilioNumber("PN2", "+15550000002", {
        smsCapable: false,
        voiceCapable: true,
      }),
      twilioNumber("PN3", "+15550000003"),
      twilioNumber("PN4", "+15550000004"),
    ])
    services.sms.connectTwilioNumbers.mockResolvedValue([
      {
        numberSid: "PN1",
        phoneNumber: "+15550000001",
        status: "failed",
        reason: "inOtherService",
      },
      {
        numberSid: "PN3",
        phoneNumber: "+15550000003",
        status: "duplicated",
        reason: "duplicated",
      },
      {
        numberSid: "PN4",
        phoneNumber: "+15550000004",
        status: "failed",
        reason: "unknown",
      },
    ])

    const out = await find("POST", "/v1/sms-channels/twilio").handler({
      ...ctx,
      input: {
        accountSid: "AC1",
        authToken: "secret-token",
        numberSids: ["PN1", "PN2", "PN3", "PN4", "PN404"],
      },
    })

    const call = services.sms.connectTwilioNumbers.mock.calls[0]?.[0] as {
      numbers: Array<{ sid: string }>
    }
    expect(call.numbers.map((n) => n.sid)).toEqual(["PN1", "PN3", "PN4"])
    expect(out.data.map((r: any) => [r.numberSid, r.status, r.reason])).toEqual(
      [
        ["PN1", "failed", "inOtherService"],
        ["PN2", "failed", "notSmsCapable"],
        ["PN3", "duplicated", "duplicated"],
        ["PN4", "failed", "unknown"],
        ["PN404", "failed", "notFound"],
      ],
    )
    expect(out.data[4].phoneNumber).toBeNull()
  })

  test("a connect blocked by another connect on the account lock is a typed 409 SMS_CONNECT_IN_PROGRESS", async () => {
    twilio.listTwilioIncomingNumbers.mockResolvedValue([
      twilioNumber("PN1", "+15550000001"),
    ])
    services.sms.connectTwilioNumbers.mockRejectedValue(
      Object.assign(new Error("lock"), {
        name: "LockAcquisitionError",
        code: "LOCK_ACQUISITION_FAILED",
        key: "sms-service:w1:AC1",
      }),
    )
    const connect = find("POST", "/v1/sms-channels/twilio")
    await expect(
      connect.handler({
        ...ctx,
        input: {
          accountSid: "AC1",
          authToken: "secret-token",
          numberSids: ["PN1"],
        },
      }),
    ).rejects.toMatchObject({
      code: "SMS_CONNECT_IN_PROGRESS",
      httpStatusCode: 409,
      message:
        "Another connect for this Twilio account is in progress. Try again shortly.",
    })
    expect(connect.errors.SMS_CONNECT_IN_PROGRESS?.status).toBe(409)
  })

  test("listTwilioNumbers marks a number with its own SmsUrl as inUseBy", async () => {
    twilio.listTwilioIncomingNumbers.mockResolvedValue([
      twilioNumber("PN1", "+15550000001", {
        smsUrl: "https://other.example/sms",
      }),
      twilioNumber("PN2", "+15550000002", { smsApplicationSid: "AP1" }),
      twilioNumber("PN3", "+15550000003"),
    ])
    services.sms.listByWorkspace.mockResolvedValue([
      { ...row, phoneNumber: "+15550000003", inboxId: "77" },
    ])

    const out = await find("POST", "/v1/sms-channels/twilio/numbers").handler({
      ...ctx,
      input: { accountSid: "AC1", authToken: "secret-token" },
    })

    expect(out.data).toEqual([
      expect.objectContaining({
        sid: "PN1",
        inUseBy: "https://other.example/sms",
        connectedInboxId: null,
        smsCapable: true,
      }),
      expect.objectContaining({ sid: "PN2", inUseBy: "TwiML App AP1" }),
      expect.objectContaining({
        sid: "PN3",
        inUseBy: null,
        connectedInboxId: "77",
      }),
    ])
    expect(JSON.stringify(out)).not.toMatch(SECRET_PATTERN)
  })

  test("list never returns auth", async () => {
    services.sms.listByWorkspace.mockResolvedValue([row])
    const out = await find("GET", "/v1/sms-channels").handler(ctx)
    expect(out.data).toEqual([
      {
        id: "10",
        inboxId: "20",
        name: "Main line",
        phoneNumber: "+15550000001",
        providerNumberId: "PN1",
        createdAt: row.createdAt,
      },
    ])
    expect(JSON.stringify(out)).not.toMatch(SECRET_PATTERN)
  })

  test("disconnect -> 204 path: service called with the workspace owner and audited with the token actor", async () => {
    services.sms.findByIdForWorkspace.mockResolvedValue(row)
    await find("DELETE", "/v1/sms-channels/{id}").handler({
      ...ctx,
      input: { id: "10" },
    })
    expect(services.sms.disconnect).toHaveBeenCalledWith({
      workspaceId: "w1",
      id: "10",
      ownerId: "owner1",
    })
    expect(services.audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "disconnect",
        workspaceId: "w1",
        userId: undefined,
      }),
    )
  })

  test("disconnect of an unknown id is a 404", async () => {
    services.sms.findByIdForWorkspace.mockResolvedValue(null)
    await expect(
      find("DELETE", "/v1/sms-channels/{id}").handler({
        ...ctx,
        input: { id: "99" },
      }),
    ).rejects.toMatchObject({ code: "notFound" })
    expect(services.sms.disconnect).not.toHaveBeenCalled()
  })

  test("a read_only token cannot connect or disconnect, but can list", async () => {
    const { isReadOnlyTokenAllowedMethod } = await import(
      "@/lib/workspace/authorize-workspace-access"
    )
    expect(
      isReadOnlyTokenAllowedMethod("POST", "/v1/sms-channels/twilio"),
    ).toBe(false)
    expect(isReadOnlyTokenAllowedMethod("DELETE", "/v1/sms-channels/10")).toBe(
      false,
    )
    expect(isReadOnlyTokenAllowedMethod("GET", "/v1/sms-channels")).toBe(true)
  })

  test("no inbox output schema exposes the sms integration relation or its service auth", async () => {
    const { publicInboxResource } = await import(
      "@/features/inboxes/schema/action"
    )
    const { inboxWithIntegrationsResource } = await import(
      "@chatbotx.io/business"
    )
    const inbox = {
      id: "20",
      workspaceId: "w1",
      name: "Main line",
      channel: "sms",
      status: "connected",
      sourceId: "+15550000001",
      markReadOnOutbound: false,
      integrationSms: {
        ...row,
        service: {
          auth: { authTokenEncrypted: "secret-token", accountSid: "AC1" },
        },
      },
    }
    expect(JSON.stringify(publicInboxResource.safeParse(inbox))).not.toMatch(
      SECRET_PATTERN,
    )
    const withIntegrations = inboxWithIntegrationsResource.safeParse(inbox)
    expect(JSON.stringify(withIntegrations)).not.toMatch(SECRET_PATTERN)
    expect(JSON.stringify(withIntegrations)).not.toContain("integrationSms")
  })
})
