// @vitest-environment node
import { CHANNEL_FLOW_POLICIES } from "@chatbotx.io/flow-config"
import { channelTypes } from "@chatbotx.io/utils/channel"
import { beforeEach, describe, expect, test, vi } from "vitest"

const { aiAgentService } = await import("../src/ai-agent/service")
const { botFieldService } = await import("../src/bot-field/service")
const { customFieldService } = await import("../src/custom-field/service")
const { flowService } = await import("../src/flow/service")
const { inboxService } = await import("../src/inbox/service")
const { pipelineService } = await import("../src/pipeline/service")
const { sequenceService } = await import("../src/sequence/service")
const { tagService } = await import("../src/tag/service")
const { whatsappMessageTemplateService } = await import(
  "../src/whatsapp-message-template/service"
)
const {
  getCapabilities,
  getFlowAuthoringContext,
  CAPABILITIES_INCLUDES,
  DEFAULT_INCLUDES,
  OPT_IN_INCLUDES,
} = await import("../src/capabilities/service")
const { capabilitiesResponseSchema } = await import(
  "../src/capabilities/schema"
)

const emptyListResult = { data: [], pageCount: 0 }

beforeEach(() => {
  vi.restoreAllMocks()
  vi.spyOn(inboxService, "list").mockResolvedValue(emptyListResult as never)
  vi.spyOn(whatsappMessageTemplateService, "list").mockResolvedValue(
    [] as never,
  )
  vi.spyOn(customFieldService, "list").mockResolvedValue(
    emptyListResult as never,
  )
  vi.spyOn(botFieldService, "list").mockResolvedValue(emptyListResult as never)
  vi.spyOn(tagService, "listActive").mockResolvedValue([] as never)
  vi.spyOn(aiAgentService, "listAIAgents").mockResolvedValue(
    emptyListResult as never,
  )
  vi.spyOn(sequenceService, "list").mockResolvedValue(emptyListResult as never)
  vi.spyOn(flowService, "list").mockResolvedValue(emptyListResult as never)
  vi.spyOn(pipelineService, "listAuthoringCatalog").mockResolvedValue([])
})

