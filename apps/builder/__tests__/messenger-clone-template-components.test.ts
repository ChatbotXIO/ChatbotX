// @vitest-environment node
import { beforeEach, describe, expect, test, vi } from "vitest"

const resumableUploadImage = vi.fn(async () => "new-handle")
const createPageMessageTemplate = vi.fn()
const syncTemplates = vi.fn()
const findByIdForWorkspace = vi.fn()
const listCloneTargetsForUser = vi.fn()
const assertPublicUrl = vi.fn((..._args: unknown[]) => Promise.resolve())
const findByIdForIntegration = vi.fn()
const findIdBySourceId = vi.fn()
const copyContentSets = vi.fn()

// Captures the handler the safe-action chain wraps so the action's
// authorization can be exercised directly.
let cloneHandler: ((props: unknown) => Promise<unknown>) | null = null

vi.mock("@chatbotx.io/integration-messenger/apis/upload", () => ({
  resumableUploadImage,
}))

// Clone never carries a MINI_APP button, so the Mini App ownership check is
// never reached; mocked only to keep its DB-backed module out of the import.
vi.mock("@chatbotx.io/business/mini-app", () => ({
  miniAppService: { findOrFail: vi.fn() },
}))
vi.mock("@chatbotx.io/business", () => ({
  assertPublicUrl: (...args: unknown[]) => assertPublicUrl(...args),
  buildContext: vi.fn(),
  messengerIntegrationService: {
    findByIdForWorkspace: (...args: unknown[]) => findByIdForWorkspace(...args),
    listCloneTargetsForUser: (...args: unknown[]) =>
      listCloneTargetsForUser(...args),
  },
  messengerMessageTemplateService: {
    findByIdForIntegration: (...args: unknown[]) =>
      findByIdForIntegration(...args),
    findIdBySourceId: (...args: unknown[]) => findIdBySourceId(...args),
    copyContentSets: (...args: unknown[]) => copyContentSets(...args),
    syncFromMeta: vi.fn(),
  },
}))

vi.mock("@chatbotx.io/integration-messenger/apis/message-templates", () => ({
  createPageMessageTemplate: (...args: unknown[]) =>
    createPageMessageTemplate(...args),
}))

vi.mock("@chatbotx.io/redis", () => ({
  invalidateCacheByTags: vi.fn(),
}))

vi.mock("@/integration", () => ({
  integrations: {
    messenger: {
      runAction: vi.fn(() => {
        syncTemplates()
        return Promise.resolve({ data: [] })
      }),
    },
  },
}))

vi.mock("@/lib/safe-action", () => ({
  workspaceActionClient: {
    bindArgsSchemas: () => ({
      schema: () => ({
        action: (handler: (props: unknown) => Promise<unknown>) => {
          cloneHandler = handler
          return handler
        },
      }),
    }),
  },
}))

const { prepareComponentsForClone, createMessengerMessageTemplate } =
  await import(
    "@/features/integration-messenger/message-templates/lib/message-template-operations"
  )
await import(
  "@/features/integration-messenger/message-templates/actions/clone-message-templates"
)

