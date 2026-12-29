// @vitest-environment node
import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  findEditable: vi.fn(),
  findById: vi.fn(),
  syncFromMeta: vi.fn(),
  updatePage: vi.fn(),
  listTemplates: vi.fn(),
  upload: vi.fn(),
  assertPublicUrl: vi.fn(),
  invalidate: vi.fn(),
  markPending: vi.fn(),
  upsertContentSet: vi.fn(),
  deleteContentSet: vi.fn(),
  order: [] as string[],
}))

vi.mock("@chatbotx.io/integration-messenger/apis/upload", () => ({
  resumableUploadImage: (...args: unknown[]) => mocks.upload(...args),
}))
vi.mock("@chatbotx.io/business/mini-app", () => ({
  miniAppService: { findOrFail: vi.fn() },
}))
vi.mock("@chatbotx.io/business", () => ({
  assertPublicUrl: (...args: unknown[]) => mocks.assertPublicUrl(...args),
  buildContext: vi.fn(() => Promise.resolve({})),
  messengerMessageTemplateService: {
    markPending: (...args: unknown[]) => mocks.markPending(...args),
    upsertContentSet: (...args: unknown[]) => mocks.upsertContentSet(...args),
    deleteContentSet: (...args: unknown[]) => mocks.deleteContentSet(...args),
    findEditableForWorkspace: (...args: unknown[]) =>
      mocks.findEditable(...args),
    findByIdForWorkspace: (...args: unknown[]) => mocks.findById(...args),
    syncFromMeta: (...args: unknown[]) => {
      mocks.order.push("sync")
      return mocks.syncFromMeta(...args)
    },
  },
}))
vi.mock("@chatbotx.io/integration-messenger/apis/message-templates", () => ({
  createPageMessageTemplate: vi.fn(),
  updatePageMessageTemplate: (...args: unknown[]) => {
    mocks.order.push("meta")
    return mocks.updatePage(...args)
  },
}))
vi.mock("@chatbotx.io/redis", () => ({
  invalidateCacheByTags: (...args: unknown[]) => {
    mocks.order.push("invalidate")
    return mocks.invalidate(...args)
  },
}))
vi.mock("@/integration", () => ({
  integrations: {
    messenger: {
      runAction: (...args: unknown[]) => mocks.listTemplates(...args),
    },
  },
}))

const { deleteContentSet, saveContentSet, updateMessengerMessageTemplate } =
  await import(
    "@/features/integration-messenger/message-templates/lib/message-template-operations"
  )
const { SdkException } = await import("@chatbotx.io/sdk")
const { validationException } = await import("@chatbotx.io/business/errors")

const STORED_IMAGE = "https://scontent.xx.fbcdn.net/header.jpg"
const integrationMessenger = {
  id: "im-1",
  workspaceId: "ws-1",
  auth: { tokens: { accessToken: "page-token" }, metadata: { pageId: "p1" } },
}
const template = {
  id: "t-1",
  sourceId: "meta-9",
  name: "promo",
  language: "vi",
  status: "APPROVED",
  components: [
    {
      type: "HEADER",
      format: "IMAGE",
      example: { header_handle: [STORED_IMAGE] },
    },
    { type: "BODY", text: "Hi {{1}} {{2}}" },
  ],
  integrationMessenger,
}
const newComponents = [
  { type: "BODY", text: "Hi {{1}}", example: { body_text: [["Ann"]] } },
]
const request = {
  headerType: "none" as const,
  headerText: "",
  headerVariables: [],
  body: "Hi {{1}}",
  bodyVariables: [{ key: "{{1}}", example: "Ann" }],
  buttons: [],
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.order.length = 0
  mocks.findEditable.mockResolvedValue(template)
  mocks.findById.mockResolvedValue({ ...template, status: "PENDING" })
  mocks.syncFromMeta.mockResolvedValue(undefined)
  mocks.updatePage.mockResolvedValue({ success: true })
  mocks.assertPublicUrl.mockResolvedValue(undefined)
  mocks.upload.mockResolvedValue("new-handle")
  mocks.listTemplates.mockResolvedValue({
    data: [
      {
        id: "meta-9",
        name: "promo",
        language: "vi",
        components: newComponents,
      },
      { id: "other", name: "promo", language: "en", components: [] },
    ],
  })
})

