// @vitest-environment node
import { beforeEach, describe, expect, test, vi } from "vitest"

const loadServableWorkspace = vi.fn()
const assertCurrentUserCanAccessChatbot = vi.fn()
const assertWorkspacePermission = vi.fn()
const getPresignedUpload = vi.fn()
const createFile = vi.fn()

vi.mock("@chatbotx.io/business", () => ({
  fileService: { createPending: createFile },
  isPlatformAdmin: vi.fn(),
  resolveTenantSettings: vi.fn(async () => ({
    storageUrl: "https://cdn.example.com",
  })),
  resolveTenantSettingsByDomain: vi.fn(async () => ({
    storageUrl: "https://cdn.example.com",
  })),
}))

// The real partials and the real request schema run: the schema is what rejects
// path traversal and encoded separators.
vi.mock("@chatbotx.io/database/partials", async (importActual) => ({
  ...(await importActual<typeof import("@chatbotx.io/database/partials")>()),
}))

vi.mock("@chatbotx.io/database/schema", () => ({ fileModel: {} }))

// The real storage-type rule runs; only the uploader is replaced.
vi.mock("@chatbotx.io/filesystem", async (importActual) => ({
  toStoredContentHeaders: (
    await importActual<typeof import("@chatbotx.io/filesystem")>()
  ).toStoredContentHeaders,
  uploader: { getPresignedUpload },
}))

vi.mock("@chatbotx.io/utils", async (importActual) => ({
  ...(await importActual<typeof import("@chatbotx.io/utils")>()),
  createId: () => "file-1",
}))

vi.mock("@/lib/auth/assert-workspace-super-admin", () => ({
  assertWorkspacePermission,
}))

vi.mock("@/lib/auth/utils", () => ({
  assertCurrentUserCanAccessChatbot,
  getCurrentUser: vi.fn(async () => ({ id: "user-1" })),
  getCurrentUserId: vi.fn(async () => "user-1"),
}))

vi.mock("@/lib/domain", () => ({ getDomainFromHeader: vi.fn(async () => "") }))

vi.mock("@/lib/errors/server-handler", () => ({
  serverErrorHandler: (error: unknown) => {
    throw error
  },
}))

vi.mock("@/lib/serialize", () => ({
  safeJsonParse: (req: Request) => req.json(),
}))

vi.mock("@/lib/upload/handlers", () => ({
  getUploadHandler: () => () => ({ ok: true, path: "workspaces/1/logo.png" }),
}))

vi.mock("@/lib/workspace/load-servable-workspace", () => ({
  loadServableWorkspace,
}))

const { POST } = await import("../src/app/api/presigned-upload/route")

const asNextRequest = (body: unknown) => {
  const request = new Request("http://localhost/api/presigned-upload", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  })
  return request as never
}

const validBody = {
  fileName: "logo.png",
  mimeType: "image/png",
  path: "workspaces/1/logo.png",
  subType: "generic",
  type: "generic",
  workspaceId: "1",
}

describe("POST /api/presigned-upload", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    loadServableWorkspace.mockResolvedValue({
      servable: true,
      workspace: { id: "1" },
    })
    getPresignedUpload.mockResolvedValue("https://upload.example.com/signed")
    createFile.mockResolvedValue({ id: "file-1" })
    assertWorkspacePermission.mockResolvedValue(undefined)
  })

  test("mints a presigned url for a servable workspace", async () => {
    const response = await POST(asNextRequest(validBody))

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toEqual({
      fileId: "file-1",
      presignedPostUrl: "https://upload.example.com/signed",
      publicUrl: "https://cdn.example.com/workspaces/1/logo.png",
      path: "workspaces/1/logo.png",
      headers: { "Content-Type": "image/png" },
    })
  })

  test.each([
    ["html", "text/html", "application/octet-stream"],
    ["svg", "image/svg+xml", "application/octet-stream"],
    ["png", "image/png", "image/png"],
    ["image/jpg", "image/jpg", "image/jpeg"],
  ])("signs and returns the stored type for %s, and the row keeps what was sent", async (_name, mimeType, storedType) => {
    const response = await POST(asNextRequest({ ...validBody, mimeType }))

    expect(getPresignedUpload).toHaveBeenCalledWith("workspaces/1/logo.png", {
      contentType: storedType,
    })
    await expect(response.json()).resolves.toMatchObject({
      headers: { "Content-Type": storedType },
    })
    expect(createFile).toHaveBeenCalledWith(
      expect.objectContaining({ mimeType }),
    )
  })

  test.each([
    [
      "a traversal into another namespace",
      "workspaces/1/../../temporary-files/x/y.pdf",
    ],
    [
      "its percent-encoded form",
      "workspaces/1/%2e%2e%2f%2e%2e%2ftemporary-files/x/y.pdf",
    ],
    ["encoded separators", "workspaces/1/..%2F..%2Ftemporary-files/x/y.pdf"],
  ])("rejects %s before anything is signed or stored", async (_name, path) => {
    await expect(POST(asNextRequest({ ...validBody, path }))).rejects.toThrow()

    expect(getPresignedUpload).not.toHaveBeenCalled()
    expect(createFile).not.toHaveBeenCalled()
  })

  test("rejects the upload when the workspace is frozen", async () => {
    loadServableWorkspace.mockResolvedValue({
      servable: false,
      workspace: { id: "1", scheduledDeletionAt: new Date() },
    })

    const response = await POST(asNextRequest(validBody))

    expect(response.status).toBe(403)
    expect(getPresignedUpload).not.toHaveBeenCalled()
    expect(createFile).not.toHaveBeenCalled()
  })

  test("rejects the upload when the workspace row no longer exists", async () => {
    loadServableWorkspace.mockResolvedValue({
      servable: false,
      workspace: undefined,
    })

    const response = await POST(asNextRequest(validBody))

    expect(response.status).toBe(403)
    expect(getPresignedUpload).not.toHaveBeenCalled()
  })

  describe("adsCampaignCreative uploads — `ads` permission gated", () => {
    const adsCreativeBody = {
      ...validBody,
      type: "adsCampaignCreative",
      subType: "adsCampaignCreative",
      path: "public/space/1/ads-campaign/creatives/abc123",
    }

    test("mints a presigned url when the caller holds the `ads` permission", async () => {
      const response = await POST(asNextRequest(adsCreativeBody))

      expect(assertWorkspacePermission).toHaveBeenCalledWith("1", "ads")
      expect(response.status).toBe(200)
    })

    test("rejects a workspace member without the `ads` permission", async () => {
      assertWorkspacePermission.mockRejectedValue(
        new Error("Permission required."),
      )

      await expect(POST(asNextRequest(adsCreativeBody))).rejects.toThrow(
        "Permission required.",
      )
      expect(getPresignedUpload).not.toHaveBeenCalled()
    })

    test("does not gate a plain generic upload on the `ads` permission", async () => {
      await POST(asNextRequest(validBody))

      expect(assertWorkspacePermission).not.toHaveBeenCalled()
    })

    test("gates on subType too — type:generic + subType:adsCampaignCreative still requires the `ads` permission (authz-bypass guard)", async () => {
      assertWorkspacePermission.mockRejectedValue(
        new Error("Permission required."),
      )

      await expect(
        POST(
          asNextRequest({
            ...validBody,
            type: "generic",
            subType: "adsCampaignCreative",
          }),
        ),
      ).rejects.toThrow("Permission required.")
      expect(getPresignedUpload).not.toHaveBeenCalled()
    })
  })
})
