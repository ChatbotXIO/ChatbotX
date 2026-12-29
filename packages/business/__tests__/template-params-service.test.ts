// @vitest-environment node

import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  findWa: vi.fn(),
  findMessenger: vi.fn(),
  listMessenger: vi.fn(),
  listCandidates: vi.fn(),
}))

vi.mock("../src/whatsapp-message-template/service", () => ({
  whatsappMessageTemplateService: { findByIdForWorkspace: mocks.findWa },
}))
vi.mock("../src/messenger-message-template/service", () => ({
  messengerMessageTemplateService: {
    findByIdForWorkspace: mocks.findMessenger,
    listByIdsForWorkspace: mocks.listMessenger,
    listContentSetCandidates: mocks.listCandidates,
  },
}))

const {
  channelHasContentSet,
  expandContentSetRows,
  resolveTemplateParams,
  resolveTemplateParamsFromContentSet,
} = await import("../src/template-params/service")

const waComponents = [
  { type: "HEADER", format: "IMAGE" },
  { type: "BODY", text: "Hi {{1}}" },
]

beforeEach(() => {
  vi.clearAllMocks()
})

describe("resolveTemplateParams", () => {
  test("builds WhatsApp params for a template of the workspace", async () => {
    mocks.findWa.mockResolvedValue({ components: waComponents })

    const params = await resolveTemplateParams({
      workspaceId: "ws-1",
      channel: "whatsapp",
      templateId: "t-1",
      values: { header: "https://cdn.x.io/a.jpg", "body.1": "Ann" },
      field: "templateParams",
    })

    expect(mocks.findWa).toHaveBeenCalledWith({
      id: "t-1",
      workspaceId: "ws-1",
    })
    expect(params).toEqual({
      header: [{ type: "image", image: { link: "https://cdn.x.io/a.jpg" } }],
      body: [{ type: "text", text: "Ann" }],
    })
  })

  test("a template outside the workspace is a 404", async () => {
    mocks.findWa.mockResolvedValue(undefined)

    await expect(
      resolveTemplateParams({
        workspaceId: "ws-1",
        channel: "whatsapp",
        templateId: "t-x",
        values: {},
        field: "templateParams",
      }),
    ).rejects.toMatchObject({ code: "notFound" })
  })

  test("missing and unknown keys are one 422 that names them", async () => {
    mocks.findWa.mockResolvedValue({ components: waComponents })

    await expect(
      resolveTemplateParams({
        workspaceId: "ws-1",
        channel: "whatsapp",
        templateId: "t-1",
        values: { "body.1": "Ann", "body.9": "x" },
        field: "targets.0.templateParams",
      }),
    ).rejects.toMatchObject({
      code: "validation",
      field: "targets.0.templateParams",
      message:
        "Template parameters do not match the template (missing: header; unknown: body.9)",
    })
  })

  test("a multi-product button asks for templateData", async () => {
    mocks.findWa.mockResolvedValue({
      components: [
        { type: "BUTTONS", buttons: [{ type: "MPM", text: "View" }] },
      ],
    })

    await expect(
      resolveTemplateParams({
        workspaceId: "ws-1",
        channel: "whatsapp",
        templateId: "t-1",
        values: {},
        field: "templateParams",
      }),
    ).rejects.toMatchObject({
      code: "validation",
      message: expect.stringContaining("send templateData for: button.0"),
    })
  })

  describe("payment request buttons", () => {
    const pixComponents = [
      {
        type: "BUTTONS",
        buttons: [
          {
            type: "PAYMENT_REQUEST",
            text: "Copy Pix code",
            payment_setting: { type: "pix_dynamic_code" },
          },
        ],
      },
    ]
    const resolve = (values: Record<string, string>) =>
      resolveTemplateParams({
        workspaceId: "ws-1",
        channel: "whatsapp",
        templateId: "t-1",
        values,
        field: "templateParams",
      })

    test("builds the payment request from flat keys", async () => {
      mocks.findWa.mockResolvedValue({ components: pixComponents })

      await expect(
        resolve({ "button.0": "000201", "button.0.amount": "12.34" }),
      ).resolves.toEqual({
        button: [
          {
            sub_type: "payment_request",
            index: 0,
            payment_request: {
              method: "pix",
              code: "000201",
              amount: "12.34",
            },
          },
        ],
      })
    })

    test("a missing Pix code is a 422 that names the key", async () => {
      mocks.findWa.mockResolvedValue({ components: pixComponents })

      await expect(resolve({})).rejects.toMatchObject({
        code: "validation",
        message: expect.stringContaining("missing: button.0"),
      })
    })

    test("a malformed amount is a 422 that names the key", async () => {
      mocks.findWa.mockResolvedValue({ components: pixComponents })

      await expect(
        resolve({ "button.0": "000201", "button.0.amount": "1.234" }),
      ).rejects.toMatchObject({
        code: "validation",
        message: expect.stringContaining("invalid: button.0.amount"),
      })
    })
  })

  test("builds Messenger params with the template's parameter format", async () => {
    mocks.findMessenger.mockResolvedValue({
      components: [{ type: "BODY", text: "Code {{code}}" }],
      parameterFormat: "NAMED",
    })

    const params = await resolveTemplateParams({
      workspaceId: "ws-1",
      channel: "messenger",
      templateId: "m-1",
      values: { "body.code": "1234" },
      field: "templateParams",
    })

    expect(params).toEqual({ body: [{ text: "1234", parameter_name: "code" }] })
  })

  test("other channels have no templates", async () => {
    await expect(
      resolveTemplateParams({
        workspaceId: "ws-1",
        channel: "telegram",
        templateId: "t-1",
        values: {},
        field: "templateParams",
      }),
    ).rejects.toMatchObject({ code: "validation", field: "channel" })
  })
})

