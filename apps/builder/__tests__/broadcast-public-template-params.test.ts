// @vitest-environment node

import { beforeEach, describe, expect, test, vi } from "vitest"

const {
  expandContentSetRows,
  resolveTemplateParams,
  resolveTemplateParamsFromContentSet,
} = vi.hoisted(() => ({
  expandContentSetRows: vi.fn(),
  resolveTemplateParams: vi.fn(),
  resolveTemplateParamsFromContentSet: vi.fn(),
}))

vi.mock("@chatbotx.io/business", () => ({
  expandContentSetRows,
  resolveTemplateParams,
  resolveTemplateParamsFromContentSet,
  channelHasContentSet: (channel: string) => channel === "messenger",
}))
vi.mock("@chatbotx.io/business/errors", () => ({
  validationException: (field: string, message: string) =>
    Object.assign(new Error(message), { code: "validation", field }),
}))

const { resolvePublicBroadcastTemplateParams } = await import(
  "@/features/broadcasts/lib/resolve-public-template-params"
)
const { createBroadcastPublicRequest } = await import(
  "@/features/broadcasts/schema/public"
)

const base = {
  channel: "whatsapp" as const,
  subaction: "whatsappTemplateMessage" as const,
  schedulesType: "now" as const,
  schedulesAt: null,
  contactFilter: { operator: "and" as const, conditions: [] },
  saveAsDraft: true,
}

const messengerBase = {
  ...base,
  channel: "messenger" as const,
  subaction: "messengerTemplateMessage" as const,
}

beforeEach(() => {
  vi.clearAllMocks()
  resolveTemplateParams.mockResolvedValue({ body: [{ text: "Ann" }] })
  resolveTemplateParamsFromContentSet.mockResolvedValue([])
})

describe("resolvePublicBroadcastTemplateParams", () => {
  test("turns top-level templateParams into templateData", async () => {
    const result = await resolvePublicBroadcastTemplateParams({
      workspaceId: "ws-1",
      request: {
        ...base,
        templateId: "t-1",
        templateParams: { "body.1": "Ann" },
      },
    })

    expect(resolveTemplateParams).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      channel: "whatsapp",
      templateId: "t-1",
      values: { "body.1": "Ann" },
      field: "templateParams",
    })
    expect(result.templateData).toEqual({ body: [{ text: "Ann" }] })
    expect(result).not.toHaveProperty("templateParams")
  })

  test("resolves each target with its own template and error path", async () => {
    const result = await resolvePublicBroadcastTemplateParams({
      workspaceId: "ws-1",
      request: {
        ...base,
        targets: [
          {
            inboxId: "1",
            templateId: "t-1",
            templateParams: { "body.1": "A" },
          },
          { inboxId: "2", flowId: "9" },
        ],
      },
    })

    expect(resolveTemplateParams).toHaveBeenCalledOnce()
    expect(resolveTemplateParams).toHaveBeenCalledWith(
      expect.objectContaining({
        templateId: "t-1",
        field: "targets.0.templateParams",
      }),
    )
    expect(result.targets).toEqual([
      {
        inboxId: "1",
        templateId: "t-1",
        templateData: { body: [{ text: "Ann" }] },
      },
      { inboxId: "2", flowId: "9", templateData: undefined },
    ])
  })

  test("templateParams without a templateId is a 422", async () => {
    await expect(
      resolvePublicBroadcastTemplateParams({
        workspaceId: "ws-1",
        request: { ...base, flowId: "9", templateParams: { "body.1": "A" } },
      }),
    ).rejects.toMatchObject({ code: "validation", field: "templateParams" })
  })

  test("a caller-built templateData passes through untouched", async () => {
    const templateData = { body: [{ type: "text" as const, text: "Raw" }] }
    const result = await resolvePublicBroadcastTemplateParams({
      workspaceId: "ws-1",
      request: { ...base, templateId: "t-1", templateData },
    })

    expect(resolveTemplateParams).not.toHaveBeenCalled()
    expect(result.templateData).toBe(templateData)
  })
})

const tet = { templateName: "promo", language: "vi", setName: "Tết" }
const trungThu = { templateName: "promo", language: "vi", setName: "Trung thu" }

