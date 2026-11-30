import type { ExternalAgentConnectorModel } from "@chatbotx.io/database/types"
import type { ConnectorTool } from "@chatbotx.io/integration-meta-business-agent"
import { describe, expect, test } from "vitest"
import {
  INSTRUCTION_NAME_MAX_LENGTH,
  isInstructionNameVariant,
  normalizeInstructionName,
} from "../src/meta-business-agent/instruction-name"
import {
  type BusinessInfo,
  clearsContactField,
  countDoneChecklistItems,
  mergeBusinessInfo,
  toBusinessInfo,
  toInstruction,
  toMetaBusinessInfo,
  toMetaSkillInput,
  toStoreConnection,
  toTestReply,
} from "../src/meta-business-agent/schema"
import {
  type AgentProbe,
  buildAgentChecklist,
  resolveAgentStatus,
} from "../src/meta-business-agent/status"
import {
  isCompatibleStoreConnector,
  STORE_TOOL_DEFINITIONS,
} from "../src/meta-business-agent/store-tools"
import {
  metaConnector,
  metaSkill,
  metaTool,
  settings,
} from "./helpers/meta-business-agent"

const META_SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/

const EMPTY_INFO: BusinessInfo = {
  description: null,
  openingHours: null,
  address: null,
  email: null,
  paymentMethods: null,
  deliveryAndShipping: null,
  returnPolicy: null,
  howToOrder: null,
}

describe("resolveAgentStatus", () => {
  test.each<[string, AgentProbe, string, string | null]>([
    [
      "unsupported channel",
      { kind: "blocked", status: "notSupported" },
      "notSupported",
      null,
    ],
    [
      "terms of service",
      { kind: "blocked", status: "termsRequired" },
      "termsRequired",
      null,
    ],
    ["no access", { kind: "blocked", status: "noAccess" }, "noAccess", null],
    [
      "not eligible keeps Meta's reason",
      { kind: "ineligible", reason: "Country not supported" },
      "unavailable",
      "Country not supported",
    ],
    ["no agent yet", { kind: "notSetUp" }, "notSetUp", null],
    [
      "switched off",
      {
        kind: "configured",
        settings: settings({ rollout: { enabled: false } }),
      },
      "off",
      null,
    ],
    [
      "on for everyone",
      { kind: "configured", settings: settings({ ai_audience: "EVERYONE" }) },
      "live",
      null,
    ],
    [
      "on for allow-listed numbers only",
      {
        kind: "configured",
        settings: settings({ ai_audience: "ALLOWLISTED_ONLY" }),
      },
      "liveForTestNumbers",
      null,
    ],
    [
      "on with an unreported audience is not claimed live",
      { kind: "configured", settings: settings({ ai_audience: null }) },
      "liveForTestNumbers",
      null,
    ],
  ])("%s", (_name, probe, status, unavailableReason) => {
    expect(resolveAgentStatus(probe)).toEqual({ status, unavailableReason })
  })
})

describe("checklist", () => {
  const input = {
    businessInfo: { ...EMPTY_INFO, description: "Shop", email: " " },
    faqCount: 2,
    instructions: [
      { reviewStatus: "active" as const },
      { reviewStatus: "inReview" as const },
      { reviewStatus: "blocked" as const },
    ],
    storeConnection: toStoreConnection(null),
  }

  test("counts filled business info fields (blank text is not filled), faqs and instruction states", () => {
    expect(buildAgentChecklist(input)).toEqual({
      businessInfo: { filledFields: 1 },
      faqs: { count: 2 },
      instructions: { active: 1, inReview: 1, blocked: 1 },
      storeConnection: { status: "notConnected" },
    })
  })

  test("an instruction in review or blocked is not done; only active counts", () => {
    const checklist = buildAgentChecklist({
      ...input,
      instructions: [{ reviewStatus: "inReview" }, { reviewStatus: "blocked" }],
    })

    expect(countDoneChecklistItems(checklist)).toBe(2)
    expect(
      countDoneChecklistItems(
        buildAgentChecklist({
          ...input,
          instructions: [{ reviewStatus: "active" }],
        }),
      ),
    ).toBe(3)
  })

  test("all four items done only with a connected store", () => {
    const connected = toStoreConnection({
      status: "active",
      connectedAt: new Date(),
      tokenPrefix: "cbx_agt_abcd",
      lastErrorCode: null,
    } as ExternalAgentConnectorModel)

    expect(
      countDoneChecklistItems(
        buildAgentChecklist({
          ...input,
          instructions: [{ reviewStatus: "active" }],
          storeConnection: connected,
        }),
      ),
    ).toBe(4)
  })
})

