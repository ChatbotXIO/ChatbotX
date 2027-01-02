import { describe, expect, test } from "vitest"
import type { ButtonStepProps } from "../src/steps/button"
import {
  extractMessengerFlowButtons,
  extractMessengerParameterInfos,
  extractMessengerTemplateParams,
  findMessengerTokenVariable,
  type MessengerTemplateComponent,
  mergeMessengerFlowButtonsWithExisting,
  messengerTemplateButtonParamSchema,
  normalizeMessengerTokenUrl,
  pairMessengerFlowButtonsWithTemplate,
  sendMessengerTemplateMessageStepDefaultFn,
  sendMessengerTemplateMessageStepSchema,
  suggestMessengerUrlSuffixVariable,
} from "../src/steps/send-messenger-message-template"

// ─── extractMessengerTemplateParams ─────────────────────────────────────────

describe("extractMessengerTemplateParams", () => {
  test("empty components returns {}", () => {
    expect(extractMessengerTemplateParams([], "POSITIONAL")).toEqual({})
  })

  describe("HEADER TEXT", () => {
    const component: MessengerTemplateComponent = {
      type: "HEADER",
      format: "TEXT",
      text: "Hello {{1}}",
    }

    test("POSITIONAL — no parameter_name", () => {
      const result = extractMessengerTemplateParams([component], "POSITIONAL")
      expect(result.header).toEqual([{ type: "text", text: "" }])
    })

    test("NAMED — includes parameter_name", () => {
      const namedComponent: MessengerTemplateComponent = {
        type: "HEADER",
        format: "TEXT",
        text: "Hello {{name}}",
      }
      const result = extractMessengerTemplateParams([namedComponent], "NAMED")
      expect(result.header).toEqual([
        { type: "text", text: "", parameter_name: "name" },
      ])
    })

    test("no variables in text — header stays undefined", () => {
      const noVars: MessengerTemplateComponent = {
        type: "HEADER",
        format: "TEXT",
        text: "Static header",
      }
      const result = extractMessengerTemplateParams([noVars], "POSITIONAL")
      expect(result.header).toBeUndefined()
    })
  })

  describe("HEADER IMAGE", () => {
    test("returns no header params — image is fixed at template creation, not parameterized at send-time", () => {
      const component: MessengerTemplateComponent = {
        type: "HEADER",
        format: "IMAGE",
      }
      expect(
        extractMessengerTemplateParams([component], "POSITIONAL").header,
      ).toBeUndefined()
      expect(
        extractMessengerTemplateParams([component], "NAMED").header,
      ).toBeUndefined()
    })

    test("image + static text — no header params", () => {
      const component: MessengerTemplateComponent = {
        type: "HEADER",
        format: "IMAGE",
        text: "Order update",
      }
      expect(
        extractMessengerTemplateParams([component], "POSITIONAL").header,
      ).toBeUndefined()
    })

    // Meta rejects the send with (#100 - 1893029) "Missing one or more header
    // params" when an image header's text variable is not passed.
    test("image + text variable POSITIONAL — collects a header text param", () => {
      const component: MessengerTemplateComponent = {
        type: "HEADER",
        format: "IMAGE",
        text: "{{1}}",
      }
      expect(
        extractMessengerTemplateParams([component], "POSITIONAL").header,
      ).toEqual([{ type: "text", text: "" }])
    })

    test("image + text variable NAMED — includes parameter_name", () => {
      const component: MessengerTemplateComponent = {
        type: "HEADER",
        format: "IMAGE",
        text: "{{order_type}} Update",
      }
      expect(
        extractMessengerTemplateParams([component], "NAMED").header,
      ).toEqual([{ type: "text", text: "", parameter_name: "order_type" }])
    })
  })

  describe("stored param shape", () => {
    test("POSITIONAL params carry no parameter_name key at all", () => {
      const result = extractMessengerTemplateParams(
        [
          { type: "HEADER", format: "IMAGE", text: "{{1}}" },
          { type: "BODY", text: "Hi {{1}}" },
        ],
        "POSITIONAL",
      )
      expect(result.header?.[0]).toStrictEqual({ type: "text", text: "" })
      expect(result.body?.[0]).toStrictEqual({ text: "" })
    })

    test("components without text produce no header or body params", () => {
      const result = extractMessengerTemplateParams(
        [{ type: "HEADER", format: "IMAGE" }, { type: "BODY" }],
        "POSITIONAL",
      )
      expect(result).toEqual({})
    })
  })

  describe("BODY", () => {
    test("POSITIONAL — two vars → two empty text items, no parameter_name", () => {
      const component: MessengerTemplateComponent = {
        type: "BODY",
        text: "Hi {{1}} and {{2}}",
      }
      const result = extractMessengerTemplateParams([component], "POSITIONAL")
      expect(result.body).toEqual([{ text: "" }, { text: "" }])
    })

    test("NAMED — each item has parameter_name", () => {
      const component: MessengerTemplateComponent = {
        type: "BODY",
        text: "Hi {{first_name}} your order {{order_id}} is ready",
      }
      const result = extractMessengerTemplateParams([component], "NAMED")
      expect(result.body).toEqual([
        { text: "", parameter_name: "first_name" },
        { text: "", parameter_name: "order_id" },
      ])
    })

    test("body with no variables — body stays undefined", () => {
      const component: MessengerTemplateComponent = {
        type: "BODY",
        text: "Static body",
      }
      expect(
        extractMessengerTemplateParams([component], "POSITIONAL").body,
      ).toBeUndefined()
    })
  })

  describe("BUTTONS", () => {
    test("URL button with {{1}} → sub_type url", () => {
      const component: MessengerTemplateComponent = {
        type: "BUTTONS",
        buttons: [
          { type: "URL", text: "Track", url: "https://example.com/{{1}}" },
        ],
      }
      const result = extractMessengerTemplateParams([component], "POSITIONAL")
      expect(result.button).toEqual([{ sub_type: "url", index: 0, text: "" }])
    })

    test("URL button WITHOUT {{1}} in url — uses fixed url as send param", () => {
      const component: MessengerTemplateComponent = {
        type: "BUTTONS",
        buttons: [
          { type: "URL", text: "Go", url: "https://example.com/fixed" },
        ],
      }
      const result = extractMessengerTemplateParams([component], "POSITIONAL")
      expect(result.button).toEqual([
        { sub_type: "url", index: 0, text: "https://example.com/fixed" },
      ])
    })

    // Meta's NAMED templates keep a named URL suffix ({{url_suffix}}); the
    // send-time URL parameter is still just the suffix value.
    test("NAMED URL button with {{url_suffix}} — suffix left empty to fill", () => {
      const component: MessengerTemplateComponent = {
        type: "BUTTONS",
        buttons: [
          {
            type: "URL",
            text: "Track Order",
            url: "http://www.example.com/orders/{{url_suffix}}",
          },
        ],
      }
      const result = extractMessengerTemplateParams([component], "NAMED")
      expect(result.button).toEqual([{ sub_type: "url", index: 0, text: "" }])
    })

    test("POSTBACK with fixed payload (no {{) — not added", () => {
      const component: MessengerTemplateComponent = {
        type: "BUTTONS",
        buttons: [{ type: "POSTBACK", text: "Confirm", payload: "CONFIRM" }],
      }
      const result = extractMessengerTemplateParams([component], "POSITIONAL")
      expect(result.button).toBeUndefined()
    })

    test("POSTBACK with {{N}} in payload — not added (becomes a flow button, not a param)", () => {
      const component: MessengerTemplateComponent = {
        type: "BUTTONS",
        buttons: [
          { type: "POSTBACK", text: "Track", payload: "order_id_{{1}}" },
        ],
      }
      const result = extractMessengerTemplateParams([component], "POSITIONAL")
      expect(result.button).toBeUndefined()
    })

    test("QUICK_REPLY with fixed payload — not added", () => {
      const component: MessengerTemplateComponent = {
        type: "BUTTONS",
        buttons: [{ type: "QUICK_REPLY", text: "Yes", payload: "YES" }],
      }
      const result = extractMessengerTemplateParams([component], "POSITIONAL")
      expect(result.button).toBeUndefined()
    })

    test("mixed URL + POSTBACK buttons — only URL button produces a param", () => {
      const component: MessengerTemplateComponent = {
        type: "BUTTONS",
        buttons: [
          { type: "POSTBACK", text: "Confirm", payload: "CONFIRM" },
          {
            type: "URL",
            text: "Track",
            url: "https://example.com/{{1}}",
          },
        ],
      }
      const result = extractMessengerTemplateParams([component], "POSITIONAL")
      expect(result.button).toHaveLength(1)
      expect(result.button?.[0].sub_type).toBe("url")
      expect(result.button?.[0].index).toBe(1)
    })

    test("POSTBACK + PHONE_NUMBER + static URL — phone and URL produce send params", () => {
      const component: MessengerTemplateComponent = {
        type: "BUTTONS",
        buttons: [
          { type: "POSTBACK", text: "Detail", payload: "{{1}}" },
          {
            type: "PHONE_NUMBER",
            text: "Phone",
            phone_number: "+84349566551",
          },
          { type: "URL", text: "Visit website", url: "https://ahachat.com/" },
        ],
      }
      const result = extractMessengerTemplateParams([component], "POSITIONAL")
      expect(result.button).toEqual([
        { sub_type: "phone_number", index: 1 },
        { sub_type: "url", index: 2, text: "https://ahachat.com/" },
      ])
    })
  })
})