describe("content set rows", () => {
  test("rows only: the expanded Pages become targets filled from each row's set in one call", async () => {
    expandContentSetRows.mockResolvedValue([
      {
        inboxId: "1",
        templateId: "11",
        contentSetName: "Tết",
        field: "contentSets.0",
      },
      {
        inboxId: "2",
        templateId: "22",
        contentSetName: "Trung thu",
        field: "contentSets.1",
      },
    ])
    resolveTemplateParamsFromContentSet.mockResolvedValue([
      { body: [{ text: "Ann" }] },
      { body: [{ text: "Bo" }] },
    ])

    const result = await resolvePublicBroadcastTemplateParams({
      workspaceId: "ws-1",
      request: { ...messengerBase, contentSets: [tet, trungThu] },
    })

    expect(expandContentSetRows).toHaveBeenCalledOnce()
    expect(expandContentSetRows).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      rows: [tet, trungThu],
      targets: undefined,
    })
    expect(resolveTemplateParamsFromContentSet).toHaveBeenCalledOnce()
    expect(resolveTemplateParamsFromContentSet).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      channel: "messenger",
      entries: [
        {
          templateId: "11",
          field: "contentSets.0",
          contentSetName: "Tết",
        },
        {
          templateId: "22",
          field: "contentSets.1",
          contentSetName: "Trung thu",
        },
      ],
    })
    expect(result.targets).toEqual([
      {
        inboxId: "1",
        templateId: "11",
        templateData: { body: [{ text: "Ann" }] },
      },
      {
        inboxId: "2",
        templateId: "22",
        templateData: { body: [{ text: "Bo" }] },
      },
    ])
    expect(result).not.toHaveProperty("contentSets")
  })

  test("rows with targets: the targets are the membership and templateParams win over the row", async () => {
    expandContentSetRows.mockResolvedValue([
      {
        inboxId: "1",
        templateId: "11",
        contentSetName: "Tết",
        field: "targets.0.templateParams",
      },
      {
        inboxId: "2",
        templateId: "99",
        field: "targets.1.templateParams",
      },
    ])
    resolveTemplateParamsFromContentSet.mockResolvedValue([
      undefined,
      { body: [{ text: "default" }] },
    ])

    const result = await resolvePublicBroadcastTemplateParams({
      workspaceId: "ws-1",
      request: {
        ...messengerBase,
        contentSets: [tet],
        targets: [
          { inboxId: "1", templateParams: { "body.1": "Ann" } },
          { inboxId: "2", templateId: "99" },
        ],
      },
    })

    expect(expandContentSetRows).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      rows: [tet],
      targets: [
        { inboxId: "1", templateId: undefined },
        { inboxId: "2", templateId: "99" },
      ],
    })
    expect(resolveTemplateParams).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      channel: "messenger",
      templateId: "11",
      values: { "body.1": "Ann" },
      contentSetName: "Tết",
      field: "targets.0.templateParams",
    })
    // The explicit template differs from the row's: no set is passed on.
    expect(resolveTemplateParamsFromContentSet).toHaveBeenCalledWith(
      expect.objectContaining({
        entries: [
          {
            templateId: "99",
            field: "targets.1.templateParams",
            contentSetName: undefined,
          },
        ],
      }),
    )
    expect(result.targets?.map((target) => target.templateId)).toEqual([
      "11",
      "99",
    ])
  })

  test("an explicit templateData on a target is kept and the row does not fill it", async () => {
    const templateData = { body: [{ type: "text" as const, text: "mine" }] }
    expandContentSetRows.mockResolvedValue([
      {
        inboxId: "1",
        templateId: "11",
        contentSetName: "Tết",
        field: "targets.0.templateParams",
      },
    ])

    const result = await resolvePublicBroadcastTemplateParams({
      workspaceId: "ws-1",
      request: {
        ...messengerBase,
        contentSets: [tet],
        targets: [{ inboxId: "1", templateData }],
      },
    })

    expect(resolveTemplateParamsFromContentSet).toHaveBeenCalledWith(
      expect.objectContaining({ entries: [] }),
    )
    expect(result.targets?.[0]?.templateData).toEqual(templateData)
  })

  test.each([
    ["a top-level templateId", { templateId: "11" }, "templateId"],
    [
      "a top-level templateData",
      { templateData: { body: [{ type: "text" as const, text: "x" }] } },
      "templateData",
    ],
    [
      "a top-level templateParams",
      { templateParams: { "body.1": "x" } },
      "templateParams",
    ],
    ["a top-level flowId", { flowId: "9" }, "flowId"],
    [
      "a flow target",
      {
        targets: [
          { inboxId: "1", templateId: "11" },
          { inboxId: "2", flowId: "9" },
        ],
      },
      "targets.1.flowId",
    ],
  ])("%s with contentSets is a 422 on its field, before anything is read", async (_name, extra, field) => {
    await expect(
      resolvePublicBroadcastTemplateParams({
        workspaceId: "ws-1",
        request: { ...messengerBase, contentSets: [tet], ...extra },
      }),
    ).rejects.toMatchObject({ code: "validation", field })
    expect(expandContentSetRows).not.toHaveBeenCalled()
  })

  test("rows on a channel without content sets are a 422, not ignored", async () => {
    await expect(
      resolvePublicBroadcastTemplateParams({
        workspaceId: "ws-1",
        request: { ...base, contentSets: [tet] },
      }),
    ).rejects.toMatchObject({ code: "validation", field: "contentSets" })
    expect(expandContentSetRows).not.toHaveBeenCalled()
  })

  test("the full broadcast rules run on the expanded payload", async () => {
    expandContentSetRows.mockResolvedValue([
      { inboxId: "1", templateId: "11", field: "contentSets.0" },
      { inboxId: "1", templateId: "22", field: "contentSets.0" },
    ])

    await expect(
      resolvePublicBroadcastTemplateParams({
        workspaceId: "ws-1",
        request: { ...messengerBase, contentSets: [tet] },
      }),
    ).rejects.toMatchObject({ code: "validation", field: "targets" })
  })
})

