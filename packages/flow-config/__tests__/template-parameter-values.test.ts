import { describe, expect, test } from "vitest"
import {
  applyMessengerTemplateParameterValues,
  applyWaTemplateParameterValues,
  describeMessengerTemplateParameters,
  describeWaTemplateParameters,
  flattenMessengerTemplateParams,
  messengerTemplateSignature,
  type TemplateComponent,
  type TemplateComponentButton,
} from "../src"

const positional: TemplateComponent[] = [
  { type: "HEADER", format: "IMAGE" },
  { type: "BODY", text: "Hi {{1}}, order {{2}} is ready" },
  {
    type: "BUTTONS",
    buttons: [
      { type: "PHONE_NUMBER", text: "Call", phone_number: "+84" },
      { type: "URL", text: "Track", url: "https://x.io/{{1}}" },
      { type: "COPY_CODE", text: "Copy" },
    ],
  },
]

describe("WhatsApp template parameters", () => {
  test("lists one key per value to fill", () => {
    expect(
      describeWaTemplateParameters(positional).map((spec) => spec.key),
    ).toEqual(["header", "body.1", "body.2", "button.1", "button.2"])
  })

  test("builds the nested params with dense button slots", () => {
    const result = applyWaTemplateParameterValues(positional, {
      header: "https://cdn.x.io/a.jpg",
      "body.1": "Ann",
      "body.2": "#42",
      "button.1": "abc",
      "button.2": "SAVE10",
    })

    expect(result.missing).toEqual([])
    expect(result.unknown).toEqual([])
    expect(result.params).toEqual({
      header: [{ type: "image", image: { link: "https://cdn.x.io/a.jpg" } }],
      body: [
        { type: "text", text: "Ann" },
        { type: "text", text: "#42" },
      ],
      button: [
        { sub_type: "url", index: 1, text: "abc" },
        { sub_type: "copy_code", index: 2, coupon_code: "SAVE10" },
      ],
    })
  })

  test("named placeholders keep parameter_name and are keyed by name", () => {
    const result = applyWaTemplateParameterValues(
      [{ type: "BODY", text: "Order {{order_id}} for {{name}}" }],
      { "body.order_id": "42", "body.name": "Ann" },
    )

    expect(result.params.body).toEqual([
      { type: "text", text: "42", parameter_name: "order_id" },
      { type: "text", text: "Ann", parameter_name: "name" },
    ])
  })

  test("reports missing, unknown and empty keys", () => {
    const result = applyWaTemplateParameterValues(positional, {
      header: "https://cdn.x.io/a.jpg",
      "body.1": "  ",
      nope: "x",
    })

    expect(result.missing).toEqual(["body.1", "body.2", "button.1", "button.2"])
    expect(result.unknown).toEqual(["nope"])
  })

  test("location headers take latitude/longitude, name and address optional", () => {
    const result = applyWaTemplateParameterValues(
      [{ type: "HEADER", format: "LOCATION" }],
      { "header.latitude": "10.7", "header.longitude": "106.7" },
    )

    expect(result.missing).toEqual([])
    expect(result.params.header?.[0]?.location).toEqual({
      latitude: "10.7",
      longitude: "106.7",
      name: "",
      address: "",
    })
  })

  test("carousel cards are keyed by card index", () => {
    const result = applyWaTemplateParameterValues(
      [
        {
          type: "CAROUSEL",
          cards: [
            {
              card_index: 0,
              components: [
                { type: "HEADER", format: "IMAGE" },
                { type: "BODY", text: "Card {{1}}" },
              ],
            },
          ],
        },
      ],
      { "card.0.header": "https://cdn.x.io/c.jpg", "card.0.body.1": "one" },
    )

    expect(result.missing).toEqual([])
    expect(result.params.carousel).toEqual([
      {
        card_index: 0,
        header: [{ type: "image", image: { link: "https://cdn.x.io/c.jpg" } }],
        body: [{ type: "text", text: "one" }],
      },
    ])
  })

  test("a limited-time offer needs a positive millisecond timestamp", () => {
    const components: TemplateComponent[] = [
      {
        type: "LIMITED_TIME_OFFER",
        limited_time_offer: { has_expiration: true },
      },
    ]

    expect(
      applyWaTemplateParameterValues(components, {
        "offer.expiration_ms": "soon",
      }).invalid,
    ).toEqual(["offer.expiration_ms"])
    expect(
      applyWaTemplateParameterValues(components, {
        "offer.expiration_ms": "1767225600000",
      }).params.limited_time_offer,
    ).toEqual({ expiration_time_ms: 1_767_225_600_000 })
  })

  test("a multi-product button is reported as unsupported", () => {
    const result = applyWaTemplateParameterValues(
      [{ type: "BUTTONS", buttons: [{ type: "MPM", text: "View" }] }],
      {},
    )

    expect(result.unsupported).toEqual(["button.0"])
  })
})