// ─── suggestMessengerUrlSuffixVariable ───────────────────────────────────────

describe("suggestMessengerUrlSuffixVariable", () => {
  test("Mini App link suggests {{mini_app_token}}", () => {
    expect(
      suggestMessengerUrlSuffixVariable(
        "https://app.example.com/mini-apps?id=12&token={{1}}",
      ),
    ).toBe("{{mini_app_token}}")
  })

  test("Minigame link suggests {{minigame_play_token}}", () => {
    expect(
      suggestMessengerUrlSuffixVariable(
        "https://app.example.com/minigames?minigameId=abc&token={{1}}",
      ),
    ).toBe("{{minigame_play_token}}")
  })

  test("other links suggest nothing", () => {
    expect(suggestMessengerUrlSuffixVariable("https://example.com/{{1}}")).toBe(
      "",
    )
    expect(suggestMessengerUrlSuffixVariable(undefined)).toBe("")
  })

  test("extractMessengerTemplateParams defaults a Mini App suffix to the token", () => {
    const result = extractMessengerTemplateParams(
      [
        {
          type: "BUTTONS",
          buttons: [
            {
              type: "URL",
              text: "Open",
              url: "https://app.example.com/mini-apps?id=12&token={{1}}",
            },
          ],
        },
      ],
      "POSITIONAL",
    )
    expect(result.button).toEqual([
      { sub_type: "url", index: 0, text: "{{mini_app_token}}" },
    ])
  })
})

