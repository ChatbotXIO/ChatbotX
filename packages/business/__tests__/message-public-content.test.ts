import { describe, expect, test } from "vitest"
import {
  PUBLIC_MESSAGE_CONTENT_MAX_BYTES,
  PUBLIC_MESSAGE_KINDS,
  PUBLIC_MESSAGE_TEXT_MAX_BYTES,
  type PublicMessageSource,
  publicMessageContentSchema,
  toPublicMessageContent,
} from "../src/message/public-content"

const message = (
  overrides: Partial<PublicMessageSource> = {},
): PublicMessageSource => ({
  attachments: [],
  contentAttributes: null,
  contentType: "text",
  text: "hello",
  ...overrides,
})

const attributes = (contentAttributes: unknown) =>
  toPublicMessageContent(message({ contentAttributes }))

describe("toPublicMessageContent", () => {
  test("plain text", () => {
    expect(toPublicMessageContent(message())).toEqual({
      kind: "text",
      text: "hello",
      truncated: false,
      attachments: [],
    })
  })

  test("media carries attachments without URLs and keeps the caption", () => {
    const content = toPublicMessageContent(
      message({
        text: "look",
        attachments: [
          {
            id: "a1",
            fileType: "image",
            mimeType: "image/png",
            name: "x.png",
            size: 10,
          },
        ],
      }),
    )
    expect(content).toEqual({
      kind: "media",
      text: "look",
      truncated: false,
      attachments: [
        {
          id: "a1",
          type: "image",
          mime_type: "image/png",
          name: "x.png",
          size: 10,
        },
      ],
    })
  })

  test("location with name and address, never the map url", () => {
    const content = toPublicMessageContent(
      message({
        contentType: "location",
        contentAttributes: {
          latitude: 1.5,
          longitude: 2.5,
          name: "HQ",
          address: "Main st",
          url: "https://maps.example/x",
        },
      }),
    )
    expect(content).toMatchObject({
      kind: "location",
      latitude: 1.5,
      longitude: 2.5,
      name: "HQ",
      address: "Main st",
    })
    expect(JSON.stringify(content)).not.toContain("maps.example")
  })

  test("a location without coordinates is unsupported", () => {
    expect(
      toPublicMessageContent(
        message({ contentType: "location", contentAttributes: { name: "x" } }),
      ).kind,
    ).toBe("unsupported")
  })

  test("a tapped button becomes button_reply with the title only", () => {
    const content = toPublicMessageContent(message({ text: "Yes" }), {
      title: "Yes",
    })
    expect(content).toEqual({
      kind: "button_reply",
      title: "Yes",
      attachments: [],
    })
  })

  test("a known attribute kind wins over a tap descriptor", () => {
    expect(
      toPublicMessageContent(
        message({ contentAttributes: { type: "reel_share" } }),
        { title: "x" },
      ).kind,
    ).toBe("reel_share")
  })

  test("email: allowlisted fields and plain body, never the html", () => {
    const content = attributes({
      email: {
        subject: "Hi",
        from: "a@x.test",
        to: ["b@x.test"],
        cc: [],
        html: "<script>x</script>",
        messageId: "m",
        references: ["r"],
      },
    })
    expect(content).toMatchObject({
      kind: "email",
      subject: "Hi",
      from: "a@x.test",
      to: ["b@x.test"],
      cc: [],
      text: "hello",
    })
    expect(JSON.stringify(content)).not.toContain("script")
    expect(JSON.stringify(content)).not.toContain("references")
  })

  test("contact card keeps name, phones and emails", () => {
    expect(
      attributes({
        contacts: [
          {
            name: { formatted_name: "Ann" },
            phones: [{ phone: "+1", wa_id: "1" }],
            emails: [{ email: "a@x.test" }],
          },
        ],
      }),
    ).toMatchObject({
      kind: "contact_card",
      contacts: [{ name: "Ann", phones: ["+1"], emails: ["a@x.test"] }],
    })
  })

  test("template keeps name and language only", () => {
    const content = attributes({
      type: "whatsapp_template",
      template: { name: "promo", language: "en", id: "t", params: { a: "1" } },
    })
    expect(content).toMatchObject({
      kind: "template",
      name: "promo",
      language: "en",
    })
    expect(JSON.stringify(content)).not.toContain("params")
  })

  test("story and reel kinds", () => {
    expect(
      attributes({
        type: "story_reply",
        story: { id: "s1", url: "https://cdn/x" },
      }),
    ).toMatchObject({ kind: "story_reply", story_id: "s1" })
    expect(attributes({ type: "story_mention" }).kind).toBe("story_mention")
    expect(attributes({ type: "reel_share" }).kind).toBe("reel_share")
  })

  test("shared post", () => {
    expect(
      attributes({
        type: "shared_post",
        sharedPost: { postId: "p", url: "https://t/x" },
      }),
    ).toMatchObject({ kind: "shared_post", post_id: "p", url: "https://t/x" })
  })

  test("channel order and WhatsApp raw order", () => {
    expect(
      attributes({ type: "channel_order", title: "Order", amountText: "$5" }),
    ).toMatchObject({ kind: "order", title: "Order", amount_text: "$5" })
    expect(
      attributes({
        catalog_id: "c",
        text: "note",
        product_items: [
          {
            product_retailer_id: "sku",
            quantity: 2,
            item_price: 3,
            currency: "USD",
          },
        ],
      }),
    ).toMatchObject({
      kind: "order",
      note: "note",
      items: [
        { retailer_id: "sku", quantity: 2, item_price: 3, currency: "USD" },
      ],
    })
  })

  test("outgoing product message", () => {
    expect(
      attributes({
        type: "product_message",
        payload: {
          display: "carousel",
          body: "b",
          items: [
            {
              productId: "p1",
              name: "Shoe",
              imageUrl: null,
              price: 9,
              currency: "USD",
              catalogReference: {
                source: "metaCatalog",
                catalogId: "c",
                retailerId: "sku",
              },
            },
          ],
        },
      }),
    ).toMatchObject({
      kind: "product",
      items: [{ retailer_id: "sku", product_id: "p1", name: "Shoe", price: 9 }],
    })
  })

  test("form response never carries the flow token or nested objects", () => {
    const content = attributes({
      type: "whatsapp_flow_response",
      name: "Survey",
      flowToken: "secret-token",
      decoded: { flowId: "f" },
      flowResponse: {
        flow_token: "secret-token",
        q1: "yes",
        q2: ["a", "b"],
        files: { x: { url: "https://f" } },
      },
    })
    expect(content).toMatchObject({
      kind: "form_response",
      name: "Survey",
      answers: { q1: "yes", q2: ["a", "b"] },
    })
    expect(JSON.stringify(content)).not.toContain("secret-token")
    expect(JSON.stringify(content)).not.toContain("https://f")
  })

  test("call keeps direction, status and duration", () => {
    expect(
      attributes({
        type: "whatsapp_call",
        direction: "userInitiated",
        status: "completed",
        durationSeconds: 12,
        callId: "c",
      }),
    ).toMatchObject({
      kind: "call",
      direction: "userInitiated",
      status: "completed",
      duration_seconds: 12,
    })
  })

  test("payment method drops card details", () => {
    const content = attributes({
      type: "whatsapp_payment_method",
      paymentMethod: "offsite_card_pay",
      lastFourDigits: "4242",
      credentialId: "cred",
      raw: {},
    })
    expect(content).toMatchObject({
      kind: "payment_method",
      payment_method: "offsite_card_pay",
    })
    expect(JSON.stringify(content)).not.toContain("4242")
    expect(JSON.stringify(content)).not.toContain("cred")
  })

  test("unsupported content keeps the channel label", () => {
    expect(
      attributes({ type: "unsupported_content", channelContentType: "poll" }),
    ).toMatchObject({ kind: "unsupported", channel_content_type: "poll" })
  })

  test.each([
    "whatsapp_call_permission_reply",
    "whatsapp_call_permission_request",
    "channel_post",
    "something_new",
  ])("a stored type with no public form (%s) is unsupported", (type) => {
    expect(attributes({ type }).kind).toBe("unsupported")
  })

  test("a malformed known type is unsupported, not a crash", () => {
    expect(attributes({ type: "story_reply", story: 5 }).kind).toBe(
      "unsupported",
    )
  })

  test("extra stamps next to plain text are ignored", () => {
    expect(
      attributes({ sentFromInbox: true, flowId: "f", metadata: { a: 1 } }).kind,
    ).toBe("text")
  })

  test("text over the cap is cut on a character boundary and flagged", () => {
    const text = "é".repeat(PUBLIC_MESSAGE_TEXT_MAX_BYTES)
    const content = toPublicMessageContent(message({ text }))
    expect(content).toMatchObject({ kind: "text", truncated: true })
    const cut = (content as { text: string }).text
    expect(new TextEncoder().encode(cut).length).toBeLessThanOrEqual(
      PUBLIC_MESSAGE_TEXT_MAX_BYTES,
    )
    expect(cut).not.toContain("\uFFFD")
  })

  test("text at the cap is kept whole", () => {
    const text = "a".repeat(PUBLIC_MESSAGE_TEXT_MAX_BYTES)
    expect(toPublicMessageContent(message({ text }))).toMatchObject({
      truncated: false,
    })
  })
})