describe("Messenger template parameters", () => {
  const components = [
    { type: "HEADER", format: "TEXT", text: "Hello {{1}}" },
    { type: "BODY", text: "Your code is {{1}}" },
    {
      type: "BUTTONS",
      buttons: [{ type: "URL", text: "Open", url: "https://x.io/{{1}}" }],
    },
  ]

  test("lists header, body and URL button keys", () => {
    expect(
      describeMessengerTemplateParameters(components).map((spec) => spec.key),
    ).toEqual(["header.1", "body.1", "button.0"])
  })

  test("builds positional params without parameter_name", () => {
    const result = applyMessengerTemplateParameterValues(
      components,
      "POSITIONAL",
      { "header.1": "Ann", "body.1": "1234", "button.0": "abc" },
    )

    expect(result.missing).toEqual([])
    expect(result.params).toEqual({
      header: [{ type: "text", text: "Ann" }],
      body: [{ text: "1234" }],
      button: [{ sub_type: "url", index: 0, text: "abc" }],
    })
  })
})

describe("flattenMessengerTemplateParams", () => {
  const components = [
    { type: "HEADER", format: "TEXT", text: "Hello {{1}}" },
    { type: "BODY", text: "Code {{1}} for {{2}}" },
    {
      type: "BUTTONS",
      buttons: [
        { type: "PHONE_NUMBER", text: "Call", phone_number: "+84" },
        { type: "URL", text: "Open", url: "https://x.io/{{1}}" },
      ],
    },
  ]

  test("is the inverse of applying the flat values", () => {
    const values = {
      "header.1": "Ann",
      "body.1": "1234",
      "body.2": "{{first_name}}",
      "button.1": "abc",
    }
    const { params } = applyMessengerTemplateParameterValues(
      components,
      "POSITIONAL",
      values,
    )

    expect(flattenMessengerTemplateParams(components, params)).toEqual(values)
  })

  test("round-trips a repeated and an out-of-order placeholder by its real token", () => {
    const repeated = [{ type: "BODY", text: "{{1}} and {{1}}" }]
    const repeatedApplied = applyMessengerTemplateParameterValues(
      repeated,
      "POSITIONAL",
      { "body.1": "Ann" },
    )
    expect(
      flattenMessengerTemplateParams(repeated, repeatedApplied.params),
    ).toEqual({ "body.1": "Ann" })

    const reordered = [{ type: "BODY", text: "{{2}} then {{1}}" }]
    const values = { "body.1": "one", "body.2": "two" }
    const reorderedApplied = applyMessengerTemplateParameterValues(
      reordered,
      "POSITIONAL",
      values,
    )
    expect(
      flattenMessengerTemplateParams(reordered, reorderedApplied.params),
    ).toEqual(values)
  })

  test("keys a URL button by its Meta index when a quick reply comes first", () => {
    const withQuickReply = [
      {
        type: "BUTTONS",
        buttons: [
          { type: "QUICK_REPLY", text: "Hi" },
          { type: "URL", text: "Open", url: "https://x.io/{{1}}" },
        ],
      },
    ]
    const { params } = applyMessengerTemplateParameterValues(
      withQuickReply,
      "POSITIONAL",
      { "button.1": "saved" },
    )
    expect(flattenMessengerTemplateParams(withQuickReply, params)).toEqual({
      "button.1": "saved",
    })
  })

  test("leaves blank values out and keys NAMED templates by name", () => {
    const named = [{ type: "BODY", text: "Hi {{name}}, order {{order}}" }]
    const { params } = applyMessengerTemplateParameterValues(named, "NAMED", {
      "body.name": "Ann",
    })

    expect(flattenMessengerTemplateParams(named, params)).toEqual({
      "body.name": "Ann",
    })
  })
})