// ─── normalizeMessengerTokenUrl / findMessengerTokenVariable ─────────────────

describe("normalizeMessengerTokenUrl", () => {
  test("swaps a Mini App token suffix for {{1}}", () => {
    expect(
      normalizeMessengerTokenUrl(
        "https://app.example.com/mini-apps?id=12&token={{mini_app_token}}",
      ),
    ).toEqual({
      url: "https://app.example.com/mini-apps?id=12&token={{1}}",
      variable: "mini_app_token",
    })
  })

  test("swaps a Minigame token suffix for {{1}}", () => {
    expect(
      normalizeMessengerTokenUrl(
        "https://app.example.com/minigames?minigameId=abc&token={{ minigame_play_token }}",
      ),
    ).toEqual({
      url: "https://app.example.com/minigames?minigameId=abc&token={{1}}",
      variable: "minigame_play_token",
    })
  })

  test("every normalized link gets its token back at send time", () => {
    const normalized = normalizeMessengerTokenUrl(
      "https://app.example.com/mini-apps?id=12&token={{mini_app_token}}",
    )
    expect(suggestMessengerUrlSuffixVariable(normalized?.url)).toBe(
      "{{mini_app_token}}",
    )
  })

  test.each([
    ["a non Mini App page", "https://shop.com/go?t={{mini_app_token}}"],
    ["a path suffix", "https://x.com/app/{{minigame_play_token}}"],
    [
      "a token that is not last",
      "https://app.example.com/mini-apps?id=12&token={{mini_app_token}}&utm=fb",
    ],
    [
      "the other page's token",
      "https://app.example.com/minigames?minigameId=abc&token={{mini_app_token}}",
    ],
  ])("returns null for %s", (_label, url) => {
    expect(normalizeMessengerTokenUrl(url)).toBeNull()
  })
})

describe("findMessengerTokenVariable", () => {
  test("finds a token variable anywhere in the text", () => {
    expect(
      findMessengerTokenVariable("https://x/?t={{mini_app_token}}&a=1"),
    ).toBe("mini_app_token")
    expect(findMessengerTokenVariable("{{minigame_play_token}}")).toBe(
      "minigame_play_token",
    )
  })

  test("returns null without a token variable", () => {
    expect(findMessengerTokenVariable("https://x/{{1}}")).toBeNull()
    expect(findMessengerTokenVariable(undefined)).toBeNull()
  })
})

