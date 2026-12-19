import { beforeEach, describe, expect, test, vi } from "vitest"

// An sms inbox row as Drizzle returns it when the service relation is loaded:
// the number's `auth` pointer and the Messaging Service row with the
// encrypted Twilio Auth Token. None of it may leave the list methods.

const smsInbox = () => ({
  id: "inbox-1",
  workspaceId: "ws-1",
  channel: "sms",
  integrationSms: {
    id: "sms-1",
    inboxId: "inbox-1",
    name: "Main line",
    phoneNumber: "+15550000001",
    auth: { authType: "custom", provider: "twilio", serviceId: "svc-1" },
    service: {
      id: "svc-1",
      accountSid: "AC1",
      auth: {
        authType: "custom",
        provider: "twilio",
        accountSid: "AC1",
        authTokenEncrypted: "ENCRYPTED-TOKEN",
      },
    },
  },
})

const findMany = vi.fn()
vi.mock("@chatbotx.io/database/client", () => ({
  and: vi.fn(),
  db: {
    query: { inboxModel: { findMany: (...a: unknown[]) => findMany(...a) } },
    $count: vi.fn(async () => 1),
  },
  eq: vi.fn(),
  inArray: vi.fn(),
  ne: vi.fn(),
  relationsFilterToSQL: vi.fn(),
}))

const { inboxService } = await import("../src/inbox/service")

const FORBIDDEN = /authTokenEncrypted|ENCRYPTED-TOKEN|"auth"|"service"/

describe("inbox list methods never expose the sms credentials", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    findMany.mockResolvedValue([smsInbox()])
  })

  test("list with the integration include", async () => {
    const out = await inboxService.list({
      workspaceId: "ws-1",
      includes: ["integration"],
    } as never)
    expect(JSON.stringify(out)).not.toMatch(FORBIDDEN)
    expect(out.data[0]?.integrationSms).toMatchObject({
      id: "sms-1",
      name: "Main line",
      phoneNumber: "+15550000001",
    })
  })

  test("listAllConnectedByWorkspace with the integration include", async () => {
    const out = await inboxService.listAllConnectedByWorkspace({
      workspaceId: "ws-1",
      includes: ["integration"],
    } as never)
    expect(JSON.stringify(out)).not.toMatch(FORBIDDEN)
  })

  test("the client-facing relation set never loads the service row", async () => {
    await inboxService.list({
      workspaceId: "ws-1",
      includes: ["integration"],
    } as never)
    const arg = findMany.mock.calls[0]?.[0] as {
      with: { integrationSms: unknown }
    }
    expect(arg.with.integrationSms).toBe(true)
  })

  test("only workspace teardown loads the service row", async () => {
    await inboxService.listWithIntegrationsByWorkspace("ws-1")
    const arg = findMany.mock.calls[0]?.[0] as {
      with: { integrationSms: unknown }
    }
    expect(arg.with.integrationSms).toEqual({ with: { service: true } })
  })
})