describe("isInstructionNameVariant", () => {
  test.each([
    ["returns", "Returns", true],
    ["returns-2", "Returns", true],
    ["returns-17", "Returns", true],
    ["returns-b", "Returns", false],
    ["refunds-2", "Returns", false],
  ])("%s for the name %s is %s", (candidate, name, expected) => {
    expect(isInstructionNameVariant(candidate, name)).toBe(expected)
  })

  test("a suffixed form of a name cut to the limit is recognised", () => {
    const long = "a".repeat(80)
    const suffixed = normalizeInstructionName(long, [
      normalizeInstructionName(long, []),
    ])

    expect(suffixed.length).toBeLessThanOrEqual(INSTRUCTION_NAME_MAX_LENGTH)
    expect(isInstructionNameVariant(suffixed, long)).toBe(true)
  })
})

describe("normalizeInstructionName", () => {
  test("strips Vietnamese diacritics and turns runs of other characters into one dash", () => {
    expect(normalizeInstructionName("Hướng dẫn đổi trả hàng!", [])).toBe(
      "huong-dan-doi-tra-hang",
    )
    expect(normalizeInstructionName("Đặt  hàng___nhanh", [])).toBe(
      "dat-hang-nhanh",
    )
  })

  test("falls back to `instruction` when nothing usable is left", () => {
    expect(normalizeInstructionName("!!! ???", [])).toBe("instruction")
    expect(normalizeInstructionName("", [])).toBe("instruction")
  })

  test("appends -2, -3 on collisions", () => {
    expect(normalizeInstructionName("Refunds", ["refunds"])).toBe("refunds-2")
    expect(normalizeInstructionName("Refunds", ["refunds", "refunds-2"])).toBe(
      "refunds-3",
    )
  })

  test("is cut to 64 characters without a trailing dash, and a suffix still fits", () => {
    const long = `${"a".repeat(63)} b`
    const slug = normalizeInstructionName(long, [])

    expect(slug).toBe("a".repeat(63))
    expect(slug.length).toBeLessThanOrEqual(INSTRUCTION_NAME_MAX_LENGTH)

    const collided = normalizeInstructionName("a".repeat(70), ["a".repeat(64)])
    expect(collided).toBe(`${"a".repeat(62)}-2`)
    expect(collided.length).toBe(INSTRUCTION_NAME_MAX_LENGTH)
    expect(collided).toMatch(META_SLUG)
  })
})

describe("Meta field mapping", () => {
  test("business info round-trips and a cleared field is sent as an empty string", () => {
    const info: BusinessInfo = {
      description: "Shop",
      openingHours: "9-5",
      address: "Main St",
      email: "a@b.co",
      paymentMethods: "Card",
      deliveryAndShipping: "Courier",
      returnPolicy: "30 days",
      howToOrder: "Message us",
    }

    expect(toBusinessInfo(toMetaBusinessInfo(info))).toEqual(info)
    expect(toMetaBusinessInfo({ ...EMPTY_INFO, description: "Shop" })).toEqual({
      business_description: "Shop",
      payment_method: "",
      delivery_and_shipping: "",
      return_policy: "",
      purchase_info: "",
      contact_info: { email: "", hours_of_operation: "", address: "" },
    })
  })

  test("Meta's empty strings read back as null", () => {
    expect(
      toBusinessInfo({
        business_description: "",
        contact_info: { email: "", hours_of_operation: " ", address: "" },
      }),
    ).toEqual(EMPTY_INFO)
  })

  test("only emptying a filled contact field needs a reset", () => {
    const filled: BusinessInfo = {
      ...EMPTY_INFO,
      description: "Shop",
      email: "a@b.co",
    }
    expect(clearsContactField(filled, { ...filled, email: null })).toBe(true)
    expect(clearsContactField(filled, { ...filled, description: null })).toBe(
      false,
    )
    expect(clearsContactField(filled, { ...filled, address: null })).toBe(false)
    expect(clearsContactField(filled, { ...filled, email: "x@y.co" })).toBe(
      false,
    )
  })

  test("a patch changes only the named fields; null clears one", () => {
    const merged = mergeBusinessInfo(
      { ...EMPTY_INFO, description: "Old", returnPolicy: "30 days" },
      { description: "New", returnPolicy: null },
    )

    expect(merged.description).toBe("New")
    expect(merged.returnPolicy).toBeNull()
  })

  test.each([
    ["active", "active"],
    ["pending_review", "inReview"],
    ["blocked", "blocked"],
    [null, "active"],
  ] as const)("a skill with status %s is %s", (status, reviewStatus) => {
    expect(toInstruction(metaSkill({ status })).reviewStatus).toBe(reviewStatus)
  })

  test("an instruction is a Meta skill: title, description and skill", () => {
    expect(
      toMetaSkillInput({ name: "n", whenToUse: "w", instructions: "i" }),
    ).toEqual({ title: "n", description: "w", skill: "i" })
  })

  test("test reply maps the hand-over reason", () => {
    const base = {
      message_id: "m",
      agent_response: "hi",
      conversation_id: "c",
    }

    expect(
      toTestReply({ ...base, handoff_reason: "business_missing_info" })
        .handoverReason,
    ).toBe("missingInformation")
    expect(
      toTestReply({ ...base, handoff_reason: "something_else" }).handoverReason,
    ).toBe("other")
    expect(toTestReply(base)).toEqual({
      reply: "hi",
      conversationId: "c",
      quickReplies: [],
      handoverReason: null,
      noReplyReason: null,
    })
  })
})

