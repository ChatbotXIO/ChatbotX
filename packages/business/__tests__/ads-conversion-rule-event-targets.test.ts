import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  listAdEligibleInboxesByContacts: vi.fn(),
  findAttributionsByContactInboxes: vi.fn(),
  findAttributionsByAdReferral: vi.fn(),
}))

vi.mock("@chatbotx.io/database/repositories", () => ({
  contactInboxRepository: {
    listAdEligibleInboxesByContacts: mocks.listAdEligibleInboxesByContacts,
  },
  adsConversionEventRepository: {
    findAttributionsByContactInboxes: mocks.findAttributionsByContactInboxes,
    findAttributionsByAdReferral: mocks.findAttributionsByAdReferral,
  },
}))

const { resolveRuleEventTargets } = await import(
  "../src/ads-conversion/rule-event-targets"
)

type Channel = "messenger" | "instagram" | "whatsapp"
type Audience = "adAttributed" | "everyone"

const integrationIds: Record<Channel, string> = {
  messenger: "201",
  instagram: "301",
  whatsapp: "100",
}

const inbox = (channel: Channel) => ({
  contactId: "9",
  contactInboxId: `ci-${channel}`,
  integrationId: integrationIds[channel],
  channel,
})

const rule = (id: string, channel: Channel, audience: Audience) =>
  ({
    id,
    channel,
    audience,
    integrationMessengerId: channel === "messenger" ? "201" : null,
    integrationInstagramId: channel === "instagram" ? "301" : null,
    integrationWhatsappId: channel === "whatsapp" ? "100" : null,
    integrationFacebookAdsId: null,
  }) as never

/** The chats of the contact, and which of them an ad reached; lists as the repository does. */
const chats = (all: Channel[], fromAd: Channel[] = []) => {
  mocks.listAdEligibleInboxesByContacts.mockImplementation(
    ({ unfilteredChannels }: { unfilteredChannels: Set<Channel> }) =>
      Promise.resolve(
        all
          .filter(
            (channel) =>
              fromAd.includes(channel) || unfilteredChannels.has(channel),
          )
          .map(inbox),
      ),
  )
  mocks.findAttributionsByAdReferral.mockImplementation(
    ({ channel }: { channel: Channel }) =>
      Promise.resolve(
        fromAd.includes(channel)
          ? [
              {
                id: `ci-${channel}`,
                integrationId: integrationIds[channel],
                referral: { adId: `ad-${channel}` },
              },
            ]
          : [],
      ),
  )
  mocks.findAttributionsByContactInboxes.mockResolvedValue(
    fromAd.includes("whatsapp")
      ? [
          {
            id: "ci-whatsapp",
            integrationId: "100",
            wabaId: "waba-1",
            referral: { ctwaClid: "click-1" },
          },
        ]
      : [],
  )
}

const resolve = async (rules: never[], everyoneContactInboxId?: string) => {
  const targets = await resolveRuleEventTargets({
    workspaceId: "1",
    contactId: "9",
    rules,
    everyoneContactInboxId,
  })
  return targets.map(({ rules: scoped, ...target }) => ({
    ...target,
    ruleIds: scoped.map(({ id }) => id),
  }))
}

beforeEach(() => {
  vi.resetAllMocks()
})

describe("rule targets by audience", () => {
  test.each<Channel>([
    "messenger",
    "instagram",
  ])("an organic %s chat is a target for everyone and not for ad customers", async (channel) => {
    chats([channel])

    await expect(
      resolve([rule("ad", channel, "adAttributed")]),
    ).resolves.toEqual([])
    await expect(
      resolve([
        rule("ad", channel, "adAttributed"),
        rule("all", channel, "everyone"),
      ]),
    ).resolves.toEqual([
      expect.objectContaining({
        contactInboxId: `ci-${channel}`,
        adId: null,
        ctwaClid: null,
        wabaId: null,
        ruleIds: ["all"],
      }),
    ])
  })

  test("an attributed chat keeps its ad on the row an every-customer rule stores", async () => {
    chats(["messenger"], ["messenger"])

    await expect(
      resolve([
        rule("ad", "messenger", "adAttributed"),
        rule("all", "messenger", "everyone"),
      ]),
    ).resolves.toEqual([
      expect.objectContaining({
        adId: "ad-messenger",
        ruleIds: ["ad", "all"],
      }),
    ])
  })

  test.each([
    ["organic", []],
    ["from an ad", ["whatsapp" as const]],
  ])("a WhatsApp chat %s is never a target of an every-customer rule", async (_name, fromAd) => {
    chats(["whatsapp"], fromAd)

    await expect(
      resolve([rule("all", "whatsapp", "everyone")]),
    ).resolves.toEqual([])
    expect(mocks.listAdEligibleInboxesByContacts).not.toHaveBeenCalled()
  })

  test("only the channels of every-customer rules list chats no ad reached", async () => {
    chats(["messenger", "instagram"])

    await resolve([
      rule("all", "messenger", "everyone"),
      rule("ad", "instagram", "adAttributed"),
    ])

    expect(mocks.listAdEligibleInboxesByContacts).toHaveBeenCalledWith(
      {
        workspaceId: "1",
        contactIds: ["9"],
        unfilteredChannels: new Set(["messenger"]),
      },
      undefined,
    )
  })

  test("mixed rules still read attribution once per channel", async () => {
    chats(["messenger", "instagram", "whatsapp"], ["messenger", "whatsapp"])

    const targets = await resolve([
      rule("m-ad", "messenger", "adAttributed"),
      rule("m-all", "messenger", "everyone"),
      rule("i-all", "instagram", "everyone"),
      rule("w-ad", "whatsapp", "adAttributed"),
    ])

    expect(targets.map((target) => target.ruleIds)).toEqual([
      ["m-ad", "m-all"],
      ["i-all"],
      ["w-ad"],
    ])
    expect(mocks.listAdEligibleInboxesByContacts).toHaveBeenCalledTimes(1)
    expect(
      mocks.findAttributionsByAdReferral.mock.calls.map(
        ([input]) => input.channel,
      ),
    ).toEqual(["messenger", "instagram"])
    expect(mocks.findAttributionsByContactInboxes).toHaveBeenCalledTimes(1)
  })

  test("everyoneContactInboxId keeps every-customer rules to that chat", async () => {
    chats(["messenger", "instagram"])

    await expect(
      resolve(
        [
          rule("m", "messenger", "everyone"),
          rule("i", "instagram", "everyone"),
        ],
        "ci-instagram",
      ),
    ).resolves.toEqual([expect.objectContaining({ ruleIds: ["i"] })])
  })
})