// ─── extractMessengerParameterInfos ─────────────────────────────────────────

describe("extractMessengerParameterInfos", () => {
  test("empty components returns []", () => {
    expect(extractMessengerParameterInfos([], "POSITIONAL")).toEqual([])
  })

  describe("HEADER TEXT", () => {
    test("POSITIONAL — paramName is positional number string", () => {
      const component: MessengerTemplateComponent = {
        type: "HEADER",
        format: "TEXT",
        text: "Hello {{foo}}",
      }
      const result = extractMessengerParameterInfos([component], "POSITIONAL")
      expect(result).toEqual([
        { type: "header", index: 0, paramName: "1", format: "text" },
      ])
    })

    test("NAMED — paramName is raw variable name", () => {
      const component: MessengerTemplateComponent = {
        type: "HEADER",
        format: "TEXT",
        text: "Hello {{customer_name}}",
      }
      const result = extractMessengerParameterInfos([component], "NAMED")
      expect(result).toEqual([
        {
          type: "header",
          index: 0,
          paramName: "customer_name",
          format: "text",
        },
      ])
    })
  })

  describe("HEADER IMAGE", () => {
    test("returns empty array — image fixed at template creation, no send-time parameter needed", () => {
      const component: MessengerTemplateComponent = {
        type: "HEADER",
        format: "IMAGE",
      }
      const result = extractMessengerParameterInfos([component], "POSITIONAL")
      expect(result).toEqual([])
    })

    test("image + static text — no parameter", () => {
      const component: MessengerTemplateComponent = {
        type: "HEADER",
        format: "IMAGE",
        text: "Order update",
      }
      const result = extractMessengerParameterInfos([component], "POSITIONAL")
      expect(result).toEqual([])
    })

    test("image + text variable POSITIONAL — header text param is collected", () => {
      const component: MessengerTemplateComponent = {
        type: "HEADER",
        format: "IMAGE",
        text: "{{1}}",
      }
      const result = extractMessengerParameterInfos([component], "POSITIONAL")
      expect(result).toEqual([
        { type: "header", index: 0, paramName: "1", format: "text" },
      ])
    })

    test("image + text variable NAMED — paramName is raw variable name", () => {
      const component: MessengerTemplateComponent = {
        type: "HEADER",
        format: "IMAGE",
        text: "{{order_type}} Update",
      }
      const result = extractMessengerParameterInfos([component], "NAMED")
      expect(result).toEqual([
        {
          type: "header",
          index: 0,
          paramName: "order_type",
          format: "text",
        },
      ])
    })
  })

  describe("BODY", () => {
    test("two vars POSITIONAL → indexes 0,1; paramNames 1,2", () => {
      const component: MessengerTemplateComponent = {
        type: "BODY",
        text: "Hi {{1}} your order {{2}} is confirmed",
      }
      const result = extractMessengerParameterInfos([component], "POSITIONAL")
      expect(result).toEqual([
        { type: "body", index: 0, paramName: "1" },
        { type: "body", index: 1, paramName: "2" },
      ])
    })

    test("two vars NAMED → paramNames are raw variable names", () => {
      const component: MessengerTemplateComponent = {
        type: "BODY",
        text: "Hi {{first_name}} your order {{order_id}} confirmed",
      }
      const result = extractMessengerParameterInfos([component], "NAMED")
      expect(result).toEqual([
        { type: "body", index: 0, paramName: "first_name" },
        { type: "body", index: 1, paramName: "order_id" },
      ])
    })
  })

  describe("BUTTONS", () => {
    test("URL button with {{1}} → buttonSubType url", () => {
      const component: MessengerTemplateComponent = {
        type: "BUTTONS",
        buttons: [{ type: "URL", text: "Track", url: "https://x.com/{{1}}" }],
      }
      const result = extractMessengerParameterInfos([component], "POSITIONAL")
      expect(result).toEqual([
        {
          type: "button",
          index: 0,
          paramName: "1",
          buttonIndex: 0,
          buttonSubType: "url",
        },
      ])
    })

    test("NAMED URL button with {{url_suffix}} → paramName is the variable name", () => {
      const component: MessengerTemplateComponent = {
        type: "BUTTONS",
        buttons: [
          {
            type: "URL",
            text: "Track Order",
            url: "http://www.example.com/orders/{{url_suffix}}",
          },
        ],
      }
      const result = extractMessengerParameterInfos([component], "NAMED")
      expect(result).toEqual([
        {
          type: "button",
          index: 0,
          paramName: "url_suffix",
          buttonIndex: 0,
          buttonSubType: "url",
        },
      ])
    })

    test("static URL button → no ParameterInfo (nothing for the user to fill)", () => {
      const component: MessengerTemplateComponent = {
        type: "BUTTONS",
        buttons: [{ type: "URL", text: "Go", url: "https://x.com/jobs/" }],
      }
      expect(extractMessengerParameterInfos([component], "NAMED")).toEqual([])
    })

    test("POSTBACK with fixed payload (no {{) → empty result", () => {
      const component: MessengerTemplateComponent = {
        type: "BUTTONS",
        buttons: [{ type: "POSTBACK", text: "Confirm", payload: "CONFIRM" }],
      }
      const result = extractMessengerParameterInfos([component], "POSITIONAL")
      expect(result).toEqual([])
    })

    test("POSTBACK with {{N}} payload → empty result (becomes flow button, not ParameterInfo)", () => {
      const component: MessengerTemplateComponent = {
        type: "BUTTONS",
        buttons: [
          { type: "POSTBACK", text: "Track", payload: "order_id_{{1}}" },
        ],
      }
      const result = extractMessengerParameterInfos([component], "POSITIONAL")
      expect(result).toEqual([])
    })

    test("QUICK_REPLY with fixed payload → no param entry", () => {
      const component: MessengerTemplateComponent = {
        type: "BUTTONS",
        buttons: [{ type: "QUICK_REPLY", text: "Yes", payload: "YES" }],
      }
      const result = extractMessengerParameterInfos([component], "POSITIONAL")
      expect(result).toEqual([])
    })
  })
})