describe("flow template messages (generic template type)", () => {
  test.each([
    [
      "button template",
      {
        type: "template",
        payload: {
          templateType: "button",
          buttons: [{ id: "b1", title: "Yes", payload: "secret-payload" }],
        },
      },
    ],
    [
      "carousel template",
      {
        type: "template",
        payload: {
          templateType: "carousel",
          cards: [{ id: "c1", title: "Card", buttons: [] }],
        },
      },
    ],
    ["messenger flow button", { type: "messenger_template", payload: {} }],
  ])("%s keeps the message text", (_name, contentAttributes) => {
    const content = toPublicMessageContent(
      message({ text: "Pick one", contentAttributes }),
    )
    expect(content.kind).toBe(
      contentAttributes.type === "template" ? "text" : "template",
    )
    if (content.kind === "text") {
      expect(content.text).toBe("Pick one")
    }
    expect(JSON.stringify(content)).not.toContain("secret-payload")
  })
})

describe("location coordinates as each channel stores them", () => {
  const locate = (contentAttributes: unknown) =>
    toPublicMessageContent(
      message({ contentType: "location", contentAttributes }),
    )

  test.each([
    ["WhatsApp numbers", { latitude: 10.5, longitude: 106.7, name: "A" }],
    ["LINE / Zalo strings", { latitude: "10.5", longitude: "106.7" }],
    ["padded strings", { latitude: " 10.5 ", longitude: " 106.7 " }],
  ])("%s", (_name, attributes) => {
    expect(locate(attributes)).toMatchObject({
      kind: "location",
      latitude: 10.5,
      longitude: 106.7,
    })
  })

  test.each([
    { latitude: "abc", longitude: "1" },
    { latitude: "", longitude: "1" },
    { latitude: "Infinity", longitude: "1" },
  ])("non-numeric coordinates %j are unsupported", (attributes) => {
    expect(locate(attributes).kind).toBe("unsupported")
  })
})

