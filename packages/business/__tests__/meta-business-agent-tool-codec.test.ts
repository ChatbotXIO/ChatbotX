import type { ConnectorTool } from "@chatbotx.io/integration-meta-business-agent"
import { describe, expect, test } from "vitest"
import {
  countDoneEssentialItems,
  toStoreConnection,
  toTestReply,
  truncateDiagnostic,
} from "../src/meta-business-agent/schema"
import { buildAgentChecklist } from "../src/meta-business-agent/status"
import {
  decodeTool,
  encodeToolInput,
  fillToolTestInput,
  isSameToolDefinition,
  type ToolInput,
  type ToolRequest,
  validateToolInput,
} from "../src/meta-business-agent/tool-codec"

const REQUIRED_PROBLEM = /order\.qty: a value is required/
const INTEGER_PROBLEM = /order\.qty: must be an integer/

/** The nested-body tool read back live (see the vendor fixture `tool-nested.json`), ids redacted. */
const NESTED_TOOL: ConnectorTool = {
  id: "tool-1",
  name: "echo_order",
  description: "Echo an order lookup",
  request_definition: {
    method: "POST",
    path: "/anything/{orderId}",
    path_parameters: { orderId: { type: "string", description: "Order id" } },
    query_parameters: {
      lang: {
        type: "string",
        description: "Language",
        required: false,
        binding: { kind: "default", value: "en" },
      },
    },
    headers: {
      "X-Customer": {
        type: "string",
        description: "Customer phone",
        binding: { kind: "macro", macro: "WHATSAPP_PHONE_NUMBER" },
      },
    },
    body: {
      content_type: "application/json",
      params: {
        items: {
          type: "array",
          description: "Items",
          items:
            '{"type":"object","properties":{"qty":"{\\"type\\":\\"integer\\"}","sku":"{\\"type\\":\\"string\\"}"}}',
        },
        meta: {
          type: "object",
          description: "Meta",
          properties: { source: '{"type":"string","description":"src"}' },
        },
        note: { type: "string", description: "Free note" },
      },
      required: ["note"],
    },
  },
  user_auth_required: false,
}

const toInput = (tool: ReturnType<typeof decodeTool>): ToolInput => ({
  name: tool.name,
  description: tool.description,
  request: tool.request,
  requiresUserAuth: tool.requiresUserAuth,
})