// ─── extractMessengerFlowButtons ────────────────────────────────────────────

describe("extractMessengerFlowButtons", () => {
  test("empty components returns []", () => {
    expect(extractMessengerFlowButtons([])).toEqual([])
  })

  test("POSTBACK with {{N}} in payload → one ButtonStepProps with label = button.text, buttonType null", () => {
    const component: MessengerTemplateComponent = {
      type: "BUTTONS",
      buttons: [
        { type: "POSTBACK", text: "Confirm", payload: "order_id_{{1}}" },
      ],
    }
    const result = extractMessengerFlowButtons([component])
    expect(result).toHaveLength(1)
    expect(result[0].label).toBe("Confirm")
    expect(result[0].buttonType).toBeNull()
    expect(result[0].beforeStep).toBeNull()
    expect(result[0].steps).toEqual([])
    expect(typeof result[0].id).toBe("string")
    expect(result[0].id.length).toBeGreaterThan(0)
  })

  test("QUICK_REPLY with {{N}} in payload → one ButtonStepProps with label = button.text", () => {
    const component: MessengerTemplateComponent = {
      type: "BUTTONS",
      buttons: [{ type: "QUICK_REPLY", text: "Yes", payload: "confirm_{{1}}" }],
    }
    const result = extractMessengerFlowButtons([component])
    expect(result).toHaveLength(1)
    expect(result[0].label).toBe("Yes")
    expect(result[0].buttonType).toBeNull()
  })

  test("POSTBACK without {{}} in payload — excluded", () => {
    const component: MessengerTemplateComponent = {
      type: "BUTTONS",
      buttons: [{ type: "POSTBACK", text: "Confirm", payload: "CONFIRM" }],
    }
    const result = extractMessengerFlowButtons([component])
    expect(result).toHaveLength(0)
  })

  test("URL button — excluded (URL buttons are params, not flow buttons)", () => {
    const component: MessengerTemplateComponent = {
      type: "BUTTONS",
      buttons: [
        { type: "URL", text: "Track", url: "https://example.com/{{1}}" },
      ],
    }
    const result = extractMessengerFlowButtons([component])
    expect(result).toHaveLength(0)
  })

  test("mixed: POSTBACK with {{ + POSTBACK without {{ + URL → only POSTBACK with {{ included", () => {
    const component: MessengerTemplateComponent = {
      type: "BUTTONS",
      buttons: [
        { type: "POSTBACK", text: "Routable", payload: "track_{{1}}" },
        { type: "POSTBACK", text: "Fixed", payload: "FIXED" },
        { type: "URL", text: "Link", url: "https://example.com/{{1}}" },
      ],
    }
    const result = extractMessengerFlowButtons([component])
    expect(result).toHaveLength(1)
    expect(result[0].label).toBe("Routable")
  })

  test("multiple POSTBACK buttons with {{ → one ButtonStepProps per button", () => {
    const component: MessengerTemplateComponent = {
      type: "BUTTONS",
      buttons: [
        { type: "POSTBACK", text: "Accept", payload: "accept_{{1}}" },
        { type: "POSTBACK", text: "Decline", payload: "decline_{{1}}" },
      ],
    }
    const result = extractMessengerFlowButtons([component])
    expect(result).toHaveLength(2)
    expect(result[0].label).toBe("Accept")
    expect(result[1].label).toBe("Decline")
  })

  test("two calls produce different ids per button", () => {
    const component: MessengerTemplateComponent = {
      type: "BUTTONS",
      buttons: [{ type: "POSTBACK", text: "Confirm", payload: "c_{{1}}" }],
    }
    const [a] = extractMessengerFlowButtons([component])
    const [b] = extractMessengerFlowButtons([component])
    expect(a.id).not.toBe(b.id)
  })

  test("button.text undefined → label is empty string", () => {
    const component: MessengerTemplateComponent = {
      type: "BUTTONS",
      buttons: [
        {
          type: "POSTBACK",
          text: "",
          payload: "order_{{1}}",
        },
      ],
    }
    const result = extractMessengerFlowButtons([component])
    expect(result).toHaveLength(1)
    expect(result[0].label).toBe("")
  })

  test("non-BUTTONS components are ignored", () => {
    const components: MessengerTemplateComponent[] = [
      { type: "HEADER", format: "TEXT", text: "Hello {{1}}" },
      { type: "BODY", text: "Hi {{1}} your order is ready" },
    ]
    const result = extractMessengerFlowButtons(components)
    expect(result).toHaveLength(0)
  })
})