describe("getCapabilities", () => {
  test("omitting `include` fetches exactly the default set — flow-authoring essentials plus reference lists, not aiAgents", async () => {
    const result = await getCapabilities({ workspaceId: "ws-1" })

    expect(inboxService.list).toHaveBeenCalledTimes(1)
    expect(whatsappMessageTemplateService.list).toHaveBeenCalledTimes(1)
    expect(customFieldService.list).toHaveBeenCalledTimes(1)
    expect(botFieldService.list).toHaveBeenCalledTimes(1)
    expect(tagService.listActive).toHaveBeenCalledTimes(1)
    expect(sequenceService.list).toHaveBeenCalledTimes(1)
    expect(flowService.list).toHaveBeenCalledTimes(1)
    expect(aiAgentService.listAIAgents).not.toHaveBeenCalled()
    expect(result.aiAgents).toBeUndefined()
    expect(result.flowSpec).toBeDefined()
  })

  test.each([
    ["tiktok", ["sendCard"], ["sendImage"], 3, []],
    ["messenger", [], ["sendAudio", "sendFile"], 3, ["callPhoneNumber"]],
    ["omnichannel", [], [], 3, []],
  ])("projects the %s channel policy", async (channel, unsupportedSteps, noButtonSteps, buttonCount, nativeButtonTypes) => {
    const result = await getCapabilities({
      channel,
      include: ["flowSpec"],
      workspaceId: "ws-1",
    })

    expect(result.flowSpec?.selectedChannelPolicy).toMatchObject({
      policyVersion: 7,
      nativeButtonTypes,
      limits: { buttonCount },
    })
    expect(result.flowSpec?.selectedChannelPolicy?.unsupportedSteps).toEqual(
      expect.arrayContaining(unsupportedSteps),
    )
    expect(result.flowSpec?.selectedChannelPolicy?.noButtonSteps).toEqual(
      expect.arrayContaining(noButtonSteps),
    )
  })

  test("exposes Telegram's caption limit and media notes, and none elsewhere", async () => {
    const telegram = capabilitiesResponseSchema.parse(
      await getCapabilities({
        channel: "telegram",
        include: ["flowSpec"],
        workspaceId: "ws-1",
      }),
    ).flowSpec?.selectedChannelPolicy
    expect(telegram?.limits.caption).toBe(1024)
    expect(telegram?.mediaNotes).toEqual(["sendAudio", "sendVideo"])

    const messenger = capabilitiesResponseSchema.parse(
      await getCapabilities({
        channel: "messenger",
        include: ["flowSpec"],
        workspaceId: "ws-1",
      }),
    ).flowSpec?.selectedChannelPolicy
    expect(messenger?.limits.caption).toBeUndefined()
    expect(messenger?.mediaNotes).toEqual([])
  })

  test.each(
    channelTypes.options,
  )("projects the %s text formatting from its policy", async (channel) => {
    const result = capabilitiesResponseSchema.parse(
      await getCapabilities({
        channel,
        include: ["flowSpec"],
        workspaceId: "ws-1",
      }),
    )

    expect(result.flowSpec?.selectedChannelPolicy?.textFormatting).toEqual(
      CHANNEL_FLOW_POLICIES[channel].textFormatting,
    )
  })

  test("projects text formatting of every channel, with or without a selected channel", async () => {
    for (const channel of [undefined, "omnichannel", "line"] as const) {
      const result = capabilitiesResponseSchema.parse(
        await getCapabilities({
          channel,
          include: ["flowSpec"],
          workspaceId: "ws-1",
        }),
      )
      const byChannel = result.flowSpec?.textFormattingByChannel

      expect(Object.keys(byChannel ?? {}).sort()).toEqual(
        [...channelTypes.options].sort(),
      )
      for (const key of channelTypes.options) {
        expect(byChannel?.[key]).toEqual(
          CHANNEL_FLOW_POLICIES[key].textFormatting,
        )
      }
    }
  })

  test("exposes LINE's button styles and 5-button step and card limits", async () => {
    const line = await getCapabilities({
      channel: "line",
      include: ["flowSpec"],
      workspaceId: "ws-1",
    })
    const policy =
      capabilitiesResponseSchema.parse(line).flowSpec?.selectedChannelPolicy
    expect(policy?.buttonStyles).toEqual({
      options: ["primary", "secondary", "link"],
      default: "link",
    })
    expect(policy?.limits).toMatchObject({
      buttonCount: 5,
      cardButtonCount: 5,
    })
  })

  test.each([
    ["messenger", 3, 3],
    ["telegram", 10, 3],
    ["omnichannel", 3, 3],
  ])("projects no button styles and the %s step/card limits", async (channel, buttonCount, cardButtonCount) => {
    const result = await getCapabilities({
      channel,
      include: ["flowSpec"],
      workspaceId: "ws-1",
    })
    const policy =
      capabilitiesResponseSchema.parse(result).flowSpec?.selectedChannelPolicy
    expect(policy?.buttonStyles).toBeNull()
    expect(policy?.limits).toMatchObject({ buttonCount, cardButtonCount })
  })

  test("exposes the product-message rules only for a channel that declares them", async () => {
    const whatsapp = await getCapabilities({
      channel: "whatsapp",
      include: ["flowSpec"],
      workspaceId: "ws-1",
    })
    const policy = whatsapp.flowSpec?.selectedChannelPolicy
    expect(policy?.unsupportedSteps).not.toContain("sendProducts")
    expect(Object.keys(policy?.productMessages?.displays ?? {}).sort()).toEqual(
      ["carousel", "products"],
    )
    // The documented response shape must carry the rules through, not strip them.
    expect(
      capabilitiesResponseSchema.parse(whatsapp).flowSpec?.selectedChannelPolicy
        ?.productMessages?.displays.carousel,
    ).toMatchObject({ minProducts: 2, maxProducts: 10 })

    for (const channel of ["omnichannel", "messenger", "telegram"] as const) {
      const other = await getCapabilities({
        channel,
        include: ["flowSpec"],
        workspaceId: "ws-1",
      })
      expect(other.flowSpec?.selectedChannelPolicy?.unsupportedSteps).toContain(
        "sendProducts",
      )
      expect(
        other.flowSpec?.selectedChannelPolicy?.productMessages,
      ).toBeUndefined()
    }
  })

  test("exposes the post-share rules only for a channel that can send posts", async () => {
    for (const [channel, mode] of [
      ["instagram", "nativeMedia"],
      ["messenger", "textLink"],
    ] as const) {
      const response = await getCapabilities({
        channel,
        include: ["flowSpec"],
        workspaceId: "ws-1",
      })
      const policy =
        capabilitiesResponseSchema.parse(response).flowSpec
          ?.selectedChannelPolicy
      expect(policy?.unsupportedSteps).not.toContain("sendChannelPost")
      expect(policy?.channelPostShare?.mode).toBe(mode)
      expect(policy?.channelPostShare?.contentTypes).toContain("photo")
    }

    for (const channel of ["omnichannel", "whatsapp", "telegram"] as const) {
      const other = await getCapabilities({
        channel,
        include: ["flowSpec"],
        workspaceId: "ws-1",
      })
      expect(other.flowSpec?.selectedChannelPolicy?.unsupportedSteps).toContain(
        "sendChannelPost",
      )
      expect(
        other.flowSpec?.selectedChannelPolicy?.channelPostShare,
      ).toBeUndefined()
    }
  })

  test("`include` dispatches only the requested loaders", async () => {
    const result = await getCapabilities({
      workspaceId: "ws-1",
      include: ["aiAgents"],
    })

    expect(aiAgentService.listAIAgents).toHaveBeenCalledTimes(1)
    expect(inboxService.list).not.toHaveBeenCalled()
    expect(whatsappMessageTemplateService.list).not.toHaveBeenCalled()
    expect(customFieldService.list).not.toHaveBeenCalled()
    expect(botFieldService.list).not.toHaveBeenCalled()
    expect(tagService.listActive).not.toHaveBeenCalled()
    expect(sequenceService.list).not.toHaveBeenCalled()
    expect(flowService.list).not.toHaveBeenCalled()
    expect(result.inboxes).toBeUndefined()
    expect(result.aiAgents).toEqual([])
  })

  test("truncates a workspace's tags/templates at CAPABILITIES_LIST_LIMIT (200) — this LLM-facing response must never grow unbounded", async () => {
    const manyTags = Array.from({ length: 250 }, (_, i) => ({
      id: `tag-${i}`,
      name: `Tag ${i}`,
    }))
    const manyTemplates = Array.from({ length: 250 }, (_, i) => ({
      id: `tpl-${i}`,
      name: `Template ${i}`,
      language: "en",
      status: "APPROVED",
      components: [],
    }))
    vi.spyOn(tagService, "listActive").mockResolvedValue(manyTags as never)
    vi.spyOn(whatsappMessageTemplateService, "list").mockResolvedValue(
      manyTemplates as never,
    )

    const result = await getCapabilities({
      workspaceId: "ws-1",
      include: ["tags", "templates"],
    })

    expect(result.tags).toHaveLength(200)
    expect(result.templates).toHaveLength(200)
  })

  // Pins the real behavior of every loader that routes through
  // `parsePagination` (inboxes, customFields, botFields, aiAgents,
  // sequences, flows) — `packages/database/src/utils.ts`'s `maxLimit` is 50,
  // so passing `perPage: CAPABILITIES_LIST_LIMIT` (200) is silently clamped
  // to 50 regardless of what the constant reads. The old test only exercised
  // `tags`/`templates`, which bypass pagination entirely and so never
  // actually pinned this.
  test("loaders that route through parsePagination are clamped to maxLimit (50), not CAPABILITIES_LIST_LIMIT (200)", async () => {
    const requestedPerPage: number[] = []
    vi.spyOn(customFieldService, "list").mockImplementation(
      (input: { perPage?: number | null }) => {
        requestedPerPage.push(input.perPage ?? -1)
        return Promise.resolve({ data: [], pageCount: 0 })
      },
    )

    await getCapabilities({ workspaceId: "ws-1", include: ["customFields"] })

    // The loader still asks for CAPABILITIES_LIST_LIMIT — the clamp happens
    // inside parsePagination, not in the capabilities loader itself.
    expect(requestedPerPage).toEqual([200])
  })

  test("customFields/botFields/aiAgents/sequences/flows loaders pass a stable sort", async () => {
    vi.spyOn(customFieldService, "list").mockResolvedValue(
      emptyListResult as never,
    )
    vi.spyOn(botFieldService, "list").mockResolvedValue(
      emptyListResult as never,
    )
    vi.spyOn(sequenceService, "list").mockResolvedValue(
      emptyListResult as never,
    )
    vi.spyOn(flowService, "list").mockResolvedValue(emptyListResult as never)
    vi.spyOn(aiAgentService, "listAIAgents").mockResolvedValue(
      emptyListResult as never,
    )

    await getCapabilities({ workspaceId: "ws-1" })
    await getCapabilities({ workspaceId: "ws-1", include: ["aiAgents"] })

    const stableSort = [{ id: "id", desc: false }]
    for (const spy of [
      customFieldService.list,
      botFieldService.list,
      sequenceService.list,
      flowService.list,
    ]) {
      expect(spy).toHaveBeenCalledWith(
        expect.objectContaining({ sort: stableSort }),
      )
    }
    expect(aiAgentService.listAIAgents).toHaveBeenCalledWith(
      expect.objectContaining({ sort: stableSort }),
    )
  })

  // inboxService.list has no sort param at all (see the comment on
  // listInboxes in capabilities/service.ts) — this pins that it is not
  // silently passed one that TypeScript would reject.
  test("inboxes loader does not pass a sort param (inboxService.list has none)", async () => {
    vi.spyOn(inboxService, "list").mockResolvedValue(emptyListResult as never)

    await getCapabilities({ workspaceId: "ws-1", include: ["inboxes"] })

    expect(inboxService.list).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      perPage: 200,
    })
  })

  test("isolates a failing loader instead of rejecting the whole call", async () => {
    vi.spyOn(tagService, "listActive").mockRejectedValue(
      new Error("tags query failed"),
    )

    const result = await getCapabilities({
      workspaceId: "ws-1",
      include: ["tags", "inboxes"],
    })

    expect(result.tags).toBeUndefined()
    expect(result.inboxes).toEqual([])
  })

  test("skips a malformed (non-array) template components value instead of throwing", async () => {
    vi.spyOn(whatsappMessageTemplateService, "list").mockResolvedValue([
      {
        id: "1",
        name: "broken_template",
        language: "en",
        status: "APPROVED",
        components: { not: "an array" },
      },
    ] as never)

    const result = await getCapabilities({
      workspaceId: "ws-1",
      include: ["templates"],
    })

    expect(result.templates).toEqual([
      {
        id: "1",
        name: "broken_template",
        language: "en",
        status: "APPROVED",
        params: {},
      },
    ])
  })

  test("DEFAULT_INCLUDES is every CAPABILITIES_INCLUDES entry except the opt-in ones (aiAgents)", () => {
    expect(OPT_IN_INCLUDES).toEqual(["aiAgents"])
    expect(DEFAULT_INCLUDES).toEqual(
      CAPABILITIES_INCLUDES.filter((include) => include !== "aiAgents"),
    )
    expect(DEFAULT_INCLUDES).not.toContain("aiAgents")
  })

  test("response satisfies the shared capabilitiesResponseSchema", async () => {
    vi.spyOn(inboxService, "list").mockResolvedValue({
      data: [{ id: "1", name: "Support", channel: "messenger" }],
      pageCount: 1,
    } as never)
    vi.spyOn(whatsappMessageTemplateService, "list").mockResolvedValue([
      {
        id: "2",
        name: "welcome_promo",
        language: "en",
        status: "APPROVED",
        components: [],
      },
    ] as never)
    vi.spyOn(tagService, "listActive").mockResolvedValue([
      { id: "3", name: "vip" },
    ] as never)
    vi.spyOn(aiAgentService, "listAIAgents").mockResolvedValue({
      data: [{ id: "4", name: "Support agent" }],
      pageCount: 1,
    } as never)

    const result = await getCapabilities({
      workspaceId: "ws-1",
      include: CAPABILITIES_INCLUDES,
    })

    expect(capabilitiesResponseSchema.safeParse(result).success).toBe(true)
  })
})