describe("updateMessengerMessageTemplate", () => {
  test("sends the new components to the template's Meta id, then syncs only that template, then drops the cache", async () => {
    const result = await updateMessengerMessageTemplate({
      workspaceId: "ws-1",
      id: "t-1",
      request,
    })

    expect(mocks.findEditable).toHaveBeenCalledWith({
      id: "t-1",
      workspaceId: "ws-1",
    })
    expect(mocks.updatePage).toHaveBeenCalledWith(
      integrationMessenger.auth,
      "meta-9",
      {
        components: [
          { type: "BODY", text: "Hi {{1}}", example: { body_text: [["Ann"]] } },
        ],
      },
    )
    // The partial sync writes components, signature and prunes the sets (see the
    // syncFromMeta tests in packages/business): only this template is passed.
    expect(mocks.listTemplates).toHaveBeenCalledWith(
      "listMessageTemplates",
      expect.objectContaining({ input: { name: "promo" } }),
    )
    expect(mocks.syncFromMeta).toHaveBeenCalledWith({
      integrationMessengerId: "im-1",
      isPartialSync: true,
      templates: [
        {
          id: "meta-9",
          name: "promo",
          language: "vi",
          components: newComponents,
        },
      ],
    })
    expect(mocks.order).toEqual(["meta", "sync", "invalidate"])
    expect(mocks.invalidate).toHaveBeenCalledWith([
      "workspaces:ws-1#messenger#messageTemplates",
    ])
    expect(result).toEqual({
      id: "meta-9",
      templateId: "t-1",
      status: "PENDING",
    })
  })

  test.each([
    [
      "the scoped sync throws",
      () => mocks.syncFromMeta.mockRejectedValue(new Error("rate limited")),
    ],
    [
      "Meta's list omits the template",
      () =>
        mocks.listTemplates.mockResolvedValue({
          data: [
            { id: "other", name: "promo", language: "en", components: [] },
          ],
        }),
    ],
  ])("when %s after Meta applied the edit, the row is marked PENDING, the cache dropped and no error thrown", async (_name, arrange) => {
    arrange()

    const result = await updateMessengerMessageTemplate({
      workspaceId: "ws-1",
      id: "t-1",
      request,
    })

    expect(result).toEqual({
      id: "meta-9",
      templateId: "t-1",
      status: "PENDING",
    })
    expect(mocks.markPending).toHaveBeenCalledWith({
      id: "t-1",
      workspaceId: "ws-1",
    })
    expect(mocks.invalidate).toHaveBeenCalledWith([
      "workspaces:ws-1#messenger#messageTemplates",
    ])
  })

  test("a synced template is not marked PENDING", async () => {
    await updateMessengerMessageTemplate({
      workspaceId: "ws-1",
      id: "t-1",
      request,
    })

    expect(mocks.markPending).not.toHaveBeenCalled()
  })

  test("a template that cannot be edited is refused before anything reaches Meta", async () => {
    mocks.findEditable.mockRejectedValue(new Error("not editable"))

    await expect(
      updateMessengerMessageTemplate({
        workspaceId: "ws-1",
        id: "t-1",
        request,
      }),
    ).rejects.toThrow("not editable")
    expect(mocks.updatePage).not.toHaveBeenCalled()
    expect(mocks.syncFromMeta).not.toHaveBeenCalled()
    expect(mocks.invalidate).not.toHaveBeenCalled()
  })

  test.each([
    ["a footer", { type: "FOOTER", text: "bye" }],
    ["a video header", { type: "HEADER", format: "VIDEO" }],
    [
      "a quick reply button",
      { type: "BUTTONS", buttons: [{ type: "QUICK_REPLY", text: "q" }] },
    ],
  ])("%s the form cannot carry is a 422 before anything reaches Meta", async (_name, component) => {
    mocks.findEditable.mockResolvedValue({
      ...template,
      components: [{ type: "BODY", text: "Hi {{1}}" }, component],
    })

    await expect(
      updateMessengerMessageTemplate({
        workspaceId: "ws-1",
        id: "t-1",
        request,
      }),
    ).rejects.toMatchObject({ httpStatusCode: 422, field: "components" })
    expect(mocks.updatePage).not.toHaveBeenCalled()
    expect(mocks.syncFromMeta).not.toHaveBeenCalled()
  })

  test("a Meta error is passed on as it is, with no sync and no cache drop", async () => {
    mocks.updatePage.mockRejectedValue(new SdkException("Invalid parameter"))

    await expect(
      updateMessengerMessageTemplate({
        workspaceId: "ws-1",
        id: "t-1",
        request,
      }),
    ).rejects.toMatchObject({ message: "Invalid parameter" })
    expect(mocks.syncFromMeta).not.toHaveBeenCalled()
    expect(mocks.markPending).not.toHaveBeenCalled()
    expect(mocks.invalidate).not.toHaveBeenCalled()
  })

  describe("the header image", () => {
    const FRESH_IMAGE = "https://scontent.xx.fbcdn.net/fresh.jpg"
    const withImage = (headerImageUrl: string) => ({
      ...request,
      headerType: "text_and_image" as const,
      headerText: "Header",
      headerImageUrl,
    })
    const freshTemplate = {
      ...template,
      components: [
        {
          type: "HEADER",
          format: "IMAGE",
          example: { header_handle: [FRESH_IMAGE] },
        },
        { type: "BODY", text: "Hi {{1}} {{2}}" },
      ],
    }

    test("keeping the stored image refreshes the template from Meta first and uploads the fresh link with the Page token", async () => {
      mocks.findEditable
        .mockResolvedValueOnce(template)
        .mockResolvedValueOnce(freshTemplate)

      await updateMessengerMessageTemplate({
        workspaceId: "ws-1",
        id: "t-1",
        request: withImage(STORED_IMAGE),
      })

      expect(mocks.order.slice(0, 2)).toEqual(["sync", "meta"])
      expect(mocks.syncFromMeta).toHaveBeenCalledWith(
        expect.objectContaining({ isPartialSync: true }),
      )
      expect(mocks.assertPublicUrl).toHaveBeenCalledWith(
        FRESH_IMAGE,
        expect.any(String),
      )
      expect(mocks.upload).toHaveBeenCalledWith(
        integrationMessenger.auth,
        FRESH_IMAGE,
        { authenticatedDownload: true },
      )
      expect(mocks.updatePage.mock.calls[0]?.[2].components[0]).toMatchObject({
        type: "HEADER",
        example: { header_handle: ["new-handle"] },
      })
    })

    test("a caller's own URL is fetched without the token and without a refresh", async () => {
      await updateMessengerMessageTemplate({
        workspaceId: "ws-1",
        id: "t-1",
        request: withImage("https://example.com/new.jpg"),
      })

      expect(mocks.order[0]).toBe("meta")
      expect(mocks.upload).toHaveBeenCalledWith(
        integrationMessenger.auth,
        "https://example.com/new.jpg",
        { authenticatedDownload: false },
      )
    })

    test("a failed refresh asks for the image again with a 422 and sends nothing to Meta", async () => {
      mocks.listTemplates.mockRejectedValue(new Error("Meta is down"))

      await expect(
        updateMessengerMessageTemplate({
          workspaceId: "ws-1",
          id: "t-1",
          request: withImage(STORED_IMAGE),
        }),
      ).rejects.toMatchObject({
        httpStatusCode: 422,
        field: "headerImageUrl",
      })
      expect(mocks.upload).not.toHaveBeenCalled()
      expect(mocks.updatePage).not.toHaveBeenCalled()
    })

    test("a template that Meta now lists as pending is refused with a 422 and nothing reaches Meta", async () => {
      mocks.findEditable
        .mockResolvedValueOnce(template)
        .mockRejectedValueOnce(
          validationException(
            "status",
            "A template that is PENDING cannot be edited",
          ),
        )

      await expect(
        updateMessengerMessageTemplate({
          workspaceId: "ws-1",
          id: "t-1",
          request: withImage(STORED_IMAGE),
        }),
      ).rejects.toMatchObject({ httpStatusCode: 422, field: "status" })
      expect(mocks.upload).not.toHaveBeenCalled()
      expect(mocks.updatePage).not.toHaveBeenCalled()
    })

    test("a refresh that lists no image gives the same 422", async () => {
      mocks.findEditable
        .mockResolvedValueOnce(template)
        .mockResolvedValueOnce({ ...template, components: [] })

      await expect(
        updateMessengerMessageTemplate({
          workspaceId: "ws-1",
          id: "t-1",
          request: withImage(STORED_IMAGE),
        }),
      ).rejects.toMatchObject({ httpStatusCode: 422 })
      expect(mocks.updatePage).not.toHaveBeenCalled()
    })
  })
})

describe("content set operations", () => {
  test.each([
    ["saveContentSet", saveContentSet, () => mocks.upsertContentSet],
    ["deleteContentSet", deleteContentSet, () => mocks.deleteContentSet],
  ])("%s writes through the service, then drops the workspace's cached lists", async (_name, operation, service) => {
    service().mockResolvedValue({ updated: 1, unchanged: 0 })
    const props = { workspaceId: "ws-1", id: "t-1", name: "Tết", params: {} }

    const result = await operation(props)

    expect(result).toEqual({ updated: 1, unchanged: 0 })
    expect(service()).toHaveBeenCalledWith(props)
    expect(mocks.invalidate).toHaveBeenCalledTimes(1)
  })

  test("a write that fails drops no cache", async () => {
    mocks.upsertContentSet.mockRejectedValue(new Error("422"))

    await expect(
      saveContentSet({
        workspaceId: "ws-1",
        id: "t-1",
        name: "Tết",
        params: {},
      }),
    ).rejects.toThrow("422")
    expect(mocks.invalidate).not.toHaveBeenCalled()
  })
})
