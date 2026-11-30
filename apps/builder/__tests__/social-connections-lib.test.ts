// @vitest-environment node

import { describe, expect, test } from "vitest"
import {
  INBOX_CONNECT_FLOWS,
  inboxConnectHref,
  isNetworkShown,
  needsReconnectAction,
  type PublishDestination,
  showsViaFacebookTag,
  toInboxNetworkGroups,
} from "@/features/social-accounts/lib/connections"

const destination = (
  overrides: Partial<PublishDestination> = {},
): PublishDestination => ({
  avatar: null,
  contentTypes: ["text"],
  externalId: "ext-1",
  id: "d-1",
  inboxId: "i-1",
  integrationId: "int-1",
  missingScopes: [],
  name: "Page",
  pausedUntil: null,
  pauseReason: null,
  profileUrl: null,
  provider: "facebook",
  socialAccountId: null,
  state: "ready",
  viaFacebook: false,
  ...overrides,
})

describe("toInboxNetworkGroups", () => {
  test("keeps all four networks in a fixed order, empty ones too", () => {
    const groups = toInboxNetworkGroups([
      { destinations: [destination()], provider: "facebook", truncated: false },
    ])
    expect(groups.map((group) => group.provider)).toEqual([
      "facebook",
      "instagram",
      "threads",
      "tiktok",
    ])
    expect(groups.map((group) => group.destinations.length)).toEqual([
      1, 0, 0, 0,
    ])
  })

  test("TikTok never lists publish destinations: its logins have their own card", () => {
    const groups = toInboxNetworkGroups([
      {
        destinations: [destination({ provider: "tiktok" })],
        provider: "tiktok",
        truncated: false,
      },
    ])
    expect(groups.find((group) => group.provider === "tiktok")).toMatchObject({
      connections: [],
      destinations: [],
    })
  })

  test("lists only connected inboxes as destinations", () => {
    const groups = toInboxNetworkGroups([
      {
        destinations: [
          destination({ id: "a" }),
          destination({ id: "b", state: "inboxDisconnected" }),
        ],
        provider: "facebook",
        truncated: true,
      },
    ])
    expect(groups[0]?.destinations.map((item) => item.id)).toEqual(["a"])
    expect(groups[0]?.truncated).toBe(true)
  })

  test("an inbox with a publish row is not listed twice; any other keeps its state", () => {
    const groups = toInboxNetworkGroups(
      [
        {
          destinations: [destination({ id: "a", inboxId: "i-1" })],
          provider: "facebook",
          truncated: false,
        },
      ],
      [
        {
          channel: "messenger",
          inboxes: [
            { id: "i-1", name: "Shown", state: "connected" },
            { id: "i-2", name: "Off", state: "disconnected" },
          ],
        },
        {
          channel: "tiktok",
          inboxes: [{ id: "t-1", name: "Shop", state: "needsReauthorization" }],
        },
      ],
    )
    expect(groups[0]?.connections).toEqual([
      { id: "i-2", name: "Off", state: "disconnected" },
    ])
    expect(groups[3]?.connections).toEqual([
      { id: "t-1", name: "Shop", state: "needsReauthorization" },
    ])
  })
})

describe("connection states on the Connect tab", () => {
  const messenger = (
    inboxes: {
      id: string
      name: string
      state: "connected" | "needsReauthorization" | "disconnected"
    }[],
  ) => [{ channel: "messenger" as const, inboxes }]

  test("a publish row carries its inbox's needsReauthorization", () => {
    const groups = toInboxNetworkGroups(
      [
        {
          destinations: [
            destination({ id: "a", inboxId: "i-1" }),
            destination({ id: "b", inboxId: "i-2" }),
          ],
          provider: "facebook",
          truncated: false,
        },
      ],
      messenger([
        { id: "i-1", name: "A", state: "needsReauthorization" },
        { id: "i-2", name: "B", state: "connected" },
      ]),
    )
    expect(
      groups[0]?.destinations.map((item) => item.needsReauthorization),
    ).toEqual([true, false])
    expect(groups[0]?.connections).toEqual([])
  })

  test("an inbox network adds only inboxes that need attention, TikTok lists all", () => {
    const groups = toInboxNetworkGroups(
      [],
      [
        ...messenger([
          { id: "i-1", name: "Cut off", state: "connected" },
          { id: "i-2", name: "Off", state: "disconnected" },
        ]),
        {
          channel: "tiktok",
          inboxes: [{ id: "t-1", name: "Shop", state: "connected" }],
        },
      ],
    )
    expect(groups[0]?.connections.map((inbox) => inbox.id)).toEqual(["i-2"])
    expect(groups[3]?.connections.map((inbox) => inbox.id)).toEqual(["t-1"])
  })
})

describe("isNetworkShown", () => {
  const empty = toInboxNetworkGroups([])[0]

  test("an empty network shows only to someone who can connect it", () => {
    expect(empty && isNetworkShown(empty, true)).toBe(true)
    expect(empty && isNetworkShown(empty, false)).toBe(false)
  })

  test("a network with an inbox stays visible when connecting is not allowed", () => {
    const groups = toInboxNetworkGroups([
      { destinations: [destination()], provider: "facebook", truncated: false },
    ])
    expect(groups[0] && isNetworkShown(groups[0], false)).toBe(true)
  })
})

describe("connect flows", () => {
  test("Facebook, Threads and TikTok reuse the channel create page", () => {
    const flow = (provider: "facebook" | "threads" | "tiktok") => {
      const entry = INBOX_CONNECT_FLOWS[provider]
      return entry.kind === "href" ? inboxConnectHref(provider, "7") : null
    }
    expect(flow("facebook")).toBe(
      "/channels/create?channel=messenger&workspaceId=7",
    )
    expect(flow("threads")).toBe(
      "/channels/create?channel=threads&workspaceId=7",
    )
    expect(flow("tiktok")).toBe("/channels/create?channel=tiktok&workspaceId=7")
  })

  test("Instagram opens its login dialog", () => {
    expect(INBOX_CONNECT_FLOWS.instagram.kind).toBe("instagramDialog")
  })
})

describe("destination states", () => {
  test("only a destination that cannot publish offers a button", () => {
    expect(needsReconnectAction("ready")).toBe(false)
    expect(needsReconnectAction("needsReconnect")).toBe(true)
    expect(needsReconnectAction("permissionMissing")).toBe(true)
  })

  test("only Instagram through Facebook carries the via Facebook tag", () => {
    expect(
      showsViaFacebookTag({ provider: "instagram", viaFacebook: true }),
    ).toBe(true)
    expect(
      showsViaFacebookTag({ provider: "instagram", viaFacebook: false }),
    ).toBe(false)
    expect(
      showsViaFacebookTag({ provider: "facebook", viaFacebook: false }),
    ).toBe(false)
  })
})
