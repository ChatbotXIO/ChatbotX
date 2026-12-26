import { beforeEach, describe, expect, test, vi } from "vitest"
import { z } from "zod"

type RouteConfig = {
  method: string
  path: string
  summary: string
  tags: string[]
  successStatus?: number
}

type ProcedureHandler = (...args: unknown[]) => unknown

type CapturedProcedure = {
  route: RouteConfig
  handler?: ProcedureHandler
}

const { workspaceTokenAuthAPIForScope, capturedProcedures } = vi.hoisted(() => {
  const capturedProcedures: CapturedProcedure[] = []

  const makeProcedure = (route: RouteConfig) => {
    const record: CapturedProcedure = { route }
    capturedProcedures.push(record)

    const chain = {
      input: vi.fn(() => chain),
      output: vi.fn(() => chain),
      errors: vi.fn(() => chain),
      handler: vi.fn((fn: ProcedureHandler) => {
        record.handler = fn
        return { handler: fn }
      }),
    }
    return chain
  }

  const workspaceTokenAuthAPI = {
    route: vi.fn((config: RouteConfig) => makeProcedure(config)),
  }

  return {
    workspaceTokenAuthAPIForScope: vi.fn(
      (_scope: string) => workspaceTokenAuthAPI,
    ),
    capturedProcedures,
  }
})

vi.mock("@/orpc", () => ({ workspaceTokenAuthAPIForScope }))

const integrationWebchatService = {
  createWithWorkspace: vi.fn(),
  list: vi.fn(),
  findByIdForWorkspace: vi.fn(),
  update: vi.fn(),
  delete: vi.fn(),
}
const webchatConnectConfigSchema = z.object({
  name: z.string(),
  welcomeFlowId: z.string().nullish(),
  authorizedDomains: z.array(z.string()).default([]),
  conversationStarters: z.array(z.object({})).default([]),
  persistentMenus: z.array(z.object({})).default([]),
  brandColor: z.string().default("#007bff"),
  hideHeader: z.boolean().default(false),
  showLogo: z.boolean().default(true),
  hideMessageInput: z.boolean().default(false),
  customCss: z.string().optional(),
  enable: z.boolean().default(true),
})
vi.mock("@chatbotx.io/business", () => ({
  integrationWebchatService,
  webchatConnectConfigSchema,
}))

vi.mock("@chatbotx.io/database/partials", async () => {
  const { z } = await import("zod")
  return {
    broadcastPlanLimitDataSchema: z.object({}),
    adAccountNotReadyDataSchema: z.object({}),
    PRODUCT_MESSAGE_UNRESOLVABLE_CODE: "productMessageUnresolvable",
    productMessageUnresolvableDataSchema: z.object({}),
    CHANNEL_POST_SHARE_REFUSED_CODE: "channelPostShareRefused",
    REVIEW_UNAVAILABLE_CODE: "reviewUnavailable",
    reviewUnavailableDataSchema: z.object({}),
    channelPostShareRefusedDataSchema: z.object({}),
    IMAGES_NOT_SUPPORTED_ON_CHANNEL_CODE: "imagesNotSupportedOnChannel",
    imagesNotSupportedOnChannelDataSchema: z.object({}),
    ATTACHMENT_UPLOAD_INVALID_CODE: "attachmentUploadInvalid",
    attachmentUploadInvalidDataSchema: z.object({}),
    MEDIA_LIBRARY_FILE_INVALID_CODE: "mediaLibraryFileInvalid",
    mediaLibraryFileInvalidDataSchema: z.object({}),
    contactSyncMappingInvalidDataSchema: z.object({}),
    contactSyncAlreadyRunningDataSchema: z.object({}),
    contactSyncCooldownDataSchema: z.object({}),
    webchatConversationStarter: z.object({}),
    webchatPersistentMenu: z.object({}),
  }
})

const { webchatSelectSchema } = vi.hoisted(() => {
  const webchatSelectSchema: {
    pick: ReturnType<typeof vi.fn>
    extend: ReturnType<typeof vi.fn>
    omit: ReturnType<typeof vi.fn>
  } = {
    pick: vi.fn(() => webchatSelectSchema),
    extend: vi.fn(() => webchatSelectSchema),
    omit: vi.fn(() => webchatSelectSchema),
  }
  return { webchatSelectSchema }
})
vi.mock("@chatbotx.io/database/schema", () => ({
  createSelectSchema: vi.fn(() => webchatSelectSchema),
  integrationWebchatModel: {},
}))

await import("@/features/integration-webchat/api/public")
const { updateWebchatPublicRequest } = await import(
  "@/features/integration-webchat/schema/public"
)

