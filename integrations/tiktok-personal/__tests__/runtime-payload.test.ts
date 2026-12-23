import type { TikTokMessage } from "tca-js"
import { describe, expect, it } from "vitest"
import { toTiktokPersonalPayload } from "../src/runtime/payload"

const OWN = "111"
const PEER = "222"

const message = (overrides: Partial<TikTokMessage>): TikTokMessage =>
  ({
    serverMessageId: "9001",
    conversationId: `0:1:${OWN}:${PEER}`,
    conversationShortId: "7001",
    index: "1700000000000000",
    type: 7,
    kind: "text",
    senderId: PEER,
    isSelf: false,
    text: "hi",
    image: null,
    sticker: null,
    reactions: [],
    content: null,
    createdAt: 1_700_000_000_000,
    clientMessageId: "",
    ext: {},
    ...overrides,
  }) as TikTokMessage

describe("toTiktokPersonalPayload", () => {
  it("keeps an incoming 1:1 message from the peer", () => {
    expect(toTiktokPersonalPayload(message({}), OWN)).toMatchObject({
      peerId: PEER,
      fromSelf: false,
    })
  })

  it("keeps the owner's own 1:1 message, reading the peer from the id", () => {
    expect(
      toTiktokPersonalPayload(message({ isSelf: true, senderId: OWN }), OWN),
    ).toMatchObject({ peerId: PEER, fromSelf: true })
  })

  it("drops an incoming message outside a 1:1 conversation (group)", () => {
    expect(
      toTiktokPersonalPayload(
        message({ conversationId: "0:2:7700112233445566" }),
        OWN,
      ),
    ).toBeNull()
  })

  it("drops an incoming message whose sender is not the conversation's peer", () => {
    expect(
      toTiktokPersonalPayload(message({ senderId: "333" }), OWN),
    ).toBeNull()
  })

  it("drops a 1:1 conversation the owner is not part of", () => {
    expect(
      toTiktokPersonalPayload(
        message({ conversationId: `0:1:${PEER}:333` }),
        OWN,
      ),
    ).toBeNull()
  })
})