describe("stored shapes from the SDK helpers", () => {
  test("legacy story reply without a type", () => {
    expect(attributes({ storyReply: { id: "s9" } })).toMatchObject({
      kind: "story_reply",
      story_id: "s9",
    })
  })

  test("a channel order without an amount is unsupported", () => {
    expect(attributes({ type: "channel_order" }).kind).toBe("unsupported")
  })

  test("a product message without a payload is unsupported", () => {
    expect(attributes({ type: "product_message" }).kind).toBe("unsupported")
  })
})

describe("size caps", () => {
  const long = "x".repeat(5000)

  test("every free-form string field is capped", () => {
    const content = attributes({
      contacts: [
        {
          name: { formatted_name: long },
          phones: [{ phone: long }],
          emails: [{ email: long }],
        },
      ],
    })
    const card = (content as { contacts: { name: string; phones: string[] }[] })
      .contacts[0]
    expect(card.name.length).toBeLessThanOrEqual(256)
    expect(card.phones[0].length).toBeLessThanOrEqual(256)
  })

  test("email subject and address lists are capped", () => {
    const content = attributes({
      email: {
        subject: long,
        from: long,
        to: Array.from({ length: 500 }, () => long),
        cc: [],
      },
    })
    expect(content).toMatchObject({ kind: "email" })
    const email = content as { subject: string; to: string[] }
    expect(email.subject.length).toBeLessThanOrEqual(256)
    expect(email.to.length).toBeLessThanOrEqual(50)
  })

  test("a tapped title and location labels are capped", () => {
    expect(
      (toPublicMessageContent(message(), { title: long }) as { title: string })
        .title.length,
    ).toBeLessThanOrEqual(256)
    const place = toPublicMessageContent(
      message({
        contentType: "location",
        contentAttributes: {
          latitude: 1,
          longitude: 2,
          name: long,
          address: long,
        },
      }),
    ) as { name: string; address: string }
    expect(place.name.length).toBeLessThanOrEqual(256)
    expect(place.address.length).toBeLessThanOrEqual(256)
  })

  test("form answers, including array answers, are bounded", () => {
    const content = attributes({
      type: "whatsapp_flow_response",
      flowResponse: {
        ...Object.fromEntries(
          Array.from({ length: 300 }, (_, index) => [`q${index}`, long]),
        ),
        list: Array.from({ length: 100 }, () => long),
      },
    })
    expect(content).toMatchObject({ kind: "form_response", truncated: true })
    expect(
      new TextEncoder().encode(JSON.stringify(content)).length,
    ).toBeLessThanOrEqual(PUBLIC_MESSAGE_CONTENT_MAX_BYTES)
  })

  test("the worst case of every list-heavy kind stays within the content budget and is marked truncated", () => {
    const heavy = [
      attributes({
        contacts: Array.from({ length: 200 }, () => ({
          name: { formatted_name: long },
          phones: Array.from({ length: 50 }, () => ({ phone: long })),
          emails: Array.from({ length: 50 }, () => ({ email: long })),
        })),
      }),
      attributes({
        catalog_id: "c",
        text: long,
        product_items: Array.from({ length: 500 }, () => ({
          product_retailer_id: long,
          quantity: 1,
          item_price: 1,
          currency: long,
        })),
      }),
      toPublicMessageContent(
        message({
          text: "é".repeat(100_000),
          attachments: Array.from({ length: 100 }, (_, index) => ({
            id: String(index),
            fileType: "file" as const,
            mimeType: long,
            name: long,
            size: 1,
          })),
        }),
      ),
    ]
    for (const content of heavy) {
      expect(
        new TextEncoder().encode(JSON.stringify(content)).length,
      ).toBeLessThanOrEqual(PUBLIC_MESSAGE_CONTENT_MAX_BYTES)
      expect(publicMessageContentSchema.safeParse(content).success).toBe(true)
      expect(content).toMatchObject({ truncated: true })
    }
  })
})

