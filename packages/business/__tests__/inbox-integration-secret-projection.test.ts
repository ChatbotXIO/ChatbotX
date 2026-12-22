import { beforeEach, describe, expect, test, vi } from "vitest"

const SECRET = "seeded-secret-value"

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

const { InboxService, inboxService } = await import(
  "../src/inbox/service"
).then((module) => ({
  inboxService: module.inboxService,
  InboxService: module.inboxService.constructor as unknown as {
    withIntegrations: Record<string, true>
  },
}))
const { listAllConnectedInboxesResponse } = await import("../src/inbox/schema")

const relations = Object.keys(InboxService.withIntegrations)

/** An inbox with every channel relation loaded, each full of credentials. */
const inboxRow = () => ({
  id: "1",
  workspaceId: "2",
  name: "Inbox",
  ...Object.fromEntries(
    relations.map((relation) => [
      relation,
      {
        id: "3",
        inboxId: "1",
        name: "Channel",
        auth: { accessToken: SECRET, clientSecret: SECRET },
        capiAccessToken: SECRET,
        inboundToken: SECRET,
        service: { auth: SECRET },
      },
    ]),
  ),
})

beforeEach(() => {
  findMany.mockResolvedValue([inboxRow()])
})

describe("inbox lists never carry channel credentials", () => {
  test.each([
    "list",
    "listAllConnectedByWorkspace",
  ] as const)("%s strips them from every channel relation", async (method) => {
    const { data } = await inboxService[method]({
      workspaceId: "2",
      includes: ["integration"],
    })

    expect(JSON.stringify(data)).not.toContain(SECRET)
    for (const relation of relations) {
      expect(data[0]).toHaveProperty(`${relation}.name`, "Channel")
    }
  })

  test("the response schema itself drops a telegram bot token", () => {
    const telegram =
      listAllConnectedInboxesResponse.shape.data.element.shape
        .integrationTelegram
    const parsed = telegram.parse({
      id: "3",
      inboxId: "1",
      name: "bot",
      auth: { secretText: SECRET },
    })
    expect(parsed).toEqual({ id: "3", inboxId: "1", name: "bot" })
  })
})