describe("isCompatibleStoreConnector", () => {
  const baseUrl = "https://app.example.com"
  const ownTools = STORE_TOOL_DEFINITIONS.map((definition) =>
    metaTool(definition.name, {
      request_definition: definition.request_definition,
    }),
  )

  test("takes over our own connector, even with some tools missing", () => {
    expect(
      isCompatibleStoreConnector({
        connector: metaConnector(),
        tools: ownTools.slice(0, 1),
        baseUrl,
      }),
    ).toBe(true)
  })

  test("adopts a connector whose tools match every definition exactly", () => {
    expect(
      isCompatibleStoreConnector({
        connector: metaConnector(),
        tools: ownTools,
        baseUrl,
      }),
    ).toBe(true)
  })

  /** Our own tool with one execution-relevant part changed. */
  const brokenTool = (
    name: string,
    change: (tool: ConnectorTool) => ConnectorTool,
  ): ConnectorTool[] =>
    ownTools.map((tool) => (tool.name === name ? change(tool) : tool))

  test.each([
    [
      "a missing query parameter",
      brokenTool("search_products", (tool) => ({
        ...tool,
        request_definition: {
          ...tool.request_definition,
          query_parameters: { limit: { type: "integer", required: false } },
        },
      })),
    ],
    [
      "a missing path parameter",
      brokenTool("get_product", (tool) => ({
        ...tool,
        request_definition: {
          ...tool.request_definition,
          path_parameters: {},
        },
      })),
    ],
    [
      "a wrong required flag",
      brokenTool("search_products", (tool) => ({
        ...tool,
        request_definition: {
          ...tool.request_definition,
          query_parameters: {
            q: { type: "string", required: false },
            limit: { type: "integer", required: false },
          },
        },
      })),
    ],
    [
      "a wrong parameter type",
      brokenTool("search_products", (tool) => ({
        ...tool,
        request_definition: {
          ...tool.request_definition,
          query_parameters: {
            q: { type: "integer", required: true },
            limit: { type: "integer", required: false },
          },
        },
      })),
    ],
    [
      "an extra parameter",
      brokenTool("get_store_info", (tool) => ({
        ...tool,
        request_definition: {
          ...tool.request_definition,
          query_parameters: { admin: { type: "string" } },
        },
      })),
    ],
    [
      "a user-auth requirement",
      brokenTool("get_store_info", (tool) => ({
        ...tool,
        user_auth_required: true,
      })),
    ],
    [
      "a response transformation",
      brokenTool("get_store_info", (tool) => ({
        ...tool,
        transformation_spec: { keep: ["name"] },
      })),
    ],
  ])("refuses our tool name with %s", (_name, tools) => {
    expect(
      isCompatibleStoreConnector({
        connector: metaConnector(),
        tools,
        baseUrl,
      }),
    ).toBe(false)
  })

  test.each([
    [
      "another base url",
      metaConnector({ base_url: "https://other.example.com" }),
      ownTools,
    ],
    ["another auth type", metaConnector({ auth_type: "NONE" }), ownTools],
    [
      "another header prefix",
      metaConnector({
        auth_config: {
          api_key: {
            headers: [
              { field_name: "Authorization", value: "*", prefix: "Token " },
            ],
          },
        },
      }),
      ownTools,
    ],
    [
      "a tool that is not ours",
      metaConnector(),
      [metaTool("delete_everything")],
    ],
    [
      "one of our tools pointing somewhere else",
      metaConnector(),
      [
        metaTool("search_products", {
          request_definition: { method: "GET", path: "/elsewhere" },
        }),
      ],
    ],
  ])("refuses %s", (_name, connector, tools) => {
    expect(isCompatibleStoreConnector({ connector, tools, baseUrl })).toBe(
      false,
    )
  })
})
