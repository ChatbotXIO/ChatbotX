import { describe, expect, test } from "vitest"
import {
  addQuickReplySourcePayloads,
  bindWaTemplateQuickReplyButtons,
  buttonStepDefaultFn,
  encodeButtonPayload,
  extractParameterInfos,
  extractTemplateParams,
  extractTemplateQuickReplyButtons,
  seedWaTemplateStepButtons,
  sendWaTemplateMessageStepSchema,
  stepTypes,
  type TemplateComponent,
  WA_TEMPLATE_STATUS_BUTTON_COUNT,
} from "../src"

const buttonsComponent = (
  buttons: Record<string, unknown>[],
): TemplateComponent =>
  ({ type: "BUTTONS", buttons }) as unknown as TemplateComponent

// The failing production shape: a static (non-parameterized) button BEFORE a
// parameterized one, so dense param positions diverge from template indexes.
const staticUrlThenQuickReply = [
  buttonsComponent([
    { type: "URL", text: "Clique aqui", url: "https://example.com/a" },
    { type: "QUICK_REPLY", text: "Parar mensagens" },
  ]),
]

describe("extractTemplateParams — quick replies are zero-config", () => {
  test("creates NO param entry for quick reply buttons", () => {
    const params = extractTemplateParams(staticUrlThenQuickReply)
    expect(params.button).toBeUndefined()
  })

  test("still creates entries for dynamic URL buttons, with template index preserved", () => {
    const params = extractTemplateParams([
      buttonsComponent([
        { type: "QUICK_REPLY", text: "Stop" },
        { type: "URL", text: "Shop", url: "https://example.com/{{1}}" },
      ]),
    ])

    expect(params.button).toEqual([{ sub_type: "url", index: 1, text: "" }])
  })
})

describe("extractParameterInfos — dense paramIndex for button fields", () => {
  test("emits no parameter info for quick reply buttons", () => {
    const infos = extractParameterInfos(staticUrlThenQuickReply)
    expect(infos).toEqual([])
  })

  test("paramIndex is the dense position while buttonIndex stays the template index", () => {
    const infos = extractParameterInfos([
      buttonsComponent([
        { type: "PHONE_NUMBER", text: "Call", phone_number: "+15550001111" },
        { type: "URL", text: "Shop", url: "https://example.com/{{1}}" },
        { type: "COPY_CODE", text: "Copy" },
      ]),
    ])

    expect(infos).toEqual([
      expect.objectContaining({
        buttonSubType: "url",
        buttonIndex: 1,
        paramIndex: 0,
      }),
      expect.objectContaining({
        buttonSubType: "copy_code",
        buttonIndex: 2,
        paramIndex: 1,
      }),
    ])
  })
})

describe("extractTemplateQuickReplyButtons", () => {
  test("returns quick replies with their template button index", () => {
    expect(extractTemplateQuickReplyButtons(staticUrlThenQuickReply)).toEqual([
      { templateButtonIndex: 1, text: "Parar mensagens" },
    ])
  })

  test("returns an empty list when the template has no quick replies", () => {
    expect(
      extractTemplateQuickReplyButtons([
        buttonsComponent([
          { type: "URL", text: "Open", url: "https://example.com" },
        ]),
      ]),
    ).toEqual([])
  })
})