// ─── sendMessengerTemplateMessageStepSchema ──────────────────────────────────

describe("sendMessengerTemplateMessageStepSchema", () => {
  const base = {
    id: "1",
    stepType: "sendMessengerTemplateMessage" as const,
    nodeId: "node-1",
    template: {
      id: "tmpl-1",
      name: "order_confirm",
      language: "en",
      params: {},
    },
  }

  test("parameterFormat defaults to POSITIONAL", () => {
    const result = sendMessengerTemplateMessageStepSchema.parse({
      ...base,
      buttons: [],
    })
    expect(result.template.parameterFormat).toBe("POSITIONAL")
  })

  test("empty buttons stay empty (linear send — no Delivered/Failed branching)", () => {
    const result = sendMessengerTemplateMessageStepSchema.parse({
      ...base,
      buttons: [],
    })
    expect(result.buttons).toHaveLength(0)
  })

  test("buttons default to [] when omitted", () => {
    const { buttons: _omit, ...withoutButtons } = { ...base, buttons: [] }
    const result = sendMessengerTemplateMessageStepSchema.parse(withoutButtons)
    expect(result.buttons).toEqual([])
  })

  test("non-empty buttons are preserved", () => {
    const result = sendMessengerTemplateMessageStepSchema.parse({
      ...base,
      buttons: [
        {
          id: "1",
          label: "Accept",
          steps: [],
          beforeStep: null,
          buttonType: null,
        },
      ],
    })
    expect(result.buttons).toHaveLength(1)
    expect(result.buttons[0]).toMatchObject({ id: "1", label: "Accept" })
  })

  test("empty template.id (whitespace) → parse fails", () => {
    const result = sendMessengerTemplateMessageStepSchema.safeParse({
      ...base,
      template: { ...base.template, id: "   " },
      buttons: [],
    })
    expect(result.success).toBe(false)
  })
})

// ─── sendMessengerTemplateMessageStepDefaultFn ───────────────────────────────