describe("prepareComponentsForClone", () => {
  beforeEach(() => {
    resumableUploadImage.mockClear()
    assertPublicUrl.mockReset().mockResolvedValue(undefined)
  })

  test("refuses a stored image URL that resolves to a non-public address, without fetching it", async () => {
    assertPublicUrl.mockRejectedValue(new Error("[ssrf-guard] not allowed"))
    const components = [
      {
        type: "HEADER",
        format: "IMAGE",
        example: { header_handle: ["http://169.254.169.254/latest/meta"] },
      },
    ]

    await expect(
      prepareComponentsForClone(components, {} as never),
    ).rejects.toMatchObject({
      name: "ChatbotXException",
      message: expect.stringContaining("ssrf-guard"),
    })
    expect(assertPublicUrl).toHaveBeenCalledWith(
      "http://169.254.169.254/latest/meta",
      "Template header image URL",
    )
    expect(resumableUploadImage).not.toHaveBeenCalled()
  })

  test("rejects opaque Meta image handles", async () => {
    const components = [
      {
        type: "HEADER",
        format: "IMAGE",
        example: {
          header_handle: ["4:opaque-meta-handle"],
        },
      },
    ]

    await expect(
      prepareComponentsForClone(components, {} as never),
    ).rejects.toThrow("Image header cannot be cloned")
    expect(resumableUploadImage).not.toHaveBeenCalled()
  })

  test("re-uploads stored public image URLs without bearer auth", async () => {
    const components = [
      {
        type: "HEADER",
        format: "IMAGE",
        example: {
          header_handle: ["https://storage.test/header.jpg"],
        },
      },
    ]

    const result = await prepareComponentsForClone(components, {} as never)

    expect(resumableUploadImage).toHaveBeenCalledWith(
      {},
      "https://storage.test/header.jpg",
      { authenticatedDownload: false },
    )
    expect(result[0].example.header_handle).toEqual(["new-handle"])
  })

  test("re-uploads Meta image URLs with bearer auth", async () => {
    const components = [
      {
        type: "HEADER",
        format: "IMAGE",
        example: {
          header_handle: ["https://lookaside.facebook.com/header.jpg"],
        },
      },
    ]

    const result = await prepareComponentsForClone(components, {} as never)

    expect(resumableUploadImage).toHaveBeenCalledWith(
      {},
      "https://lookaside.facebook.com/header.jpg",
      { authenticatedDownload: true },
    )
    expect(result[0].example.header_handle).toEqual(["new-handle"])
  })

  test("re-uploads legacy opaque Meta handles from stored public image URL", async () => {
    const components = [
      {
        type: "HEADER",
        format: "IMAGE",
        example: {
          header_handle: ["4:opaque-meta-handle"],
          header_image_url: "https://storage.test/header.jpg",
        },
      },
    ]

    const result = await prepareComponentsForClone(components, {} as never)

    expect(resumableUploadImage).toHaveBeenCalledWith(
      {},
      "https://storage.test/header.jpg",
      { authenticatedDownload: false },
    )
    expect(result[0].example).toEqual({
      header_handle: ["new-handle"],
    })
  })
})

type CloneResult = {
  succeeded: { channel: string }[]
  failed: { channel: string; error: string }[]
}

const sourceTemplate = {
  id: "tpl-src",
  integrationMessengerId: "im-source",
  name: "promo",
  language: "vi",
  category: "MARKETING",
  parameterFormat: "POSITIONAL",
  components: [{ type: "BODY", text: "Hi" }],
}
const target = (id: string, workspaceId = "ws-other") => ({
  id,
  name: `Page ${id}`,
  workspaceId,
  pageId: `page-${id}`,
  auth: { accessToken: "token" },
})

const run = (targetIntegrationMessengerIds: string[]) => {
  if (!cloneHandler) {
    throw new Error("clone action handler was not captured")
  }
  return cloneHandler({
    bindArgsParsedInputs: ["ws-source", "im-source", "tpl-src"],
    parsedInput: { targetIntegrationMessengerIds },
    ctx: { user: { id: "user-1" } },
  }) as Promise<CloneResult>
}