describe("tool codec", () => {
  test("reads the live nested definition into readable sources and nodes", () => {
    const tool = decodeTool(NESTED_TOOL)

    expect(tool.request.pathParameters.orderId).toMatchObject({
      type: "string",
      required: true,
      source: { source: "agent" },
    })
    expect(tool.request.queryParameters.lang).toMatchObject({
      required: false,
      source: { source: "fixed", value: "en" },
    })
    expect(tool.request.headers["X-Customer"]?.source).toEqual({
      source: "conversation",
      field: "customerPhone",
    })
    expect(tool.request.body?.required).toEqual(["note"])
    expect(tool.request.body?.params.items).toMatchObject({
      type: "array",
      items: {
        type: "object",
        properties: {
          qty: { type: "integer", source: { source: "agent" } },
          sku: { type: "string" },
        },
      },
    })
    expect(tool.request.body?.params.meta).toMatchObject({
      type: "object",
      properties: { source: { type: "string", description: "src" } },
    })
  })

  test("encodes back to what Meta stored: the round trip is the identity", () => {
    const tool = decodeTool(NESTED_TOOL)

    const encoded = encodeToolInput(toInput(tool))

    expect(decodeTool({ ...NESTED_TOOL, ...encoded, id: "tool-1" })).toEqual(
      tool,
    )
    expect(encoded.request_definition.path_parameters?.orderId).toEqual({
      type: "string",
      description: "Order id",
    })
    expect(encoded.request_definition.body?.params.items?.items).toBe(
      '{"type":"object","properties":{"qty":"{\\"type\\":\\"integer\\"}","sku":"{\\"type\\":\\"string\\"}"}}',
    )
  })

  test("sends the advanced fields only when given", () => {
    const input = toInput(decodeTool(NESTED_TOOL))

    expect(Object.keys(encodeToolInput(input))).not.toContain(
      "transformation_spec",
    )
    expect(
      encodeToolInput({
        ...input,
        transformationSpec: { version: 1, steps: [] },
      }).transformation_spec,
    ).toEqual({ version: 1, steps: [] })
  })

  test.each([
    ["not JSON", { items: "not json" }],
    ["an unknown node type", { items: '{"type":"set"}' }],
    [
      "an unknown macro",
      {
        items:
          '{"type":"string","binding":{"kind":"macro","macro":"NEW_MACRO"}}',
      },
    ],
  ])("a nested node that is %s is an unexpected answer, never a guess", (_name, patch) => {
    expect(() =>
      decodeTool({
        ...NESTED_TOOL,
        request_definition: {
          ...NESTED_TOOL.request_definition,
          body: {
            content_type: "application/json",
            params: { items: { type: "array", ...patch } },
          },
        },
      }),
    ).toThrow(
      expect.objectContaining({ code: "metaBusinessAgentUnexpectedResponse" }),
    )
  })

  test("a definition equals another regardless of key order, and differs when a field differs", () => {
    const tool = decodeTool(NESTED_TOOL)
    const input = toInput(tool)

    expect(isSameToolDefinition(tool, input)).toBe(true)
    expect(isSameToolDefinition(tool, { ...input, description: "other" })).toBe(
      false,
    )
    expect(
      isSameToolDefinition(tool, {
        ...input,
        request: { ...input.request, path: "/other/{orderId}" },
      }),
    ).toBe(false)
  })

  test("an unapplied transformation spec makes the definitions differ; an absent one equals the stored null", () => {
    const tool = decodeTool(NESTED_TOOL)
    const input = toInput(tool)
    const transformationSpec = {
      version: 1,
      steps: [{ kind: "truncate", target: ".a", params: '{"field":"a"}' }],
    } as ToolInput["transformationSpec"]

    expect(tool.transformationSpec).toBeNull()
    expect(isSameToolDefinition(tool, { ...input, transformationSpec })).toBe(
      false,
    )
    expect(
      isSameToolDefinition(
        { ...tool, transformationSpec: transformationSpec ?? null },
        input,
      ),
    ).toBe(false)
    expect(
      isSameToolDefinition(
        { ...tool, transformationSpec: transformationSpec ?? null },
        { ...input, transformationSpec },
      ),
    ).toBe(true)
  })

  test("a differing user-auth action makes the definitions differ", () => {
    const tool = decodeTool(NESTED_TOOL)
    const input = toInput(tool)
    const userAuthAction = {
      type: "other",
    } as unknown as ToolInput["userAuthAction"]

    expect(isSameToolDefinition(tool, { ...input, userAuthAction })).toBe(false)
  })
})

describe("validateToolInput", () => {
  const base = toInput(decodeTool(NESTED_TOOL))

  const problemsOf = (input: ToolInput): string =>
    (() => {
      try {
        validateToolInput(input)
        return ""
      } catch (error) {
        return (error as Error).message
      }
    })()

  test("a valid definition passes", () => {
    expect(problemsOf(base)).toBe("")
  })

  test("path placeholders and path parameters must match, in both directions", () => {
    expect(
      problemsOf({ ...base, request: { ...base.request, path: "/x/{other}" } }),
    ).toContain("{other} has no path parameter")
    expect(
      problemsOf({ ...base, request: { ...base.request, path: "/x" } }),
    ).toContain('"orderId" is not in the path')
  })

  test("required body fields must be defined, at the top and inside an object", () => {
    const request: ToolRequest = {
      ...base.request,
      body: {
        params: {
          meta: {
            type: "object",
            description: null,
            properties: {},
            required: ["missing"],
          },
        },
        required: ["absent"],
      },
    }

    const message = problemsOf({ ...base, request })

    expect(message).toContain('"absent" is required but not defined')
    expect(message).toContain('"missing" is required but not defined')
  })

  test.each([
    ["integer", "1.5"],
    ["number", "abc"],
    ["boolean", "yes"],
  ] as const)("a fixed %s value must match its type", (type, value) => {
    const request: ToolRequest = {
      ...base.request,
      queryParameters: {
        lang: {
          type,
          description: null,
          required: false,
          source: { source: "fixed", value },
        },
      },
    }

    expect(problemsOf({ ...base, request })).toContain("not a valid")
  })

  test("a path without a leading slash and a blank name are reported together", () => {
    const message = problemsOf({
      ...base,
      name: " ",
      request: { ...base.request, path: "x/{orderId}" },
    })

    expect(message).toContain("name:")
    expect(message).toContain("path: must start with /")
  })
})