describe("Messenger content sets", () => {
  const tet = {
    name: "Tết",
    isDefault: false,
    params: { "body.1": "Chúc mừng", "body.2": "Tết" },
  }
  const everyday = {
    name: "Hằng ngày",
    isDefault: true,
    params: { "body.1": "{{first_name}}", "body.2": "#42" },
  }
  const messengerTemplate = {
    id: "m-1",
    components: [{ type: "BODY", text: "Hi {{1}}, order {{2}}" }],
    parameterFormat: "POSITIONAL",
    contentSets: [everyday, tet],
  }
  const input = {
    workspaceId: "ws-1",
    channel: "messenger" as const,
    templateId: "m-1",
    field: "templateParams",
  }
  const fromContentSet = (
    entries: { templateId: string; field: string; contentSets?: string[] }[],
    channel: "messenger" | "whatsapp" | "instagram" = "messenger",
  ) =>
    resolveTemplateParamsFromContentSet({
      workspaceId: "ws-1",
      channel,
      entries,
    })

  test("without a set name the default set fills every key", async () => {
    mocks.listMessenger.mockResolvedValue([messengerTemplate])

    await expect(
      fromContentSet([{ templateId: "m-1", field: "templateParams" }]),
    ).resolves.toEqual([
      { body: [{ text: "{{first_name}}" }, { text: "#42" }] },
    ])
  })

  test("the named set wins, ignoring case, and the default fills what it lacks", async () => {
    mocks.listMessenger.mockResolvedValue([
      {
        ...messengerTemplate,
        contentSets: [everyday, { ...tet, params: { "body.2": "Tết" } }],
      },
    ])

    await expect(
      fromContentSet([
        {
          templateId: "m-1",
          field: "templateParams",
          contentSetName: "TẾT",
        },
      ]),
    ).resolves.toEqual([
      { body: [{ text: "{{first_name}}" }, { text: "Tết" }] },
    ])
  })

  test("N targets use one template query", async () => {
    mocks.listMessenger.mockResolvedValue([messengerTemplate])

    const result = await fromContentSet([
      { templateId: "m-1", field: "targets.0.templateParams" },
      {
        templateId: "m-1",
        field: "targets.1.templateParams",
        contentSetName: "Tết",
      },
      { templateId: "m-1", field: "targets.2.templateParams" },
    ])

    expect(result).toHaveLength(3)
    expect(mocks.listMessenger).toHaveBeenCalledTimes(1)
    expect(mocks.listMessenger).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      ids: ["m-1"],
    })
  })

  test("a value the caller sends wins and a set fills the other keys", async () => {
    mocks.findMessenger.mockResolvedValue(messengerTemplate)

    await expect(
      resolveTemplateParams({
        ...input,
        contentSetName: "Tết",
        values: { "body.2": "#7" },
      }),
    ).resolves.toEqual({ body: [{ text: "Chúc mừng" }, { text: "#7" }] })
  })

  test("a blank value falls back to the set", async () => {
    mocks.findMessenger.mockResolvedValue(messengerTemplate)

    await expect(
      resolveTemplateParams({ ...input, values: { "body.1": " " } }),
    ).resolves.toMatchObject({
      body: [{ text: "{{first_name}}" }, { text: "#42" }],
    })
  })

  test("a misspelled key sent blank is still unknown", async () => {
    mocks.findMessenger.mockResolvedValue(messengerTemplate)

    await expect(
      resolveTemplateParams({ ...input, values: { "body.9": "" } }),
    ).rejects.toMatchObject({
      code: "validation",
      message: expect.stringContaining("unknown: body.9"),
    })
  })

  test("a key with neither a value nor a set value is a 422", async () => {
    const partial = {
      ...messengerTemplate,
      contentSets: [
        { name: "Only", isDefault: true, params: { "body.1": "Ann" } },
      ],
    }
    mocks.findMessenger.mockResolvedValue(partial)
    mocks.listMessenger.mockResolvedValue([partial])

    await expect(
      resolveTemplateParams({ ...input, values: {} }),
    ).rejects.toMatchObject({
      code: "validation",
      message: expect.stringContaining("missing: body.2"),
    })
    await expect(
      fromContentSet([{ templateId: "m-1", field: "templateParams" }]),
    ).rejects.toMatchObject({ code: "validation" })
  })

  test("a named set on a template with no sets still answers with the missing keys", async () => {
    mocks.listMessenger.mockResolvedValue([
      { ...messengerTemplate, contentSets: null },
    ])

    await expect(
      fromContentSet([
        {
          templateId: "m-1",
          field: "templateParams",
          contentSetName: "Tết",
        },
      ]),
    ).rejects.toMatchObject({
      code: "validation",
      message: expect.stringContaining("missing: body.1, body.2"),
    })
  })

  test("a named set the template lacks, with sets but no default, is a 422 too", async () => {
    mocks.listMessenger.mockResolvedValue([
      { ...messengerTemplate, contentSets: [{ ...tet }] },
    ])

    await expect(
      fromContentSet([
        {
          templateId: "m-1",
          field: "templateParams",
          contentSetName: "Trung thu",
        },
      ]),
    ).rejects.toMatchObject({ code: "validation" })
  })

  test("content sets are a Messenger capability only", () => {
    expect(channelHasContentSet("messenger")).toBe(true)
    expect(channelHasContentSet("whatsapp")).toBe(false)
    expect(channelHasContentSet("instagram")).toBe(false)
  })

  test("a template without a usable set, or a missing one, is left to the caller", async () => {
    mocks.listMessenger.mockResolvedValue([
      { ...messengerTemplate, contentSets: null },
      { ...messengerTemplate, id: "m-2", contentSets: [{ ...tet }] },
    ])

    await expect(
      fromContentSet([
        { templateId: "m-1", field: "a" },
        { templateId: "m-2", field: "b" },
        { templateId: "gone", field: "c" },
      ]),
    ).resolves.toEqual([undefined, undefined, undefined])
  })

  test("WhatsApp and other channels do no query and are unchanged", async () => {
    await expect(
      fromContentSet([{ templateId: "t-1", field: "a" }], "whatsapp"),
    ).resolves.toEqual([undefined])
    await expect(
      fromContentSet([{ templateId: "t-1", field: "a" }], "instagram"),
    ).resolves.toEqual([undefined])

    expect(mocks.findWa).not.toHaveBeenCalled()
    expect(mocks.listMessenger).not.toHaveBeenCalled()
  })

  test("WhatsApp with explicit empty values still reports its missing keys", async () => {
    mocks.findWa.mockResolvedValue({ components: waComponents })

    await expect(
      resolveTemplateParams({
        ...input,
        channel: "whatsapp",
        templateId: "t-1",
        values: {},
      }),
    ).rejects.toMatchObject({
      message: expect.stringContaining("missing: header, body.1"),
    })
  })
})