describe("template parameter edge cases", () => {
  test("values are sent as given; only blank counts as missing", () => {
    const wa = applyWaTemplateParameterValues(
      [{ type: "BODY", text: "Hi {{1}}" }],
      { "body.1": " Ann " },
    )
    expect(wa.params.body).toEqual([{ type: "text", text: " Ann " }])

    const messenger = applyMessengerTemplateParameterValues(
      [{ type: "BODY", text: "Hi {{1}}" }],
      "POSITIONAL",
      { "body.1": " Ann " },
    )
    expect(messenger.params.body).toEqual([{ text: " Ann " }])
  })

  test("a placeholder used twice is one key filling both slots", () => {
    const components: TemplateComponent[] = [
      { type: "BODY", text: "{{1}} and again {{1}}" },
    ]

    expect(describeWaTemplateParameters(components)).toHaveLength(1)
    expect(
      applyWaTemplateParameterValues(components, { "body.1": "Ann" }).params
        .body,
    ).toEqual([
      { type: "text", text: "Ann" },
      { type: "text", text: "Ann" },
    ])
  })

  test("a template without variables needs no keys", () => {
    const components: TemplateComponent[] = [
      { type: "BODY", text: "Thanks for your order" },
      { type: "BUTTONS", buttons: [{ type: "QUICK_REPLY", text: "OK" }] },
    ]

    expect(describeWaTemplateParameters(components)).toEqual([])
    expect(applyWaTemplateParameterValues(components, {})).toMatchObject({
      params: {},
      missing: [],
      unknown: [],
    })
  })

  test("catalog is optional; FLOW buttons keep the builder skeleton", () => {
    const components: TemplateComponent[] = [
      {
        type: "BUTTONS",
        buttons: [
          { type: "CATALOG", text: "Shop" },
          { type: "FLOW", text: "Book", flow_id: 123, navigate_screen: "S1" },
        ],
      },
    ]

    expect(describeWaTemplateParameters(components)).toEqual([
      {
        key: "button.0",
        component: "button",
        kind: "catalog_product",
        required: false,
      },
    ])
    const result = applyWaTemplateParameterValues(components, {})
    expect(result.missing).toEqual([])
    expect(result.params.button).toEqual([
      { sub_type: "catalog", index: 0, thumbnail_product_retailer_id: "" },
      {
        sub_type: "flow",
        index: 1,
        flowSourceId: "123",
        navigateScreenId: "S1",
        fieldMappings: [],
      },
    ])
  })

  test("carousel card buttons are keyed by card and button index", () => {
    const result = applyWaTemplateParameterValues(
      [
        {
          type: "CAROUSEL",
          cards: [
            {
              card_index: 1,
              components: [
                {
                  type: "BUTTONS",
                  buttons: [
                    { type: "QUICK_REPLY", text: "Hi" },
                    { type: "URL", text: "Go", url: "https://x.io/{{1}}" },
                  ],
                },
              ],
            },
          ],
        },
      ],
      { "card.1.button.1": "sku-9" },
    )

    expect(result.missing).toEqual([])
    expect(result.params.carousel).toEqual([
      {
        card_index: 1,
        button: [{ sub_type: "url", index: 1, text: "sku-9" }],
      },
    ])
  })

  test("a Messenger IMAGE header with a variable asks for the header text", () => {
    const components = [
      { type: "HEADER", format: "IMAGE", text: "Hello {{1}}" },
    ]

    expect(
      describeMessengerTemplateParameters(components).map((spec) => spec.key),
    ).toEqual(["header.1"])
    expect(
      applyMessengerTemplateParameterValues(components, "POSITIONAL", {
        "header.1": "Ann",
      }).params.header,
    ).toEqual([{ type: "text", text: "Ann" }])
  })

  test("every described key is accepted by apply, and nothing else", () => {
    const components: TemplateComponent[] = [
      ...positional,
      {
        type: "LIMITED_TIME_OFFER",
        limited_time_offer: { has_expiration: true },
      },
      {
        type: "CAROUSEL",
        cards: [
          {
            card_index: 0,
            components: [
              { type: "HEADER", format: "VIDEO" },
              { type: "BODY", text: "{{1}}" },
            ],
          },
        ],
      },
    ]
    const values = Object.fromEntries(
      describeWaTemplateParameters(components).map((spec) => [
        spec.key,
        spec.kind === "expiration_ms" ? "1893456000000" : "v",
      ]),
    )

    expect(applyWaTemplateParameterValues(components, values)).toMatchObject({
      missing: [],
      unknown: [],
      invalid: [],
      unsupported: [],
    })
  })
})

