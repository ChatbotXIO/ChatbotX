// @vitest-environment node

import { NextRequest } from "next/server"
import { beforeEach, describe, expect, test, vi } from "vitest"
import { GET } from "@/app/dynamic-images/route"

const mocks = vi.hoisted(() => ({
  findUnscoped: vi.fn(),
  resolveBackgroundUrl: vi.fn(),
  resolveContactInbox: vi.fn(),
  findCachedUrlForContact: vi.fn(),
  resolveDynamicElements: vi.fn(),
  renderForContact: vi.fn(),
  getDynamicElementIds: vi.fn(),
  resolveContactVariablesDeep: vi.fn(),
  loadServableWorkspace: vi.fn(),
}))

vi.mock("@chatbotx.io/business/dynamic-image", () => ({
  dynamicImageService: {
    findUnscoped: mocks.findUnscoped,
    resolveBackgroundUrl: mocks.resolveBackgroundUrl,
    resolveContactInbox: mocks.resolveContactInbox,
    findCachedUrlForContact: mocks.findCachedUrlForContact,
    resolveDynamicElements: mocks.resolveDynamicElements,
    renderForContact: mocks.renderForContact,
  },
  getDynamicElementIds: mocks.getDynamicElementIds,
}))
vi.mock("@chatbotx.io/channel-registry/media-hydration", () => ({
  ensureContactAvatarMirrored: vi.fn(),
}))
vi.mock("@chatbotx.io/variables", () => ({
  resolveContactVariablesDeep: mocks.resolveContactVariablesDeep,
}))
vi.mock("@/lib/workspace/load-servable-workspace", () => ({
  loadServableWorkspace: mocks.loadServableWorkspace,
}))

const BACKGROUND_URL = "https://storage.example.com/background.png"
const RENDERED_URL = "https://storage.example.com/contacts/123.png"

const dynamicImage = {
  id: "img-1",
  workspaceId: "ws-1",
  enabled: true,
  customFieldId: null,
  backgroundUrl: "background.png",
  data: { width: 600, height: 360, elements: [] },
}

const request = (userId: string) =>
  new NextRequest(
    `https://app.example.com/dynamic-images?dynamicImageId=img-1&userId=${userId}`,
  )

describe("GET /dynamic-images", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.findUnscoped.mockResolvedValue(dynamicImage)
    mocks.loadServableWorkspace.mockResolvedValue({ servable: true })
    mocks.resolveBackgroundUrl.mockResolvedValue(BACKGROUND_URL)
    mocks.findCachedUrlForContact.mockResolvedValue(null)
    mocks.getDynamicElementIds.mockReturnValue(new Set())
    mocks.resolveDynamicElements.mockImplementation(
      async ({ document }) => document,
    )
    mocks.resolveContactVariablesDeep.mockImplementation(
      async (_contactId, document) => document,
    )
    mocks.renderForContact.mockResolvedValue(RENDERED_URL)
  })

  test("renders the personalized image for the contact {{user_id}} names", async () => {
    mocks.resolveContactInbox.mockResolvedValue({
      id: "ci-1",
      contactId: "123",
    })

    const response = await GET(request("123"))

    expect(mocks.resolveContactInbox).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      userId: "123",
    })
    expect(mocks.renderForContact).toHaveBeenCalledWith(
      expect.objectContaining({ contactId: "123", workspaceId: "ws-1" }),
    )
    expect(response.status).toBe(302)
    expect(response.headers.get("location")).toBe(RENDERED_URL)
  })

  test("serves the static background when no contact matches", async () => {
    mocks.resolveContactInbox.mockResolvedValue(undefined)

    const response = await GET(request("unknown"))

    expect(mocks.renderForContact).not.toHaveBeenCalled()
    expect(response.status).toBe(302)
    expect(response.headers.get("location")).toBe(BACKGROUND_URL)
  })
})