describe("fillToolTestInput", () => {
  const request = decodeTool(NESTED_TOOL).request

  test("fills fixed values, keeps supplied ones and needs a sample for conversation fields", () => {
    const filled = fillToolTestInput(request, {
      orderId: "A1",
      "X-Customer": "+84901234567",
      note: "hi",
      items: [{ sku: "x", qty: 1 }],
      meta: { source: "probe" },
    })

    expect(filled).toEqual({
      orderId: "A1",
      lang: "en",
      "X-Customer": "+84901234567",
      note: "hi",
      items: [{ sku: "x", qty: 1 }],
      meta: { source: "probe" },
    })
  })

  test("a missing required field is refused before anything is sent", () => {
    expect(() =>
      fillToolTestInput(request, { orderId: "A1", "X-Customer": "+1" }),
    ).toThrow(expect.objectContaining({ code: "validation" }))
  })

  test("a nested required field and a scalar type are checked", () => {
    const nested: ToolRequest = {
      ...request,
      body: {
        params: {
          order: {
            type: "object",
            description: null,
            properties: {
              qty: {
                type: "integer",
                description: null,
                source: { source: "agent" },
              },
            },
            required: ["qty"],
          },
        },
        required: ["order"],
      },
    }

    expect(() =>
      fillToolTestInput(nested, {
        orderId: "A1",
        "X-Customer": "+1",
        order: {},
      }),
    ).toThrow(REQUIRED_PROBLEM)
    expect(() =>
      fillToolTestInput(nested, {
        orderId: "A1",
        "X-Customer": "+1",
        order: { qty: "1" },
      }),
    ).toThrow(INTEGER_PROBLEM)
  })

  test("a fixed value is sent as its real type", () => {
    const typed: ToolRequest = {
      ...request,
      pathParameters: {},
      path: "/x",
      headers: {},
      queryParameters: {
        n: {
          type: "integer",
          description: null,
          required: true,
          source: { source: "fixed", value: "5" },
        },
        on: {
          type: "boolean",
          description: null,
          required: true,
          source: { source: "fixed", value: "true" },
        },
      },
      body: null,
    }

    expect(fillToolTestInput(typed, {})).toEqual({ n: 5, on: true })
  })
})