describe("payment request template parameters", () => {
  const pix = {
    type: "PAYMENT_REQUEST",
    text: "Copy Pix code",
    payment_setting: { type: "pix_dynamic_code" },
  }
  const boleto = { type: "PAYMENT_REQUEST", text: "Copy Boleto code" }
  const link = { type: "PAYMENT_REQUEST", text: "Open payment link" }
  const card = { type: "PAYMENT_REQUEST", text: "Review payment" }
  const withButtons = (
    ...buttons: TemplateComponentButton[]
  ): TemplateComponent[] => [
    { type: "BODY", text: "Pay" },
    { type: "BUTTONS", buttons },
  ]

  test("lists the per-customer keys of each method, never the method itself", () => {
    expect(describeWaTemplateParameters(withButtons(pix))).toEqual([
      {
        key: "button.0",
        component: "button",
        kind: "pix_code",
        required: true,
      },
      {
        key: "button.0.amount",
        component: "button",
        kind: "payment_amount",
        required: false,
      },
    ])
    expect(
      describeWaTemplateParameters(withButtons(boleto)).map((s) => s.kind),
    ).toEqual(["boleto_digitable_line"])
    expect(
      describeWaTemplateParameters(withButtons(link)).map((s) => s.kind),
    ).toEqual(["payment_link_url"])
    expect(
      describeWaTemplateParameters(withButtons(card)).map((s) => [
        s.key,
        s.kind,
        s.required,
      ]),
    ).toEqual([
      ["button.0", "card_last_four_digits", true],
      ["button.0.amount", "payment_amount", true],
      ["button.0.credential_id", "card_credential_id", false],
    ])
  })

  test("fills the payment request of the button at its own index", () => {
    const result = applyWaTemplateParameterValues(
      withButtons({ type: "QUICK_REPLY", text: "Later" }, pix),
      { "button.1": "000201", "button.1.amount": "12.34" },
    )

    expect(result.missing).toEqual([])
    expect(result.invalid).toEqual([])
    expect(result.params.button).toEqual([
      {
        sub_type: "payment_request",
        index: 1,
        payment_request: { method: "pix", code: "000201", amount: "12.34" },
      },
    ])
  })

  test("a missing required value is reported, an optional one is not", () => {
    const result = applyWaTemplateParameterValues(withButtons(pix), {})
    expect(result.missing).toEqual(["button.0"])

    const cardResult = applyWaTemplateParameterValues(withButtons(card), {
      "button.0": "4242",
    })
    expect(cardResult.missing).toEqual(["button.0.amount"])
  })

  test("malformed literals are invalid; variables are accepted", () => {
    const result = applyWaTemplateParameterValues(withButtons(link, card), {
      "button.0": "not a url",
      "button.1": "42",
      "button.1.amount": "{{total}}",
    })
    expect(result.invalid).toEqual(["button.0", "button.1"])

    const ok = applyWaTemplateParameterValues(withButtons(link), {
      "button.0": "{{pay_url}}",
    })
    expect(ok.invalid).toEqual([])
    expect(ok.params.button?.[0]?.payment_request).toEqual({
      method: "payment_link",
      url: "{{pay_url}}",
    })
  })

  test("a button whose method cannot be told is unsupported", () => {
    const result = applyWaTemplateParameterValues(
      withButtons({ type: "PAYMENT_REQUEST", text: "Pay now" }),
      {},
    )
    expect(result.unsupported).toEqual(["button.0"])
    expect(
      describeWaTemplateParameters(
        withButtons({ type: "PAYMENT_REQUEST", text: "Pay now" }),
      ),
    ).toEqual([])
  })

  test("a payment button inside a carousel card is unsupported", () => {
    const components: TemplateComponent[] = [
      {
        type: "CAROUSEL",
        cards: [
          {
            card_index: 0,
            components: [{ type: "BUTTONS", buttons: [pix] }],
          },
        ],
      },
    ]
    expect(applyWaTemplateParameterValues(components, {}).unsupported).toEqual([
      "card.0.button.0",
    ])
  })

  test("keys of another method are unknown", () => {
    const result = applyWaTemplateParameterValues(withButtons(boleto), {
      "button.0": "1234",
      "button.0.amount": "10",
    })
    expect(result.unknown).toEqual(["button.0.amount"])
  })
})

