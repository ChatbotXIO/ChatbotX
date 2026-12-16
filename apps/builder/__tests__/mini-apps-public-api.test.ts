// @vitest-environment node

import { beforeEach, describe, expect, test, vi } from "vitest"

const {
  findWorkspaceByTokenHash,
  isWorkspaceScheduledForDeletion,
  getAccessState,
  isAtLimit,
  assertApiNotRateLimited,
} = vi.hoisted(() => ({
  findWorkspaceByTokenHash: vi.fn(),
  isWorkspaceScheduledForDeletion: vi.fn().mockReturnValue(false),
  getAccessState: vi.fn().mockResolvedValue({ blocked: false }),
  isAtLimit: vi.fn().mockResolvedValue(false),
  assertApiNotRateLimited: vi.fn().mockResolvedValue(undefined),
}))

vi.mock("@chatbotx.io/business", () => ({
  isBillingEnabled: async () => true,
  workspaceApiTokenService: { findWorkspaceByTokenHash },
  isWorkspaceScheduledForDeletion,
  userQuotaService: { getAccessState },
  quotaEnforcementService: { isAtLimit },
}))

const miniAppService = {
  validate: vi.fn(),
  list: vi.fn(),
  findOrFail: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  duplicate: vi.fn(),
  deleteMany: vi.fn(),
}
const miniAppSubmissionService = { list: vi.fn() }

vi.mock("@chatbotx.io/business/mini-app", async () => {
  const { fromFlowJson, validateMiniApp } = await vi.importActual<
    typeof import("@chatbotx.io/mini-app")
  >("@chatbotx.io/mini-app")
  miniAppService.validate.mockImplementation(validateMiniApp)
  return {
    miniAppService,
    miniAppSubmissionService,
    importMiniAppFlowJson: fromFlowJson,
  }
})

const publishMiniAppToWhatsapp = vi.fn()
const publishMiniAppWhatsappDraft = vi.fn()
const getMiniAppWhatsappPreview = vi.fn()
const deleteMiniAppWhatsappDraft = vi.fn()
vi.mock("@/features/mini-apps/lib/whatsapp-publication", () => ({
  publishMiniAppToWhatsapp,
  publishMiniAppWhatsappDraft,
  getMiniAppWhatsappPreview,
  deleteMiniAppWhatsappDraft,
}))
const createTranslatedStarterDefinition = vi.fn()
vi.mock("@/features/mini-apps/lib/starter-definition", () => ({
  createTranslatedStarterDefinition,
}))
const deleteMiniApps = vi
  .fn()
  .mockResolvedValue({ deletedCount: 1, whatsappFlows: [] })
vi.mock("@/features/mini-apps/lib/delete-mini-apps", () => ({
  deleteMiniApps,
}))
vi.mock("@/features/mini-apps/lib/public-url", () => ({
  buildMiniAppShortUrl: (id: string) => `url:${id}`,
  buildMiniAppPublicUrl: (id: string) => `full:${id}`,
}))
vi.mock("@/lib/log", () => ({ logger: { warn: vi.fn(), error: vi.fn() } }))
vi.mock("@/lib/rate-limit/api-rate-limit", () => ({ assertApiNotRateLimited }))
vi.mock("@/lib/rate-limit/guest-rate-limit", () => ({
  getGuestClientIp: () => "203.0.113.9",
}))
vi.mock("@/env", () => ({ isCloud: () => true }))
vi.mock("@/middlewares/auth", () => ({ authMiddleware: vi.fn() }))

const { call } = await import("@orpc/server")
const { miniAppsPublicRouter } = await import(
  "../src/features/mini-apps/api/public"
)

const flowJson = {
  version: "7.3",
  screens: [
    {
      id: "WELCOME",
      title: "Welcome",
      terminal: true,
      layout: {
        type: "SingleColumnLayout",
        children: [
          { type: "TextInput", name: "full_name", label: "Full name" },
          {
            type: "Footer",
            label: "Done",
            "on-click-action": { name: "complete", payload: {} },
          },
        ],
      },
    },
  ],
}