describe("test reply components", () => {
  const base = {
    message_id: "m",
    agent_response: "hi",
    conversation_id: "c",
    timestamp: 1_764_000_000,
  }

  test("shows text and hosts only, and the reply time in milliseconds", () => {
    const reply = toTestReply({
      ...base,
      ui_components: [
        {
          component_type: "cta_url",
          source: "builtin",
          id: "u1",
          cta_url: {
            body_text: "Open",
            button_label_text: "Go",
            button_url: "https://shop.example.com/a?token=secret",
          },
        },
        {
          component_type: "interactive_reply_buttons",
          source: "builtin",
          interactive_reply_buttons: {
            body_text: "Pick",
            buttons: [{ title: "Yes" }, { title: "No" }],
          },
        },
        {
          component_type: "carousel_url",
          source: "builtin",
          carousel_url: {
            body_text: "Cards",
            cards: [
              {
                image_url: "https://cdn.example.com/i.png",
                card_text: "One",
                button_display_text: "Buy",
                button_url: "https://shop.example.com/1",
              },
            ],
          },
        },
      ],
    })

    expect(reply.repliedAt).toEqual(new Date(1_764_000_000_000))
    expect(reply.uiComponents).toEqual([
      {
        type: "ctaUrl",
        id: "u1",
        bodyText: "Open",
        buttonLabel: "Go",
        host: "shop.example.com",
      },
      {
        type: "replyButtons",
        id: null,
        bodyText: "Pick",
        buttons: ["Yes", "No"],
      },
      {
        type: "carouselUrl",
        id: null,
        bodyText: "Cards",
        cards: [
          {
            text: "One",
            imageHost: "cdn.example.com",
            buttonLabel: "Buy",
            host: "shop.example.com",
          },
        ],
      },
    ])
    expect(JSON.stringify(reply)).not.toContain("token=secret")
  })

  test("an unknown type and a known type without content are unsupported", () => {
    const reply = toTestReply({
      ...base,
      ui_components: [
        // What the vendor parser makes of a type it does not know.
        {
          component_type: "unsupported",
          original_type: "hologram",
          source: null,
          id: null,
        },
        { component_type: "flow", source: "builtin" },
      ],
    })

    expect(reply.uiComponents).toEqual([
      { type: "unsupported", id: null, originalType: "hologram" },
      { type: "unsupported", id: null, originalType: "flow" },
    ])
  })

  test.each([
    [
      "image",
      {
        component_type: "image",
        image: { image_url: "https://a.io/x", body_text: "Cap" },
      },
      { type: "image", caption: "Cap", host: "a.io" },
    ],
    [
      "video",
      {
        component_type: "video",
        video: { video_url: "https://v.io/x", caption: "C" },
      },
      { type: "video", caption: "C", host: "v.io" },
    ],
    [
      "document",
      {
        component_type: "document",
        document: { document_url: "https://d.io/f", filename: "a.pdf" },
      },
      { type: "document", fileName: "a.pdf", host: "d.io" },
    ],
    [
      "location",
      {
        component_type: "location",
        location: { latitude: 1, longitude: 2, name: "Shop" },
      },
      { type: "location", name: "Shop", latitude: 1, longitude: 2 },
    ],
    [
      "list",
      {
        component_type: "interactive_list",
        interactive_list: {
          body_text: "B",
          button_text: "Pick",
          rows: [{ id: "1", title: "A" }],
        },
      },
      { type: "list", rows: [{ title: "A", description: null }] },
    ],
    [
      "multi product",
      {
        component_type: "multi_product",
        multi_product: {
          header_text: "H",
          body_text: "B",
          product_retailer_ids: ["p1"],
        },
      },
      { type: "multiProduct", productRetailerIds: ["p1"] },
    ],
    [
      "flow",
      { component_type: "flow", flow: { flow_id: 9 } },
      { type: "flow", flowId: 9 },
    ],
  ])("maps a %s component", (_name, component, expected) => {
    const reply = toTestReply({
      ...base,
      ui_components: [{ ...component, source: "builtin" }] as never,
    })

    expect(reply.uiComponents[0]).toMatchObject(expected)
  })
})

describe("essentials and diagnostic text", () => {
  test("essentials count business info, FAQs and instructions only; the store is optional", () => {
    const checklist = buildAgentChecklist({
      businessInfo: {
        description: "Shop",
        openingHours: null,
        address: null,
        email: null,
        paymentMethods: null,
        deliveryAndShipping: null,
        returnPolicy: null,
        howToOrder: null,
      },
      faqCount: 1,
      instructions: [{ reviewStatus: "active" }],
      storeConnection: toStoreConnection(null),
    })

    expect(countDoneEssentialItems(checklist)).toBe(3)
  })

  test("the cut is 64 KB of UTF-8 bytes and never splits a multi-byte character", () => {
    const text = "é".repeat(40_000) // 2 bytes each: 80,000 bytes

    const cut = truncateDiagnostic(text)

    expect(cut.truncated).toBe(true)
    expect(new TextEncoder().encode(cut.text ?? "").length).toBe(65_536)
    expect(cut.text).toBe("é".repeat(32_768))

    // A 3-byte character straddling the limit is dropped whole, not cut.
    const straddle = truncateDiagnostic(`a${"€".repeat(30_000)}`)
    expect(straddle.text).not.toContain("\uFFFD")
    expect(
      new TextEncoder().encode(straddle.text ?? "").length,
    ).toBeLessThanOrEqual(65_536)
    expect(straddle.text).toBe(`a${"€".repeat(21_845)}`)
  })

  test("text over 64 KB is cut and flagged; shorter text and null pass through", () => {
    const long = "x".repeat(70_000)

    const cut = truncateDiagnostic(long)

    expect(new TextEncoder().encode(cut.text ?? "").length).toBe(65_536)
    expect(cut.truncated).toBe(true)
    expect(truncateDiagnostic("short")).toEqual({
      text: "short",
      truncated: false,
    })
    expect(truncateDiagnostic(null)).toEqual({ text: null, truncated: false })
  })
})