describe("seedWaTemplateStepButtons", () => {
  const statusButtons = [
    buttonStepDefaultFn({ label: "Delivered" }),
    buttonStepDefaultFn({ label: "Failed" }),
  ]

  test("keeps the status branches in front and appends one button per quick reply", () => {
    const seeded = seedWaTemplateStepButtons(
      statusButtons,
      staticUrlThenQuickReply,
    )

    expect(seeded).toHaveLength(WA_TEMPLATE_STATUS_BUTTON_COUNT + 1)
    expect(seeded[0]).toBe(statusButtons[0])
    expect(seeded[1]).toBe(statusButtons[1])
    expect(seeded[2].label).toBe("Parar mensagens")
  })

  test("truncates quick reply labels to the step button label limit", () => {
    const seeded = seedWaTemplateStepButtons(statusButtons, [
      buttonsComponent([{ type: "QUICK_REPLY", text: "A".repeat(25) }]),
    ])

    expect(seeded[2].label).toBe("A".repeat(20))
  })

  test("reselecting a template with the same quick replies keeps button ids (edges survive)", () => {
    const firstSeed = seedWaTemplateStepButtons(
      statusButtons,
      staticUrlThenQuickReply,
    )
    const secondSeed = seedWaTemplateStepButtons(
      firstSeed,
      staticUrlThenQuickReply,
    )

    expect(secondSeed[2]).toBe(firstSeed[2])
  })

  test("a template text edit keeps the button's id and configured action — only the label follows", () => {
    const firstSeed = seedWaTemplateStepButtons(
      statusButtons,
      staticUrlThenQuickReply,
    )
    const renamedTemplate = [
      buttonsComponent([
        { type: "URL", text: "Clique aqui", url: "https://example.com/a" },
        { type: "QUICK_REPLY", text: "Stop now" },
      ]),
    ]

    const secondSeed = seedWaTemplateStepButtons(firstSeed, renamedTemplate)

    expect(secondSeed[2].id).toBe(firstSeed[2].id)
    expect(secondSeed[2].label).toBe("Stop now")
  })

  test("switching to a template without quick replies drops the tail but keeps status branches", () => {
    const seeded = seedWaTemplateStepButtons(
      seedWaTemplateStepButtons(statusButtons, staticUrlThenQuickReply),
      [buttonsComponent([{ type: "URL", text: "Open", url: "https://x.co" }])],
    )

    expect(seeded).toEqual(statusButtons)
  })
})

describe("sendWaTemplateMessageStepSchema — legacy data and configured buttons", () => {
  const baseStep = {
    id: "1",
    nodeId: "node-1",
    stepType: stepTypes.enum.sendWaTemplateMessage,
    template: {
      id: "tmpl-1",
      name: "tpl",
      language: "en",
      inboxId: null,
      params: {},
    },
    buttons: [],
  }

  test("accepts and strips null holes persisted by the old sparse form arrays", () => {
    const parsed = sendWaTemplateMessageStepSchema.parse({
      ...baseStep,
      template: {
        ...baseStep.template,
        params: {
          button: [null, { sub_type: "quick_reply", index: 1, payload: "" }],
        },
      },
    })

    expect(parsed.template.params.button).toEqual([
      { sub_type: "quick_reply", index: 1, payload: "" },
    ])
  })

  test("strips null holes inside carousel card buttons too", () => {
    const parsed = sendWaTemplateMessageStepSchema.parse({
      ...baseStep,
      template: {
        ...baseStep.template,
        params: {
          carousel: [
            {
              card_index: 0,
              button: [null, { sub_type: "url", index: 1, text: "suffix" }],
            },
          ],
        },
      },
    })

    expect(parsed.template.params.carousel?.[0]?.button).toEqual([
      { sub_type: "url", index: 1, text: "suffix" },
    ])
  })

  test("preserves a quick-reply button's configured action through parse (publish must not wipe it)", () => {
    const configuredButton = {
      id: "11612473309626372",
      label: "Parar mensagens",
      buttonType: "startAnotherNode" as const,
      beforeStep: {
        id: "11612473309626373",
        stepType: "startAnotherNode" as const,
        nodeId: "11612473309626374",
      },
      steps: [],
    }

    const parsed = sendWaTemplateMessageStepSchema.parse({
      ...baseStep,
      buttons: [
        buttonStepDefaultFn({ label: "Delivered" }),
        buttonStepDefaultFn({ label: "Failed" }),
        configuredButton,
      ],
    })

    expect(parsed.buttons[2]).toMatchObject({
      label: "Parar mensagens",
      buttonType: "startAnotherNode",
      beforeStep: { nodeId: "11612473309626374" },
    })
  })

  test("an empty buttons list still falls back to the Delivered/Failed status defaults", () => {
    const parsed = sendWaTemplateMessageStepSchema.parse(baseStep)

    expect(parsed.buttons.map((button) => button.label)).toEqual([
      "Delivered",
      "Failed",
    ])
  })
})