describe("the request schema with content set rows", () => {
  const rowsRequest = { ...messengerBase, contentSets: [tet] }

  test("rows alone are a complete request: the rules run on the expanded payload", () => {
    expect(createBroadcastPublicRequest.safeParse(rowsRequest).success).toBe(
      true,
    )
  })

  test("without rows, a request with no flow or template is still refused", () => {
    const result = createBroadcastPublicRequest.safeParse(messengerBase)

    expect(result.error?.issues.map((issue) => issue.path)).toContainEqual([
      "flowId",
    ])
  })

  test("the root and per-target string lists of the unreleased form are gone", () => {
    expect(
      createBroadcastPublicRequest.safeParse({
        ...messengerBase,
        contentSets: ["Tết"],
      }).success,
    ).toBe(false)
    const result = createBroadcastPublicRequest.safeParse({
      ...messengerBase,
      targets: [{ inboxId: "1", templateId: "2", contentSets: ["Tết"] }],
    })

    expect(result.data?.targets?.[0]).not.toHaveProperty("contentSets")
  })

  test("a row is trimmed and normalized, so composed and decomposed Unicode match", () => {
    const result = createBroadcastPublicRequest.safeParse({
      ...messengerBase,
      contentSets: [{ ...tet, setName: ` ${"Te\u0302\u0301t"} ` }],
    })

    expect(result.data?.contentSets?.[0]?.setName).toBe("T\u1ebft")
  })

  test.each([
    ["an empty list", []],
    ["a row with a blank set name", [{ ...tet, setName: "  " }]],
    ["a row without a language", [{ templateName: "promo", setName: "Tết" }]],
    [
      "more than 20 rows",
      Array.from({ length: 21 }, (_, index) => ({
        ...tet,
        setName: `Bộ ${index}`,
      })),
    ],
  ])("%s is refused", (_name, contentSets) => {
    expect(
      createBroadcastPublicRequest.safeParse({ ...messengerBase, contentSets })
        .success,
    ).toBe(false)
  })
})

describe("createBroadcastPublicRequest", () => {
  test("keeps a nested payment request instead of stripping it", () => {
    const templateData = {
      button: [
        {
          sub_type: "payment_request",
          index: 0,
          payment_request: { method: "pix", code: "{{pix_code}}" },
        },
      ],
    }

    const parsed = createBroadcastPublicRequest.safeParse({
      ...base,
      templateId: "1",
      integrationWhatsappId: "2",
      inboxIds: ["3"],
      templateData,
    })

    expect(parsed.success).toBe(true)
    expect(parsed.data?.templateData).toEqual(templateData)
  })

  test("keeps a per-target nested payment request", () => {
    const templateData = {
      button: [
        {
          sub_type: "payment_request",
          index: 1,
          payment_request: { method: "boleto", digitableLine: "0339" },
        },
      ],
    }

    const parsed = createBroadcastPublicRequest.safeParse({
      ...base,
      targets: [{ inboxId: "3", templateId: "1", templateData }],
    })

    expect(parsed.success).toBe(true)
    expect(parsed.data?.targets?.[0]?.templateData).toEqual(templateData)
  })

  test("accepts templateParams", () => {
    expect(
      createBroadcastPublicRequest.safeParse({
        ...base,
        templateId: "1",
        integrationWhatsappId: "2",
        inboxIds: ["3"],
        templateParams: { "body.1": "Ann" },
      }).success,
    ).toBe(true)
  })

  test("refuses templateParams together with templateData", () => {
    const result = createBroadcastPublicRequest.safeParse({
      ...base,
      templateId: "1",
      integrationWhatsappId: "2",
      inboxIds: ["3"],
      templateParams: { "body.1": "Ann" },
      templateData: { body: [{ type: "text", text: "Ann" }] },
    })

    expect(result.success).toBe(false)
    expect(result.error?.issues.map((issue) => issue.path)).toContainEqual([
      "templateParams",
    ])
  })
})
