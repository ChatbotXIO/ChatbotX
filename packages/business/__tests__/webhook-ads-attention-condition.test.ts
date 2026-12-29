// @vitest-environment node
import { adsAttentionConditionValueSchema } from "@chatbotx.io/database/partials"
import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({ listKnownAccounts: vi.fn() }))

vi.mock("@chatbotx.io/database/repositories", () => ({
  adsAttentionWebhookRepository: { listKnownAccounts: mocks.listKnownAccounts },
}))

const { assertValidAdsAttentionConditions } = await import(
  "../src/webhook/ads-attention-condition"
)

const ALL = {
  events: ["opened", "resolved"],
  networkScope: "all",
  networks: [],
  accountScope: "all",
  accounts: [],
  kindScope: "all",
  kinds: [],
}

const parse = (value: unknown) =>
  adsAttentionConditionValueSchema.safeParse(value)

beforeEach(() => {
  mocks.listKnownAccounts.mockReset()
})

describe("adsAttention condition value", () => {
  test.each([
    ["all with a list", { ...ALL, networks: ["meta"] }],
    ["selected without a list", { ...ALL, kindScope: "selected" }],
    [
      "duplicate kinds",
      { ...ALL, kindScope: "selected", kinds: ["rejected", "rejected"] },
    ],
    [
      "duplicate accounts",
      {
        ...ALL,
        accountScope: "selected",
        accounts: [
          { network: "meta", adAccountId: "act_1" },
          { network: "meta", adAccountId: "act_1" },
        ],
      },
    ],
    ["no event", { ...ALL, events: [] }],
    [
      "an account outside the selected networks",
      {
        ...ALL,
        networkScope: "selected",
        networks: ["google"],
        accountScope: "selected",
        accounts: [{ network: "meta", adAccountId: "act_1" }],
      },
    ],
    [
      "more than 500 accounts",
      {
        ...ALL,
        accountScope: "selected",
        accounts: Array.from({ length: 501 }, (_, index) => ({
          network: "meta",
          adAccountId: `act_${index}`,
        })),
      },
    ],
  ])("rejects %s", (_name, value) => {
    expect(parse(value).success).toBe(false)
  })

  test("accepts explicit all and selected scopes", () => {
    expect(parse(ALL).success).toBe(true)
    expect(
      parse({
        events: ["opened"],
        networkScope: "selected",
        networks: ["meta"],
        accountScope: "selected",
        accounts: [{ network: "meta", adAccountId: "act_1" }],
        kindScope: "selected",
        kinds: ["rejected", "reconnect"],
      }).success,
    ).toBe(true)
  })
})

describe("assertValidAdsAttentionConditions", () => {
  test("ignores webhooks without an adsAttention condition", async () => {
    await assertValidAdsAttentionConditions({
      workspaceId: "1",
      conditions: [{ type: "messages", value: {} }],
    })
    expect(mocks.listKnownAccounts).not.toHaveBeenCalled()
  })

  test("allows one condition per webhook", async () => {
    await expect(
      assertValidAdsAttentionConditions({
        workspaceId: "1",
        conditions: [
          { type: "adsAttention", value: ALL },
          { type: "adsAttention", value: ALL },
        ],
      }),
    ).rejects.toThrow("only one adsAttention condition")
  })

  test("rejects an ad account the workspace does not know", async () => {
    mocks.listKnownAccounts.mockResolvedValue([])
    await expect(
      assertValidAdsAttentionConditions({
        workspaceId: "1",
        conditions: [
          {
            type: "adsAttention",
            value: {
              ...ALL,
              accountScope: "selected",
              accounts: [{ network: "meta", adAccountId: "act_9" }],
            },
          },
        ],
      }),
    ).rejects.toThrow("do not belong to this workspace")
    expect(mocks.listKnownAccounts).toHaveBeenCalledWith({
      workspaceId: "1",
      accounts: [{ network: "meta", adAccountKey: "act_9" }],
    })
  })

  test("accepts known ad accounts", async () => {
    mocks.listKnownAccounts.mockResolvedValue([
      { network: "meta", adAccountKey: "act_1" },
    ])
    await expect(
      assertValidAdsAttentionConditions({
        workspaceId: "1",
        conditions: [
          {
            type: "adsAttention",
            value: {
              ...ALL,
              accountScope: "selected",
              accounts: [{ network: "meta", adAccountId: "act_1" }],
            },
          },
        ],
      }),
    ).resolves.toBeUndefined()
  })
})