describe("bindWaTemplateQuickReplyButtons", () => {
  test("pairs quick replies with the seeded tail by position", () => {
    const tailButton = buttonStepDefaultFn({ label: "Parar mensagens" })
    const bindings = bindWaTemplateQuickReplyButtons(staticUrlThenQuickReply, [
      buttonStepDefaultFn({ label: "Delivered" }),
      buttonStepDefaultFn({ label: "Failed" }),
      tailButton,
    ])

    expect(bindings).toEqual([
      { templateButtonIndex: 1, stepButton: tailButton },
    ])
  })

  test("legacy steps with only status buttons yield no bindings", () => {
    const bindings = bindWaTemplateQuickReplyButtons(staticUrlThenQuickReply, [
      buttonStepDefaultFn({ label: "Delivered" }),
      buttonStepDefaultFn({ label: "Failed" }),
    ])

    expect(bindings).toEqual([])
  })
})

describe("addQuickReplySourcePayloads", () => {
  const BROADCAST_ID = "11612473309626380"
  const SEQUENCE_STEP_ID = "11612473309626381"
  const COMMENT_AUTOMATION_ID = "11612473309626382"
  const broadcastSource = { broadcastId: BROADCAST_ID }
  const broadcastMetadata = { type: "broadcast", ...broadcastSource }

  const quickReplyWithUrlBefore = staticUrlThenQuickReply
  const twoQuickReplies = [
    buttonsComponent([
      { type: "QUICK_REPLY", text: "Yes" },
      { type: "URL", text: "Open", url: "https://example.com" },
      { type: "QUICK_REPLY", text: "No" },
    ]),
  ]
  const carouselOfQuickReplies = [
    {
      type: "CAROUSEL",
      cards: [
        {
          card_index: 0,
          components: [
            {
              type: "BUTTONS",
              buttons: [{ type: "QUICK_REPLY", text: "Pick" }],
            },
          ],
        },
        {
          card_index: 1,
          components: [
            {
              type: "BUTTONS",
              buttons: [
                { type: "URL", text: "Open", url: "https://example.com" },
                { type: "QUICK_REPLY", text: "Pick" },
              ],
            },
          ],
        },
      ],
    },
  ] as unknown as TemplateComponent[]

  const payloadAt = (buttonIndex: number, source = broadcastSource) =>
    encodeButtonPayload({
      flowId: "",
      buttonId: String(buttonIndex),
      ...source,
    })

  const fill = (
    params: Parameters<typeof addQuickReplySourcePayloads>[0]["params"],
    components: TemplateComponent[],
    metadata: Record<string, string> = broadcastMetadata,
  ) => addQuickReplySourcePayloads({ params, components, metadata })

  test("fills an empty quick-reply slot with a payload that names the send", () => {
    const filled = fill({}, quickReplyWithUrlBefore)

    expect(filled.button).toEqual([
      { sub_type: "quick_reply", index: 1, payload: payloadAt(1) },
    ])
  })

  test.each([
    ["sequence step", { sequenceStepId: SEQUENCE_STEP_ID }],
    ["comment automation", { commentAutomationId: COMMENT_AUTOMATION_ID }],
  ])("names the %s the send belongs to", (_name, source) => {
    const filled = fill({}, quickReplyWithUrlBefore, source)

    expect(filled.button).toEqual([
      {
        sub_type: "quick_reply",
        index: 1,
        payload: payloadAt(1, source as never),
      },
    ])
  })

  test("fills every quick reply and leaves the other buttons' params alone", () => {
    const filled = fill(
      { button: [{ sub_type: "url", index: 1, text: "suffix" }] },
      twoQuickReplies,
    )

    expect(filled.button).toEqual([
      { sub_type: "url", index: 1, text: "suffix" },
      { sub_type: "quick_reply", index: 0, payload: payloadAt(0) },
      { sub_type: "quick_reply", index: 2, payload: payloadAt(2) },
    ])
  })

  test.each([
    ["no source", undefined],
    ["metadata that names no send", { type: "manual" }],
  ])("a send with %s gets exactly the params it was given", (_name, metadata) => {
    const params = {
      button: [{ sub_type: "url" as const, index: 1, text: "x" }],
    }

    expect(
      addQuickReplySourcePayloads({
        params,
        components: quickReplyWithUrlBefore,
        metadata,
      }),
    ).toBe(params)
  })

  test("a template with no quick reply gets exactly the params it was given", () => {
    const params = {}

    expect(
      fill(params, [
        buttonsComponent([
          { type: "URL", text: "Open", url: "https://example.com" },
        ]),
      ]),
    ).toEqual(params)
  })

  test("keeps a caller's payload, whatever it says", () => {
    const params = {
      button: [{ sub_type: "quick_reply" as const, index: 1, payload: "MINE" }],
    }

    expect(fill(params, quickReplyWithUrlBefore)).toEqual(params)
  })

  test("keeps a payload that sits at its array position when it names no index", () => {
    const params = {
      button: [
        { sub_type: "url" as const, text: "x" },
        { sub_type: "quick_reply" as const, payload: "MINE" },
      ],
    }

    expect(fill(params, quickReplyWithUrlBefore)).toEqual(params)
  })

  test.each([
    ["blank", ""],
    ["whitespace-only", "   "],
    ["missing", undefined],
  ])("adds a payload next to a %s one, which the sender leaves out", (_name, payload) => {
    const empty = { sub_type: "quick_reply" as const, index: 1, payload }

    expect(fill({ button: [empty] }, quickReplyWithUrlBefore).button).toEqual([
      empty,
      { sub_type: "quick_reply", index: 1, payload: payloadAt(1) },
    ])
  })

  test("a payload that sits at a duplicate slot wins over the empty one", () => {
    const params = {
      button: [
        { sub_type: "quick_reply" as const, index: 1, payload: "" },
        { sub_type: "quick_reply" as const, index: 1, payload: "KEEP" },
      ],
    }

    expect(fill(params, quickReplyWithUrlBefore)).toEqual(params)
  })

  describe("on a carousel", () => {
    const cards = [
      { card_index: 0, body: [{ text: "A" }] },
      {
        card_index: 1,
        button: [{ sub_type: "url" as const, index: 0, text: "suffix" }],
      },
    ]

    test("fills each card's empty quick reply, by card index", () => {
      const filled = fill({ carousel: cards }, carouselOfQuickReplies)

      expect(filled.carousel).toEqual([
        {
          card_index: 0,
          body: [{ text: "A" }],
          button: [
            { sub_type: "quick_reply", index: 0, payload: payloadAt(0) },
          ],
        },
        {
          card_index: 1,
          button: [
            { sub_type: "url", index: 0, text: "suffix" },
            { sub_type: "quick_reply", index: 1, payload: payloadAt(1) },
          ],
        },
      ])
    })

    test("keeps a card's own payload and fills only the other card", () => {
      const filled = fill(
        {
          carousel: [
            {
              card_index: 0,
              button: [{ sub_type: "quick_reply", index: 0, payload: "MINE" }],
            },
            { card_index: 1 },
          ],
        },
        carouselOfQuickReplies,
      )

      expect(filled.carousel?.[0]?.button).toEqual([
        { sub_type: "quick_reply", index: 0, payload: "MINE" },
      ])
      expect(filled.carousel?.[1]?.button).toEqual([
        { sub_type: "quick_reply", index: 1, payload: payloadAt(1) },
      ])
    })

    test("matches template cards that list no card index by their order", () => {
      const synced = [
        {
          type: "CAROUSEL",
          cards: (
            carouselOfQuickReplies[0] as unknown as {
              cards: { card_index?: number }[]
            }
          ).cards.map(({ card_index: _cardIndex, ...card }) => card),
        },
      ] as unknown as TemplateComponent[]

      const filled = fill({ carousel: cards }, synced)

      expect(filled.carousel?.[1]?.button).toEqual([
        { sub_type: "url", index: 0, text: "suffix" },
        { sub_type: "quick_reply", index: 1, payload: payloadAt(1) },
      ])
    })

    test("never adds a card or a carousel the send did not carry", () => {
      const withOneCard = fill(
        { carousel: [{ card_index: 1 }] },
        carouselOfQuickReplies,
      )
      const withoutCarousel = fill({}, carouselOfQuickReplies)

      expect(withOneCard.carousel).toEqual([
        {
          card_index: 1,
          button: [
            { sub_type: "quick_reply", index: 1, payload: payloadAt(1) },
          ],
        },
      ])
      expect(withoutCarousel).toEqual({})
    })
  })
})