const authResult = (
  scopes: string[] | null,
  permission: "full" | "read_only" = "full",
) => ({
  workspace: { id: "ws-1", ownerId: "owner-1" },
  apiToken: { id: "token-1", permission, scopes },
})

const invoke = (procedure: unknown, input: unknown = {}) =>
  call(procedure as Parameters<typeof call>[0], input, {
    context: {
      headers: new Headers({ Authorization: "Bearer cbx_ws_fixture" }),
    },
  })

const storedMiniApp = (definition: unknown) => ({
  id: "10",
  workspaceId: "ws-1",
  name: "Survey",
  enabled: true,
  submissionsCount: 0,
  definition,
  flowJson,
  createdAt: new Date(),
  updatedAt: new Date(),
  publications: [],
})

beforeEach(async () => {
  vi.clearAllMocks()
  const { validateMiniApp } = await vi.importActual<
    typeof import("@chatbotx.io/mini-app")
  >("@chatbotx.io/mini-app")
  miniAppService.validate.mockImplementation(validateMiniApp)
  isWorkspaceScheduledForDeletion.mockReturnValue(false)
  getAccessState.mockResolvedValue({ blocked: false })
  isAtLimit.mockResolvedValue(false)
  assertApiNotRateLimited.mockResolvedValue(undefined)
})