describe("kind coverage", () => {
  const samples: Record<(typeof PUBLIC_MESSAGE_KINDS)[number], () => unknown> =
    {
      text: () => toPublicMessageContent(message()),
      media: () =>
        toPublicMessageContent(
          message({
            attachments: [
              {
                id: "1",
                fileType: "file",
                mimeType: "a/b",
                name: null,
                size: 1,
              },
            ],
          }),
        ),
      location: () =>
        toPublicMessageContent(
          message({
            contentType: "location",
            contentAttributes: { latitude: 1, longitude: 2 },
          }),
        ),
      button_reply: () => toPublicMessageContent(message(), { title: "t" }),
      email: () =>
        attributes({ email: { subject: "s", from: "f", to: [], cc: [] } }),
      contact_card: () => attributes({ contacts: [] }),
      template: () =>
        attributes({
          type: "whatsapp_template",
          template: { name: "n", language: "en" },
        }),
      story_reply: () =>
        attributes({ type: "story_reply", story: { id: "s" } }),
      story_mention: () => attributes({ type: "story_mention" }),
      reel_share: () => attributes({ type: "reel_share" }),
      shared_post: () =>
        attributes({ type: "shared_post", sharedPost: { postId: "p" } }),
      order: () => attributes({ type: "channel_order", amountText: "1" }),
      product: () =>
        attributes({ type: "product_message", payload: { items: [] } }),
      form_response: () =>
        attributes({ type: "whatsapp_flow_response", flowResponse: {} }),
      call: () =>
        attributes({ type: "whatsapp_call", direction: "d", status: "s" }),
      payment_method: () =>
        attributes({ type: "whatsapp_payment_method", paymentMethod: "m" }),
      unsupported: () => attributes({ type: "unknown" }),
    }

  test("the mapper can produce every declared kind, each valid against the public schema", () => {
    expect(Object.keys(samples).sort()).toEqual(
      [...PUBLIC_MESSAGE_KINDS].sort(),
    )
    for (const [kind, sample] of Object.entries(samples)) {
      const parsed = publicMessageContentSchema.parse(sample())
      expect(parsed.kind).toBe(kind)
    }
  })
})
