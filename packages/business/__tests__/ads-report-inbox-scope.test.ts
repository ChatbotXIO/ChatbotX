import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  findIntegrations: vi.fn(),
  findInboxIds: vi.fn(),
}))

vi.mock("@chatbotx.io/database/repositories", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@chatbotx.io/database/repositories")
  >()),
  conversionEventRepository: {
    findIntegrationsByInboxIds: mocks.findIntegrations,
    findInboxIds: mocks.findInboxIds,
  },
}))

import { reportRangeQuerySchema } from "../src/ads-analytics/ad-performance-report-schema"
import {
  funnelScopeOf,
  listInboxIdsOfIntegrations,
  listInboxIntegrations,
  resolveReportInboxScope,
} from "../src/ads-analytics/report-inbox-scope"
import { ConversionsRequestError } from "../src/conversions/errors"

const whatsapp = (id: string, integrationId: string) => ({
  id,
  channel: "whatsapp" as const,
  integrationId,
})

beforeEach(() => {
  mocks.findIntegrations.mockReset()
  mocks.findInboxIds.mockReset()
})

describe("resolveReportInboxScope", () => {
  test("resolves inboxes of one channel to their sorted integration ids, in request order", async () => {
    mocks.findIntegrations.mockResolvedValue([
      whatsapp("11", "902"),
      whatsapp("12", "901"),
    ])

    const scope = await resolveReportInboxScope({
      workspaceId: "1",
      inboxIds: ["11", "12", "11"],
      conversationChannel: "whatsapp",
    })

    expect(mocks.findIntegrations).toHaveBeenCalledWith({
      workspaceId: "1",
      inboxIds: ["11", "12"],
    })
    expect(scope).toEqual({
      channel: "whatsapp",
      integrationIds: ["901", "902"],
      inboxes: [
        { id: "11", channel: "whatsapp", integrationId: "902" },
        { id: "12", channel: "whatsapp", integrationId: "901" },
      ],
    })
  })

  test.each([
    ["an id that is not an inbox of the workspace", ["11", "99"], undefined],
    ["no inbox found at all", ["99"], undefined],
    ["inboxes of several channels", ["11", "13"], undefined],
    ["a conversationChannel that differs", ["11"], "messenger"],
  ] as const)("%s is 400 invalidInboxIds", async (_name, inboxIds, conversationChannel) => {
    mocks.findIntegrations.mockResolvedValue([
      whatsapp("11", "901"),
      { id: "13", channel: "messenger", integrationId: "903" },
    ])

    const error = await resolveReportInboxScope({
      workspaceId: "1",
      inboxIds: [...inboxIds],
      conversationChannel,
    }).catch((err: unknown) => err)

    expect(error).toBeInstanceOf(ConversionsRequestError)
    expect(error).toMatchObject({
      key: "invalidInboxIds",
      code: "invalidInboxIds",
      httpStatusCode: 400,
    })
  })
})

describe("funnelScopeOf", () => {
  test("an inbox selection wins, then one channel, then every channel", () => {
    const inboxScope = {
      channel: "whatsapp" as const,
      integrationIds: ["901"],
      inboxes: [],
    }

    expect(funnelScopeOf("whatsapp", inboxScope)).toEqual({
      channel: "whatsapp",
      integrationIds: ["901"],
    })
    expect(funnelScopeOf("instagram", undefined)).toEqual({
      channel: "instagram",
    })
    expect(funnelScopeOf(undefined, undefined)).toEqual({ allChannels: true })
  })
})

describe("inboxIds schema", () => {
  const base = { adAccountId: "act_1", from: "2026-06-01", to: "2026-06-02" }

  test("rejects an empty list and more than 200 ids", () => {
    expect(
      reportRangeQuerySchema.safeParse({ ...base, inboxIds: [] }).success,
    ).toBe(false)
    expect(
      reportRangeQuerySchema.safeParse({
        ...base,
        inboxIds: Array.from({ length: 201 }, (_, i) => String(i + 1)),
      }).success,
    ).toBe(false)
  })

  test("rejects an id too long for a bigint column, so it never reaches SQL", () => {
    expect(
      reportRangeQuerySchema.safeParse({
        ...base,
        inboxIds: ["9223372036854775808"],
      }).success,
    ).toBe(false)
  })

  test("accepts bigint-string ids and omission", () => {
    expect(
      reportRangeQuerySchema.safeParse({ ...base, inboxIds: ["11", "12"] })
        .success,
    ).toBe(true)
    expect(reportRangeQuerySchema.safeParse(base).success).toBe(true)
  })
})

describe("listInboxIntegrations", () => {
  test("maps the workspace's inboxes to their integrations without failing on a missing one", async () => {
    mocks.findIntegrations.mockResolvedValue([whatsapp("11", "901")])

    const inboxes = await listInboxIntegrations({
      workspaceId: "1",
      inboxIds: ["11", "11", "99"],
    })

    expect(mocks.findIntegrations).toHaveBeenCalledWith({
      workspaceId: "1",
      inboxIds: ["11", "99"],
    })
    expect(inboxes).toEqual([
      { id: "11", channel: "whatsapp", integrationId: "901" },
    ])
  })
})

describe("listInboxIdsOfIntegrations", () => {
  test("maps integrations to their inboxes within the workspace and channel, dropping unknown, gone and malformed ids", async () => {
    mocks.findInboxIds.mockResolvedValue(
      new Map<string, string | null>([
        ["901", "11"],
        ["902", null],
        ["903", null],
      ]),
    )

    const inboxIds = await listInboxIdsOfIntegrations({
      workspaceId: "7",
      channel: "messenger",
      integrationIds: ["901", "902", "903", "901", "abc", "1".repeat(19)],
    })

    expect(inboxIds).toEqual(["11"])
    expect(mocks.findInboxIds).toHaveBeenCalledWith({
      workspaceId: "7",
      channel: "messenger",
      integrationIds: ["901", "902", "903"],
    })
  })

  test("never queries without a usable id", async () => {
    expect(
      await listInboxIdsOfIntegrations({
        workspaceId: "7",
        channel: "whatsapp",
        integrationIds: ["abc"],
      }),
    ).toEqual([])
    expect(mocks.findInboxIds).not.toHaveBeenCalled()
  })
})
