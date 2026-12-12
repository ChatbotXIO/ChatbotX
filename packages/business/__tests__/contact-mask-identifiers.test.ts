import { describe, expect, test } from "vitest"
import {
  maskContactEmailAndPhone,
  maskContactInboxIdentifier,
  maskContactInboxIdentifiers,
} from "../src/contact/utils"

describe("maskContactInboxIdentifier", () => {
  test.each([
    ["whatsapp", "84900000001"],
    ["voice", "+14155550123"],
    ["smtp", "ada@example.test"],
  ])("hides the %s id, which is a phone number or an email address", (channel, sourceId) => {
    expect(maskContactInboxIdentifier({ channel, sourceId, id: "1" })).toEqual({
      channel,
      sourceId: "",
      id: "1",
    })
  })

  test.each([
    ["messenger", "6012345678901234"],
    ["telegram", "123456789"],
    ["instagram", "17841400000000000"],
  ])("keeps the %s id, which is not contact info", (channel, sourceId) => {
    const contactInbox = { channel, sourceId }

    expect(maskContactInboxIdentifier(contactInbox)).toBe(contactInbox)
  })
})

describe("maskContactEmailAndPhone", () => {
  test("hides the identifiers of the contact's inboxes with its email and phone", () => {
    const masked = maskContactEmailAndPhone({
      id: "1",
      email: "a@b.test",
      phoneNumber: "+84900000001",
      contactInboxes: [
        { channel: "whatsapp", sourceId: "84900000001", sourceUserId: "US.1" },
        { channel: "messenger", sourceId: "psid" },
      ],
    })

    expect(masked).toEqual({
      id: "1",
      email: null,
      phoneNumber: null,
      contactInboxes: [
        { channel: "whatsapp", sourceId: "", sourceUserId: "US.1" },
        { channel: "messenger", sourceId: "psid" },
      ],
    })
  })

  test("leaves rows without a channel id (the table projection) as they are", () => {
    const masked = maskContactEmailAndPhone({
      email: "a@b.test",
      phoneNumber: null,
      contactInboxes: [{ channel: "whatsapp", source: "api" }],
    })

    expect(masked.contactInboxes).toEqual([
      { channel: "whatsapp", source: "api" },
    ])
  })

  test("works for a contact without inboxes", () => {
    expect(
      maskContactEmailAndPhone({ email: "a@b.test", phoneNumber: "1" }),
    ).toEqual({ email: null, phoneNumber: null })
  })
})

describe("maskContactInboxIdentifiers", () => {
  test("hides every phone/email-valued id of a row and keeps the rest", () => {
    const row = {
      id: "1",
      contactInboxes: [
        { channel: "whatsapp", sourceId: "84900000001" },
        { channel: "messenger", sourceId: "6012345678901234" },
      ],
    }
    expect(maskContactInboxIdentifiers(row)).toEqual({
      id: "1",
      contactInboxes: [
        { channel: "whatsapp", sourceId: "" },
        { channel: "messenger", sourceId: "6012345678901234" },
      ],
    })
  })

  test("leaves a row without contactInboxes alone", () => {
    expect(maskContactInboxIdentifiers({ id: "1" })).toEqual({ id: "1" })
  })
})