describe("messengerTemplateSignature", () => {
  const body = [{ type: "BODY", text: "Hi {{1}} {{2}}" }]

  test("is JSON of the format and the sorted fields, so SQL can read the fields back", () => {
    const signature = messengerTemplateSignature({
      parameterFormat: "POSITIONAL",
      components: body,
    })

    expect(JSON.parse(signature)).toEqual([
      "POSITIONAL",
      [
        ["body.1", "body", "text", true, "{{1}}"],
        ["body.2", "body", "text", true, "{{2}}"],
      ],
    ])
  })

  test("the same fields give the same signature whatever the wording", () => {
    const sign = (text: string) =>
      messengerTemplateSignature({
        parameterFormat: "POSITIONAL",
        components: [{ type: "BODY", text }],
      })

    expect(sign("Hi {{1}} {{2}}")).toBe(sign("Xin chào {{1}}, đơn {{2}}"))
  })

  test("another format, more fields or fewer fields differ", () => {
    const sign = (parameterFormat: string, text: string) =>
      messengerTemplateSignature({
        parameterFormat,
        components: [{ type: "BODY", text }],
      })
    const base = sign("POSITIONAL", "Hi {{1}} {{2}}")

    expect(sign("NAMED", "Hi {{1}} {{2}}")).not.toBe(base)
    expect(sign("POSITIONAL", "Hi {{1}}")).not.toBe(base)
    expect(sign("POSITIONAL", "Hi {{1}} {{2}} {{3}}")).not.toBe(base)
  })

  test("a template with nothing to fill has an empty field list", () => {
    expect(
      JSON.parse(
        messengerTemplateSignature({
          parameterFormat: "POSITIONAL",
          components: [{ type: "BODY", text: "Thanks!" }],
        }),
      )[1],
    ).toEqual([])
  })
})