describe("sendMessengerTemplateMessageStepDefaultFn", () => {
  test("stepType is sendMessengerTemplateMessage", () => {
    const step = sendMessengerTemplateMessageStepDefaultFn()
    expect(step.stepType).toBe("sendMessengerTemplateMessage")
  })

  test("parameterFormat defaults to POSITIONAL", () => {
    const step = sendMessengerTemplateMessageStepDefaultFn()
    expect(step.template.parameterFormat).toBe("POSITIONAL")
  })

  test("buttons default to empty (linear send, no branching)", () => {
    const step = sendMessengerTemplateMessageStepDefaultFn()
    expect(step.buttons).toHaveLength(0)
  })

  test("id is always generated (non-empty string)", () => {
    const step = sendMessengerTemplateMessageStepDefaultFn()
    expect(typeof step.id).toBe("string")
    expect(step.id.length).toBeGreaterThan(0)
  })

  test("two calls produce different ids", () => {
    const a = sendMessengerTemplateMessageStepDefaultFn()
    const b = sendMessengerTemplateMessageStepDefaultFn()
    expect(a.id).not.toBe(b.id)
  })

  test("props override template fields", () => {
    const step = sendMessengerTemplateMessageStepDefaultFn({
      template: {
        id: "tmpl-99",
        name: "custom",
        language: "vi",
        parameterFormat: "NAMED",
        params: { body: [{ text: "hello" }] },
      },
    })
    expect(step.template.id).toBe("tmpl-99")
    expect(step.template.parameterFormat).toBe("NAMED")
  })
})

describe("sendMessengerTemplateMessageStepSchema — inboxId/integrationMessengerId", () => {
  test("preserves inboxId through schema parse", () => {
    const step = sendMessengerTemplateMessageStepDefaultFn()
    const withMeta = {
      ...step,
      template: { ...step.template, id: "tmpl-1", inboxId: "inbox-123" },
    }

    const parsed = sendMessengerTemplateMessageStepSchema.safeParse(withMeta)
    expect(parsed.success).toBe(true)
    if (parsed.success) {
      expect((parsed.data.template as Record<string, unknown>).inboxId).toBe(
        "inbox-123",
      )
    }
  })

  test("preserves integrationMessengerId through schema parse", () => {
    const step = sendMessengerTemplateMessageStepDefaultFn()
    const withMeta = {
      ...step,
      template: {
        ...step.template,
        id: "tmpl-1",
        integrationMessengerId: "intg-456",
      },
    }

    const parsed = sendMessengerTemplateMessageStepSchema.safeParse(withMeta)
    expect(parsed.success).toBe(true)
    if (parsed.success) {
      expect(
        (parsed.data.template as Record<string, unknown>)
          .integrationMessengerId,
      ).toBe("intg-456")
    }
  })

  test("messengerTemplateButtonParamSchema rejects sub_type quick_reply", () => {
    const result = messengerTemplateButtonParamSchema.safeParse({
      sub_type: "quick_reply",
    })
    expect(result.success).toBe(false)
  })
})

describe("mergeMessengerFlowButtonsWithExisting", () => {
  test("keeps existing button id and routing config by index while updating label", () => {
    const result = mergeMessengerFlowButtonsWithExisting(
      [
        {
          id: "new-button",
          label: "New template label",
          buttonType: null,
          beforeStep: null,
          steps: [],
        },
      ],
      [
        {
          id: "connected-button",
          label: "Old template label",
          buttonType: "startAnotherNode",
          beforeStep: {
            id: "before-step",
            stepType: "startAnotherNode",
            nodeId: "target-node",
            viewOnly: true,
          },
          steps: [],
        },
      ],
    )

    expect(result).toEqual([
      {
        id: "connected-button",
        label: "New template label",
        buttonType: "startAnotherNode",
        beforeStep: {
          id: "before-step",
          stepType: "startAnotherNode",
          nodeId: "target-node",
          viewOnly: true,
        },
        steps: [],
      },
    ])
  })

  test("uses new template button when there is no existing button at that index", () => {
    const result = mergeMessengerFlowButtonsWithExisting([
      {
        id: "new-button",
        label: "New template label",
        buttonType: null,
        beforeStep: null,
        steps: [],
      },
    ])

    expect(result[0]).toMatchObject({
      id: "new-button",
      label: "New template label",
      buttonType: null,
    })
  })
})