describe("cloneMessengerMessageTemplateAction authorization", () => {
  beforeEach(() => {
    findByIdForIntegration.mockReset().mockResolvedValue(sourceTemplate)
    findByIdForWorkspace
      .mockReset()
      .mockResolvedValue({ id: "im-source", pageId: "page-source" })
    listCloneTargetsForUser.mockReset()
    createPageMessageTemplate.mockReset().mockResolvedValue({
      id: "meta-new",
      status: "APPROVED",
    })
    syncTemplates.mockReset().mockResolvedValue(undefined)
    resumableUploadImage.mockClear()
  })

  test("clones onto the requested pages the user administers, read uncached", async () => {
    listCloneTargetsForUser.mockResolvedValue([
      target("im-admin"),
      target("im-owner", "ws-owner"),
    ])

    const result = await run(["im-admin", "im-owner"])

    expect(listCloneTargetsForUser).toHaveBeenCalledWith({
      userId: "user-1",
      excludePageId: "page-source",
      authoritative: true,
    })
    expect(createPageMessageTemplate).toHaveBeenCalledTimes(2)
    expect(result.succeeded).toEqual([
      { channel: "Page im-admin" },
      { channel: "Page im-owner" },
    ])
    expect(result.failed).toEqual([])
  })

  test("copies the whole collection of content sets onto each synced clone in one call", async () => {
    findByIdForIntegration.mockResolvedValue({
      ...sourceTemplate,
      contentSets: [
        { name: "Tết", isDefault: true, params: { "body.1": "Ann" } },
        { name: "Khác", isDefault: false, params: { "body.1": "Bo" } },
      ],
    })
    findIdBySourceId.mockReset().mockResolvedValue("tpl-clone")
    copyContentSets.mockReset()
    listCloneTargetsForUser.mockResolvedValue([target("im-a", "ws-source")])

    await run(["im-a"])

    expect(findIdBySourceId).toHaveBeenCalledWith({
      integrationMessengerId: "im-a",
      sourceId: "meta-new",
    })
    expect(copyContentSets).toHaveBeenCalledTimes(1)
    expect(copyContentSets).toHaveBeenCalledWith({
      workspaceId: "ws-source",
      id: "tpl-clone",
      sets: [
        { name: "Tết", isDefault: true, params: { "body.1": "Ann" } },
        { name: "Khác", isDefault: false, params: { "body.1": "Bo" } },
      ],
    })
  })

  test("does not copy content sets to a Page of another workspace", async () => {
    findByIdForIntegration.mockResolvedValue({
      ...sourceTemplate,
      contentSets: [
        {
          name: "Tết",
          isDefault: true,
          params: { "body.1": "{{custom_field}}" },
        },
      ],
    })
    findIdBySourceId.mockReset().mockResolvedValue("tpl-clone")
    copyContentSets.mockReset()
    listCloneTargetsForUser.mockResolvedValue([target("im-other", "ws-other")])

    const result = await run(["im-other"])

    expect(copyContentSets).not.toHaveBeenCalled()
    expect(result.succeeded).toEqual([{ channel: "Page im-other" }])
  })

  test("a failure while copying sets keeps the clone in succeeded", async () => {
    findByIdForIntegration.mockResolvedValue({
      ...sourceTemplate,
      contentSets: [
        { name: "Tết", isDefault: true, params: { "body.1": "Ann" } },
      ],
    })
    findIdBySourceId.mockReset().mockResolvedValue("tpl-clone")
    copyContentSets.mockReset().mockRejectedValue(new Error("db down"))
    listCloneTargetsForUser.mockResolvedValue([target("im-a", "ws-source")])

    const result = await run(["im-a"])

    expect(result.succeeded).toEqual([{ channel: "Page im-a" }])
    expect(result.failed).toEqual([])
  })

  test("a clone Meta has not listed yet gets no sets and does not fail", async () => {
    findByIdForIntegration.mockResolvedValue({
      ...sourceTemplate,
      contentSets: [
        { name: "Tết", isDefault: true, params: { "body.1": "Ann" } },
      ],
    })
    findIdBySourceId.mockReset().mockResolvedValue(null)
    copyContentSets.mockReset()
    listCloneTargetsForUser.mockResolvedValue([target("im-a", "ws-source")])

    const result = await run(["im-a"])

    expect(copyContentSets).not.toHaveBeenCalled()
    expect(result.succeeded).toEqual([{ channel: "Page im-a" }])
  })

  test("drops requested pages outside the user's admin workspaces", async () => {
    listCloneTargetsForUser.mockResolvedValue([target("im-admin")])

    const result = await run(["im-admin", "im-foreign"])

    expect(createPageMessageTemplate).toHaveBeenCalledTimes(1)
    expect(result.succeeded).toEqual([{ channel: "Page im-admin" }])
  })

  test("fails when none of the requested pages is authorized", async () => {
    listCloneTargetsForUser.mockResolvedValue([target("im-admin")])

    await expect(run(["im-foreign"])).rejects.toThrow(
      "No authorized target channels found",
    )
    expect(createPageMessageTemplate).not.toHaveBeenCalled()
  })

  test("reports a page whose Meta create fails without blocking the others", async () => {
    listCloneTargetsForUser.mockResolvedValue([target("im-a"), target("im-b")])
    createPageMessageTemplate
      .mockRejectedValueOnce(new Error("rate limited"))
      .mockResolvedValueOnce({ id: "meta-b", status: "APPROVED" })

    const result = await run(["im-a", "im-b"])

    // A plain Error's message is not shown: only Meta's and validation text.
    expect(result.failed).toEqual([
      { channel: "Page im-a", error: "Could not clone the template" },
    ])
    expect(result.succeeded).toEqual([{ channel: "Page im-b" }])
  })

  test("a database failure after Meta approved never leaks its SQL", async () => {
    listCloneTargetsForUser.mockResolvedValue([target("im-a")])
    createPageMessageTemplate.mockResolvedValue({
      id: "meta-a",
      status: "APPROVED",
    })
    const { integrations } = await import("@/integration")
    vi.mocked(integrations.messenger.runAction).mockRejectedValueOnce(
      new Error(
        'Failed query: insert into "MessengerMessageTemplate" ("name") values ($1)\nparams: secret',
      ),
    )

    const result = await run(["im-a"])

    expect(JSON.stringify(result.failed)).not.toContain("insert into")
    expect(JSON.stringify(result.failed)).not.toContain("secret")
  })
})

