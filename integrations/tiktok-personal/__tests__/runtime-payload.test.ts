import type { TikTokMessage } from "tca-js"
import { describe, expect, it } from "vitest"
import {
  describeTiktokMessage,
  readTiktokPersonalMessage,
  toTiktokPersonalPayload,
} from "../src/runtime/payload"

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

describe("readTiktokPersonalMessage", () => {
  it("says why a message is skipped", () => {
    expect(
      readTiktokPersonalMessage(message({ type: 1, kind: "system" }), OWN),
    ).toEqual({ dropped: "system" })
    expect(
      readTiktokPersonalMessage(message({ conversationShortId: "" }), OWN),
    ).toEqual({ dropped: "missingIds" })
    expect(
      readTiktokPersonalMessage(
        message({ conversationId: `0:2:${OWN}:${PEER}:333` }),
        OWN,
      ),
    ).toEqual({ dropped: "notOneToOne" })
    expect(
      readTiktokPersonalMessage(message({ senderId: "333" }), OWN),
    ).toEqual({ dropped: "senderNotPeer" })
  })

  it("hands over the payload of a message it keeps", () => {
    expect(readTiktokPersonalMessage(message({}), OWN)).toMatchObject({
      payload: { peerId: PEER, messageKind: "text" },
    })
  })
})

describe("describeTiktokMessage", () => {
  it("keeps the type, sender side and field names, never the text", () => {
    const described = describeTiktokMessage(
      message({
        type: 1302,
        kind: "other",
        isSelf: true,
        text: "secret",
        content: { aweType: 2701, tips: "You opened this chat", type: "biz" },
        ext: { "s:client_message_id": "abc" },
      }),
    )
    expect(described).toEqual({
      type: 1302,
      kind: "other",
      isSelf: true,
      stranger: false,
      conversationParts: 4,
      conversationKind: "0",
      hasIndex: true,
      contentKeys: ["aweType", "tips", "type"],
      aweType: 2701,
      contentType: "biz",
      extKeys: ["s:client_message_id"],
    })
    expect(JSON.stringify(described)).not.toContain("secret")
    expect(JSON.stringify(described)).not.toContain("You opened")
  })
})

describe("hidden notices", () => {
  it("skips TikTok's notices that show nothing", () => {
    const reference = {
      conversation_id: `0:1:${OWN}:${PEER}`,
      conversation_type: 1,
      server_message_id: 7_723_523_842_824_047_000,
    }
    for (const overrides of [
      { type: 15, kind: "other" as const, content: "placeholder" },
      { type: 999, kind: "other" as const, content: {} },
      { type: 999, kind: "other" as const, content: null },
      { type: 999, kind: "other" as const, content: reference },
      { type: 50_015, kind: "other" as const, content: { tips: "x" } },
    ]) {
      expect(readTiktokPersonalMessage(message(overrides), OWN)).toEqual({
        dropped: "hidden",
      })
    }
  })

  it("keeps an unknown message that has something to show", () => {
    expect(
      readTiktokPersonalMessage(
        message({
          type: 999,
          kind: "other",
          content: { aweType: 3, tips: "hi" },
        }),
        OWN,
      ),
    ).toMatchObject({ payload: { messageKind: "other" } })
  })
})