describe("Mini Apps public API", () => {
  test("a token without the mini-apps scope is denied", async () => {
    findWorkspaceByTokenHash.mockResolvedValue(authResult(["contacts"]))
    await expect(invoke(miniAppsPublicRouter.list)).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: "Token is not authorized for the 'mini-apps' scope",
    })
    expect(miniAppService.list).not.toHaveBeenCalled()
  })

  test("list maps the name filter and scopes to the token's workspace", async () => {
    findWorkspaceByTokenHash.mockResolvedValue(authResult(["mini-apps"]))
    miniAppService.list.mockResolvedValue({
      data: [storedMiniApp({ screens: [] })],
      pageCount: 1,
    })
    const result = await invoke(miniAppsPublicRouter.list, { name: "Sur" })
    expect(miniAppService.list).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: "ws-1", keyword: "Sur" }),
    )
    expect(result).toMatchObject({
      data: [{ id: "10", publicUrl: "url:10" }],
      pageCount: 1,
    })
  })

  test("create passes the Flow JSON to the service and returns validation", async () => {
    findWorkspaceByTokenHash.mockResolvedValue(authResult(null))
    const { fromFlowJson } = await vi.importActual<
      typeof import("@chatbotx.io/mini-app")
    >("@chatbotx.io/mini-app")
    miniAppService.create.mockImplementation(
      async (input: { flowJson: never }) =>
        storedMiniApp(fromFlowJson(input.flowJson)),
    )
    const result = (await invoke(miniAppsPublicRouter.create, {
      name: "Survey",
      flowJson,
      customFieldMappings: { full_name: "77" },
    })) as {
      validation: { valid: boolean }
    }
    expect(miniAppService.create).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      name: "Survey",
      flowJson,
      customFieldMappings: { full_name: "77" },
    })
    expect(result.validation.valid).toBe(true)
  })

  test("create without Flow JSON starts from the builder's starter screen", async () => {
    findWorkspaceByTokenHash.mockResolvedValue(authResult(null))
    const { createStarterDefinition } = await vi.importActual<
      typeof import("@chatbotx.io/mini-app")
    >("@chatbotx.io/mini-app")
    const starter = createStarterDefinition("New screen")
    createTranslatedStarterDefinition.mockResolvedValue(starter)
    miniAppService.create.mockImplementation(
      async (input: { definition: unknown }) => storedMiniApp(input.definition),
    )

    await invoke(miniAppsPublicRouter.create, { name: "Survey" })

    const [createInput] = miniAppService.create.mock.calls[0] as [
      { name: string; definition: unknown },
    ]
    expect(createTranslatedStarterDefinition).toHaveBeenCalledTimes(1)
    expect(createInput.name).toBe("Survey")
    expect(createInput.definition).toEqual(starter)
  })

  test("validate reports issues with Flow JSON paths", async () => {
    findWorkspaceByTokenHash.mockResolvedValue(authResult(["mini-apps"]))
    const broken = structuredClone(flowJson)
    const input = broken.screens[0]?.layout.children[0] as Record<
      string,
      unknown
    >
    input.label = "This label is far too long for Meta"
    const result = (await invoke(miniAppsPublicRouter.validate, {
      flowJson: broken,
    })) as {
      valid: boolean
      issues: { code: string; path?: string }[]
    }
    expect(result.valid).toBe(false)
    expect(result.issues[0]).toMatchObject({
      code: "property_too_long",
      path: "screens[0].layout.children[0]",
    })
  })

  test("a read_only token cannot create or publish", async () => {
    findWorkspaceByTokenHash.mockResolvedValue(authResult(null, "read_only"))
    await expect(
      invoke(miniAppsPublicRouter.create, { name: "x", flowJson }),
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
    })
    await expect(
      invoke(miniAppsPublicRouter.publishWhatsapp, {
        id: "10",
        integrationWhatsappId: "5",
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" })
    expect(miniAppService.create).not.toHaveBeenCalled()
    expect(publishMiniAppToWhatsapp).not.toHaveBeenCalled()
  })

  test("update hands the Flow JSON and mappings to the service, then reloads", async () => {
    findWorkspaceByTokenHash.mockResolvedValue(authResult(null))
    miniAppService.update.mockResolvedValue(undefined)
    miniAppService.findOrFail.mockResolvedValue(storedMiniApp({ screens: [] }))

    await invoke(miniAppsPublicRouter.update, {
      id: "10",
      flowJson,
      customFieldMappings: { full_name: null },
    })

    expect(miniAppService.update).toHaveBeenCalledWith(
      { workspaceId: "ws-1", id: "10" },
      {
        name: undefined,
        enabled: undefined,
        flowJson,
        customFieldMappings: { full_name: null },
      },
    )
    expect(miniAppService.findOrFail).toHaveBeenCalledTimes(1)
  })

  test("flow-json returns only the stored Flow JSON of the token's workspace", async () => {
    findWorkspaceByTokenHash.mockResolvedValue(
      authResult(["mini-apps"], "read_only"),
    )
    miniAppService.findOrFail.mockResolvedValue(storedMiniApp({ screens: [] }))
    await expect(
      invoke(miniAppsPublicRouter.getFlowJson, { id: "10" }),
    ).resolves.toEqual(flowJson)
    expect(miniAppService.findOrFail).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      id: "10",
    })
  })

  test("bulk delete is scoped to the token's workspace and denied to read-only tokens", async () => {
    findWorkspaceByTokenHash.mockResolvedValue(authResult(["mini-apps"]))
    await invoke(miniAppsPublicRouter.deleteMany, { ids: ["10", "11"] })
    expect(deleteMiniApps).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      ids: ["10", "11"],
      deleteWhatsappFlows: false,
    })

    vi.clearAllMocks()
    findWorkspaceByTokenHash.mockResolvedValue(authResult(null, "read_only"))
    await expect(
      invoke(miniAppsPublicRouter.deleteMany, { ids: ["10"] }),
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
    })
    expect(deleteMiniApps).not.toHaveBeenCalled()
  })

  test("delete removes the WhatsApp Flows only when asked", async () => {
    findWorkspaceByTokenHash.mockResolvedValue(authResult(["mini-apps"]))
    miniAppService.findOrFail.mockResolvedValue(storedMiniApp({ screens: [] }))
    const removal = {
      deletedCount: 1,
      whatsappFlows: [
        {
          miniAppId: "10",
          integrationWhatsappId: "wa-1",
          flowId: "flow-a",
          outcome: "failed",
          error: "Error validating access token",
        },
      ],
    }
    deleteMiniApps.mockResolvedValueOnce(removal)
    await expect(
      invoke(miniAppsPublicRouter.delete, {
        id: "10",
        deleteWhatsappFlows: true,
      }),
    ).resolves.toEqual(removal)
    expect(deleteMiniApps).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      ids: ["10"],
      deleteWhatsappFlows: true,
    })

    await invoke(miniAppsPublicRouter.deleteMany, {
      ids: ["11"],
      deleteWhatsappFlows: true,
    })
    expect(deleteMiniApps).toHaveBeenLastCalledWith({
      workspaceId: "ws-1",
      ids: ["11"],
      deleteWhatsappFlows: true,
    })
  })

  test("submissions check the Mini App belongs to the token's workspace first", async () => {
    findWorkspaceByTokenHash.mockResolvedValue(authResult(null))
    miniAppService.findOrFail.mockRejectedValue(new Error("not found"))
    await expect(
      invoke(miniAppsPublicRouter.listSubmissions, { id: "99" }),
    ).rejects.toBeDefined()
    expect(miniAppService.findOrFail).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      id: "99",
    })
    expect(miniAppSubmissionService.list).not.toHaveBeenCalled()
  })

  test("duplicate copies the Mini App within the token's workspace", async () => {
    findWorkspaceByTokenHash.mockResolvedValue(authResult(null))
    miniAppService.duplicate.mockResolvedValue({
      ...storedMiniApp({ screens: [] }),
      id: "11",
      name: "Survey - Copy",
    })
    const result = await invoke(miniAppsPublicRouter.duplicate, { id: "10" })
    expect(miniAppService.duplicate).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      id: "10",
    })
    expect(result).toMatchObject({ id: "11", name: "Survey - Copy" })
  })

  test("a WhatsApp draft is pushed without publishing, then published, previewed and deleted", async () => {
    findWorkspaceByTokenHash.mockResolvedValue(authResult(null))
    const draft = {
      status: "DRAFT",
      published: false,
      whatsappFlowId: "wf-1",
      validationErrors: [],
    }
    publishMiniAppToWhatsapp.mockResolvedValue(draft)
    publishMiniAppWhatsappDraft.mockResolvedValue({
      ...draft,
      status: "PUBLISHED",
      published: true,
    })
    getMiniAppWhatsappPreview.mockResolvedValue({
      previewUrl: "https://business.facebook.com/wa/manage/flows/1/preview",
      expiresAt: null,
    })
    deleteMiniAppWhatsappDraft.mockResolvedValue({ outcome: "deleted" })
    const target = {
      workspaceId: "ws-1",
      miniAppId: "10",
      integrationWhatsappId: "5",
    }
    const input = { id: "10", integrationWhatsappId: "5" }

    await expect(
      invoke(miniAppsPublicRouter.pushWhatsappDraft, input),
    ).resolves.toMatchObject({ status: "DRAFT", published: false })
    expect(publishMiniAppToWhatsapp).toHaveBeenCalledWith({
      ...target,
      publish: false,
    })
    await expect(
      invoke(miniAppsPublicRouter.publishWhatsappDraft, input),
    ).resolves.toMatchObject({ status: "PUBLISHED", published: true })
    await expect(
      invoke(miniAppsPublicRouter.getWhatsappPreview, input),
    ).resolves.toMatchObject({ previewUrl: expect.any(String) })
    await expect(
      invoke(miniAppsPublicRouter.deleteWhatsappDraft, input),
    ).resolves.toEqual({ outcome: "deleted" })
    expect(publishMiniAppWhatsappDraft).toHaveBeenCalledWith(target)
    expect(getMiniAppWhatsappPreview).toHaveBeenCalledWith(target)
    expect(deleteMiniAppWhatsappDraft).toHaveBeenCalledWith(target)
  })
})