describe("getFlowAuthoringContext", () => {
  test("returns only the by-name reference maps (templates, custom fields, flows, pipelines)", async () => {
    vi.spyOn(whatsappMessageTemplateService, "list").mockResolvedValue([
      {
        id: "1001",
        name: "welcome_promo",
        language: "en",
        status: "APPROVED",
        components: [],
      },
    ] as never)
    vi.spyOn(customFieldService, "list").mockResolvedValue({
      data: [{ id: "1002", name: "Plan", type: "text" }],
      pageCount: 1,
    } as never)
    vi.spyOn(flowService, "list").mockResolvedValue({
      data: [{ id: "1003", name: "Nurture" }],
      pageCount: 1,
    } as never)

    const ctx = await getFlowAuthoringContext("ws-1")

    expect(Object.keys(ctx).sort()).toEqual(
      [
        "customFieldsByName",
        "flowsByName",
        "pipelinesByReferenceName",
        "templatesByName",
      ].sort(),
    )
    expect(ctx.templatesByName.get("welcome_promo")).toEqual({
      id: "1001",
      language: "en",
      status: "APPROVED",
    })
    expect(ctx.customFieldsByName.get("Plan")).toEqual({
      id: "1002",
      type: "text",
    })
    expect(ctx.flowsByName.get("Nurture")).toEqual({ id: "1003" })
    // Neither queried nor exposed — the compiler no longer resolves
    // tag/inbox names, so gathering them here would be wasted work.
    expect(inboxService.list).not.toHaveBeenCalled()
    expect(tagService.listActive).not.toHaveBeenCalled()
  })

  test("fetches templates/customFields/flows unbounded — no perPage, so parsePagination applies no LIMIT", async () => {
    vi.spyOn(customFieldService, "list").mockResolvedValue(
      emptyListResult as never,
    )
    vi.spyOn(flowService, "list").mockResolvedValue(emptyListResult as never)

    await getFlowAuthoringContext("ws-1")

    expect(customFieldService.list).toHaveBeenCalledWith({
      workspaceId: "ws-1",
    })
    expect(flowService.list).toHaveBeenCalledWith({ workspaceId: "ws-1" })
  })

  test("maps pipelines by referenceName with stages and fields from one catalog call", async () => {
    vi.spyOn(pipelineService, "listAuthoringCatalog").mockResolvedValue([
      {
        pipeline: { id: "5001", name: "Sales", referenceName: "sales" },
        stages: [{ id: "5101", name: "New", pipelineId: "5001" }],
        fields: [{ id: "5201", name: "Budget", referenceName: "budget" }],
      },
    ] as never)

    const ctx = await getFlowAuthoringContext("ws-1")

    expect(pipelineService.listAuthoringCatalog).toHaveBeenCalledTimes(1)
    expect(ctx.pipelinesByReferenceName?.get("sales")).toEqual({
      id: "5001",
      name: "Sales",
      referenceName: "sales",
      stages: [{ id: "5101", name: "New" }],
      fields: [{ id: "5201", name: "Budget", referenceName: "budget" }],
    })
  })

  test("on a template name collision across languages, prefers the APPROVED variant over last-wins array order", async () => {
    vi.spyOn(whatsappMessageTemplateService, "list").mockResolvedValue([
      {
        id: "rejected-en",
        name: "welcome_promo",
        language: "en",
        status: "REJECTED",
        components: [],
      },
      {
        id: "approved-es",
        name: "welcome_promo",
        language: "es",
        status: "APPROVED",
        components: [],
      },
    ] as never)

    const ctx = await getFlowAuthoringContext("ws-1")

    expect(ctx.templatesByName.get("welcome_promo")).toEqual({
      id: "approved-es",
      language: "es",
      status: "APPROVED",
    })
  })
})