describe("createMessengerMessageTemplate header image", () => {
  test("a caller-supplied image URL on a non-public address is refused before anything is uploaded or created", async () => {
    assertPublicUrl.mockReset().mockRejectedValue(new Error("[ssrf-guard] no"))
    createPageMessageTemplate.mockReset()
    resumableUploadImage.mockClear()

    await expect(
      createMessengerMessageTemplate({
        workspaceId: "ws-1",
        integrationMessenger: { auth: {} } as never,
        request: {
          name: "promo",
          language: "vi",
          headerType: "text_and_image",
          headerText: "Hi",
          headerVariables: [],
          headerImageUrl: "http://169.254.169.254/x.png",
          body: "Body",
          bodyVariables: [],
          buttons: [],
        },
      }),
    ).rejects.toThrow("ssrf-guard")
    expect(resumableUploadImage).not.toHaveBeenCalled()
    expect(createPageMessageTemplate).not.toHaveBeenCalled()
  })

  test("a header image that is not an image is a 4xx with the reason, not a plain Error", async () => {
    assertPublicUrl.mockReset().mockResolvedValue(undefined)
    createPageMessageTemplate.mockReset()
    resumableUploadImage
      .mockClear()
      .mockRejectedValueOnce(
        new Error(
          'Header image must be an image file, got "text/html" instead',
        ),
      )

    await expect(
      createMessengerMessageTemplate({
        workspaceId: "ws-1",
        integrationMessenger: { auth: {} } as never,
        request: {
          name: "promo",
          language: "vi",
          headerType: "text_and_image",
          headerText: "Hi",
          headerVariables: [],
          headerImageUrl: "https://cdn.example.com/x.png",
          body: "Body",
          bodyVariables: [],
          buttons: [],
        },
      }),
    ).rejects.toMatchObject({
      name: "ChatbotXException",
      message: expect.stringContaining("must be an image file"),
    })
    expect(createPageMessageTemplate).not.toHaveBeenCalled()
  })
})

describe("createMessengerMessageTemplate local template id", () => {
  const request = {
    name: "promo",
    language: "vi",
    headerType: "none" as const,
    headerText: "",
    headerVariables: [],
    body: "Body",
    bodyVariables: [],
    buttons: [],
  }

  beforeEach(() => {
    createPageMessageTemplate
      .mockReset()
      .mockResolvedValue({ id: "meta-1", status: "APPROVED" })
    findIdBySourceId.mockReset()
  })

  test("returns the id of the mirrored copy, looked up by page and Meta id", async () => {
    findIdBySourceId.mockResolvedValue("local-1")

    const created = await createMessengerMessageTemplate({
      workspaceId: "ws-1",
      integrationMessenger: { id: "im-1", auth: {} } as never,
      request,
    })

    expect(findIdBySourceId).toHaveBeenCalledWith({
      integrationMessengerId: "im-1",
      sourceId: "meta-1",
    })
    expect(created).toMatchObject({ id: "meta-1", templateId: "local-1" })
  })

  test("returns null when Meta did not list the new template yet", async () => {
    findIdBySourceId.mockResolvedValue(null)

    const created = await createMessengerMessageTemplate({
      workspaceId: "ws-1",
      integrationMessenger: { id: "im-1", auth: {} } as never,
      request,
    })

    expect(created.templateId).toBeNull()
  })
})