describe("expandContentSetRows", () => {
  const tet = { templateName: "promo", language: "vi", setName: "Tết" }
  const trungThu = { templateName: "sale", language: "vi", setName: "Tết" }
  const copy = (inboxId: string, name: string, setNames: string[]) => ({
    inboxId,
    templateId: `${inboxId}-${name}`,
    name,
    language: "vi",
    contentSets: setNames.map((setName) => ({
      name: setName,
      isDefault: false,
      params: { "body.1": setName },
    })),
  })

  beforeEach(() => {
    mocks.listCandidates.mockResolvedValue([
      copy("1", "promo", ["Tết"]),
      copy("1", "sale", ["Tết"]),
      copy("2", "promo", ["Tết"]),
      copy("3", "promo", ["Trung thu"]),
    ])
  })

  test("rows only: every Page a row covers, with the template and set of its last covering row", async () => {
    const targets = await expandContentSetRows({
      workspaceId: "ws-1",
      rows: [tet, trungThu],
    })

    expect(targets).toEqual([
      {
        inboxId: "1",
        templateId: "1-sale",
        contentSetName: "Tết",
        field: "contentSets.1",
      },
      {
        inboxId: "2",
        templateId: "2-promo",
        contentSetName: "Tết",
        field: "contentSets.0",
      },
    ])
  })

  test("reads the candidates once for all rows, scoped to the workspace", async () => {
    await expandContentSetRows({ workspaceId: "ws-1", rows: [tet, trungThu] })

    expect(mocks.listCandidates).toHaveBeenCalledOnce()
    expect(mocks.listCandidates).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      rows: [tet, trungThu],
    })
  })

  test("with targets the membership is exactly the targets, and a row fills a missing templateId", async () => {
    const targets = await expandContentSetRows({
      workspaceId: "ws-1",
      rows: [tet],
      targets: [{ inboxId: "2" }],
    })

    expect(targets).toEqual([
      {
        inboxId: "2",
        templateId: "2-promo",
        contentSetName: "Tết",
        field: "targets.0.templateParams",
      },
    ])
  })

  test("an explicit templateId of the row's template still takes the row's set", async () => {
    const [target] = await expandContentSetRows({
      workspaceId: "ws-1",
      rows: [tet],
      targets: [{ inboxId: "2", templateId: "2-promo" }],
    })

    expect(target?.contentSetName).toBe("Tết")
  })

  test("an explicit templateId that differs from the row's template wins and gets no row values", async () => {
    const [target] = await expandContentSetRows({
      workspaceId: "ws-1",
      rows: [tet],
      targets: [{ inboxId: "2", templateId: "other-template" }],
    })

    expect(target).toEqual({
      inboxId: "2",
      templateId: "other-template",
      contentSetName: undefined,
      field: "targets.0.templateParams",
    })
  })

  test("a target with no templateId and no covering row is a 422 on targets.N.templateId", async () => {
    await expect(
      expandContentSetRows({
        workspaceId: "ws-1",
        rows: [tet],
        targets: [{ inboxId: "2" }, { inboxId: "3" }],
      }),
    ).rejects.toMatchObject({
      code: "validation",
      field: "targets.1.templateId",
    })
  })

  test("a row that covers no Page is a 422 on contentSets.N", async () => {
    await expect(
      expandContentSetRows({
        workspaceId: "ws-1",
        rows: [tet, { ...tet, setName: "Không có" }],
      }),
    ).rejects.toMatchObject({ code: "validation", field: "contentSets.1" })
  })

  test("targets: [] is a 422 and reads nothing", async () => {
    await expect(
      expandContentSetRows({ workspaceId: "ws-1", rows: [tet], targets: [] }),
    ).rejects.toMatchObject({ code: "validation", field: "targets" })
    expect(mocks.listCandidates).not.toHaveBeenCalled()
  })
})