describe("pairMessengerFlowButtonsWithTemplate", () => {
  const templateWith = (...labels: string[]): MessengerTemplateComponent[] => [
    {
      type: "BUTTONS",
      buttons: labels.map((label) => ({
        type: "POSTBACK",
        text: label,
        payload: "p_{{1}}",
      })),
    },
  ]
  const binding = (id: string, label: string): ButtonStepProps => ({
    id,
    label,
    buttonType: null,
    beforeStep: null,
    steps: [],
  })
  const ids = (buttons: ButtonStepProps[]) => buttons.map((button) => button.id)

  test("puts each binding on the template button with its label", () => {
    const components = templateWith("Yes", "No")

    const paired = pairMessengerFlowButtonsWithTemplate(components, [
      binding("2", "No"),
      binding("1", "Yes"),
    ])

    expect(ids(paired)).toEqual(["1", "2"])
  })

  test("keeps a binding's id and routing while moving it", () => {
    const withFlow: ButtonStepProps = {
      id: "7",
      label: "No",
      buttonType: "startExternalFlow",
      beforeStep: {
        id: "s",
        stepType: "startExternalFlow",
        flowId: "99",
        viewOnly: true,
      },
      steps: [],
    } as ButtonStepProps

    const paired = pairMessengerFlowButtonsWithTemplate(
      templateWith("Yes", "No"),
      [withFlow, binding("1", "Yes")],
    )

    expect(paired[1]).toBe(withFlow)
  })

  test("pairs renamed buttons by position once no label matches", () => {
    const paired = pairMessengerFlowButtonsWithTemplate(
      templateWith("Interested", "Not now"),
      [binding("1", "Old one"), binding("2", "Old two")],
    )

    expect(ids(paired)).toEqual(["1", "2"])
  })

  test("keeps bindings that no template button claims, after the paired ones", () => {
    const paired = pairMessengerFlowButtonsWithTemplate(templateWith("Yes"), [
      binding("1", "Extra"),
      binding("2", "Yes"),
    ])

    expect(ids(paired)).toEqual(["2", "1"])
  })

  test("leaves the list as it is when the template has no dynamic reply button", () => {
    const buttons = [binding("2", "B"), binding("1", "A")]

    expect(pairMessengerFlowButtonsWithTemplate([], buttons)).toEqual(buttons)
  })

  describe("completing the template's positions", () => {
    // A button added for a position no binding took has a fresh id: show it
    // as its label, so a row reads as "binding id" or "added label".
    const slots = (paired: ButtonStepProps[], boundIds: string[]) =>
      paired.map((button) =>
        boundIds.includes(button.id) ? button.id : `added:${button.label}`,
      )

    test("adds a button for every position when nothing is bound", () => {
      const paired = pairMessengerFlowButtonsWithTemplate(
        templateWith("Yes", "No"),
        [],
      )

      expect(slots(paired, [])).toEqual(["added:Yes", "added:No"])
      expect(paired.map((button) => button.buttonType)).toEqual([null, null])
    })

    test("keeps every position's button when all are bound", () => {
      const bound = [binding("1", "Yes"), binding("2", "No")]

      const paired = pairMessengerFlowButtonsWithTemplate(
        templateWith("Yes", "No"),
        bound,
      )

      expect(paired).toEqual(bound)
    })

    test("a binding keeps its own position when the template is reordered and fewer are bound", () => {
      const paired = pairMessengerFlowButtonsWithTemplate(
        templateWith("Maybe", "No", "Yes"),
        [binding("1", "Yes")],
      )

      expect(slots(paired, ["1"])).toEqual(["added:Maybe", "added:No", "1"])
    })

    test("a renamed binding takes the first free position and never loses it to an added button", () => {
      const paired = pairMessengerFlowButtonsWithTemplate(
        templateWith("New", "No"),
        [binding("1", "Old")],
      )

      expect(slots(paired, ["1"])).toEqual(["1", "added:No"])
    })

    test("a label that differs only in case is not a label match: it pairs by position", () => {
      const paired = pairMessengerFlowButtonsWithTemplate(
        templateWith("Yes", "No"),
        [binding("1", "yes")],
      )

      expect(slots(paired, ["1"])).toEqual(["1", "added:No"])
    })

    test("labels unique on both sides are reserved before the others are paired in order", () => {
      const withDuplicates = pairMessengerFlowButtonsWithTemplate(
        templateWith("Later", "Buy", "Later"),
        [binding("1", "Later"), binding("2", "Later"), binding("3", "Buy")],
      )
      const withFreePosition = pairMessengerFlowButtonsWithTemplate(
        templateWith("Yes", "No", "Maybe"),
        [binding("3", "Maybe"), binding("9", "Renamed")],
      )

      expect(ids(withDuplicates)).toEqual(["1", "3", "2"])
      expect(slots(withFreePosition, ["3", "9"])).toEqual([
        "9",
        "added:No",
        "3",
      ])
    })

    test("surplus bindings stay after the completed positions", () => {
      const paired = pairMessengerFlowButtonsWithTemplate(templateWith("Yes"), [
        binding("1", "Extra"),
        binding("2", "Other"),
      ])

      expect(slots(paired, ["1", "2"])).toEqual(["1", "2"])
    })
  })
})