const findProcedure = (method: string, path: string) => {
  const found = capturedProcedures.find(
    (procedure) =>
      procedure.route.method === method && procedure.route.path === path,
  )
  if (!found) {
    throw new Error(`No procedure registered for ${method} ${path}`)
  }
  return found
}

const scopeArgAtImport = workspaceTokenAuthAPIForScope.mock.calls[0]?.[0]
const webchatResourceOmitArgAtImport =
  webchatSelectSchema.omit.mock.calls[0]?.[0]
const context = { workspace: { id: "workspace-1", ownerId: "owner-1" } }

beforeEach(() => {
  vi.clearAllMocks()
})

test("registers the webchats public router under the channels scope", () => {
  expect(scopeArgAtImport).toBe("channels")
})

test("webchatPublicResource never exposes workspaceId or the auth credential blob", () => {
  expect(webchatResourceOmitArgAtImport).toEqual({
    workspaceId: true,
    auth: true,
  })
})

describe("POST /v1/webchats", () => {
  const procedure = findProcedure("POST", "/v1/webchats")
  const baseInput = {
    name: "My Webchat",
    persistentMenus: [] as unknown[],
    authorizedDomains: ["example.com"],
    conversationStarters: [] as unknown[],
    brandColor: "#112233",
    hideHeader: false,
    showLogo: true,
    hideMessageInput: false,
    enable: true,
    customCss: undefined,
    welcomeFlowId: undefined,
  }

  test("creates from the already-parsed request without revalidating it", async () => {
    const created = { id: "wc-1" }
    integrationWebchatService.createWithWorkspace.mockResolvedValueOnce({
      connection: { sourceId: "wc-1" },
    })
    integrationWebchatService.findByIdForWorkspace.mockResolvedValueOnce(
      created,
    )

    await expect(
      procedure.handler?.({ context, input: baseInput }),
    ).resolves.toEqual(created)

    expect(integrationWebchatService.createWithWorkspace).toHaveBeenCalledWith({
      workspaceId: "workspace-1",
      ownerId: "owner-1",
      createdBy: "owner-1",
      workspaceName: "My Webchat",
      data: {
        ...baseInput,
        auth: {},
        customCss: null,
      },
    })
    expect(integrationWebchatService.findByIdForWorkspace).toHaveBeenCalledWith(
      { id: "wc-1", workspaceId: "workspace-1" },
    )
  })
})

describe("PATCH /v1/webchats/{id}", () => {
  const procedure = findProcedure("PATCH", "/v1/webchats/{id}")

  test("delegates supplied menus to the service for branding and persistence", async () => {
    integrationWebchatService.findByIdForWorkspace.mockResolvedValue({
      id: "wc-1",
    })
    integrationWebchatService.update.mockResolvedValueOnce(undefined)

    await procedure.handler?.({
      context,
      input: { id: "wc-1", persistentMenus: [] },
    })

    expect(integrationWebchatService.update).toHaveBeenCalledWith({
      workspaceId: "workspace-1",
      id: "wc-1",
      data: { persistentMenus: [] },
    })
  })

  test("leaves omitted menus absent from the service update", async () => {
    integrationWebchatService.findByIdForWorkspace.mockResolvedValue({
      id: "wc-1",
    })
    integrationWebchatService.update.mockResolvedValueOnce(undefined)

    await procedure.handler?.({
      context,
      input: { id: "wc-1", name: "Renamed" },
    })

    expect(integrationWebchatService.update).toHaveBeenCalledWith({
      workspaceId: "workspace-1",
      id: "wc-1",
      data: { name: "Renamed" },
    })
  })
})

describe("updateWebchatPublicRequest", () => {
  test("omitting a defaulted boolean field leaves it undefined instead of resetting it to the create-time default", () => {
    const parsed = updateWebchatPublicRequest.parse({ name: "Renamed" })

    expect(parsed.hideHeader).toBeUndefined()
    expect(parsed.showLogo).toBeUndefined()
    expect(parsed.hideMessageInput).toBeUndefined()
    expect(parsed.enable).toBeUndefined()
  })

  test("an explicitly supplied boolean field still parses through", () => {
    const parsed = updateWebchatPublicRequest.parse({
      hideHeader: true,
      showLogo: false,
      hideMessageInput: true,
      enable: false,
    })

    expect(parsed).toMatchObject({
      hideHeader: true,
      showLogo: false,
      hideMessageInput: true,
      enable: false,
    })
  })
})

describe("DELETE /v1/webchats/{id}", () => {
  const procedure = findProcedure("DELETE", "/v1/webchats/{id}")

  test("delegates to integrationWebchatService.delete", async () => {
    await procedure.handler?.({ context, input: { id: "wc-1" } })

    expect(integrationWebchatService.delete).toHaveBeenCalledWith({
      workspaceId: "workspace-1",
      id: "wc-1",
    })
  })
})
