// @vitest-environment node

import { beforeEach, describe, expect, test, vi } from "vitest"
import { retargetAdAction } from "../src/features/ads/actions/retarget"

type RetargetAdActionHandler = (args: {
  bindArgsParsedInputs: readonly [string]
  ctx: { workspace: { id: string; ownerId: string }; user: { id: string } }
  parsedInput: {
    segment: "conversations"
    since: string
    until: string
    adAccountId: string
    audienceName?: string
    customAudienceId?: string
    channel?: "whatsapp" | "messenger" | "instagram"
    integrationWhatsappId?: string
    integrationMessengerId?: string
    integrationInstagramId?: string
  }
}) => Promise<unknown>

const { getCurrentUserAndTargetWorkspaceMock, startAudienceSyncMock } =
  vi.hoisted(() => ({
    getCurrentUserAndTargetWorkspaceMock: vi.fn(),
    startAudienceSyncMock: vi.fn(),
  }))

vi.mock("@/lib/safe-action", () => {
  const chain: Record<string, unknown> = {}
  chain.bindArgsSchemas = () => chain
  chain.inputSchema = () => chain
  chain.action = (handler: RetargetAdActionHandler) => handler
  return { workspaceActionClient: chain }
})

vi.mock("@/lib/auth/utils", () => ({
  getCurrentUserAndTargetWorkspace: getCurrentUserAndTargetWorkspaceMock,
}))

vi.mock("@chatbotx.io/business", async () => {
  const { z } = await import("zod")
  const startRetargetAudienceSyncShape = z.object({
    workspaceId: z.string(),
    segment: z.enum(["conversations", "leads", "purchases"]),
    adId: z.string().trim().min(1).nullable().optional(),
    channel: z
      .enum(["whatsapp", "facebook", "messenger", "instagram"])
      .optional(),
    integrationWhatsappId: z.string().optional(),
    integrationMessengerId: z.string().optional(),
    integrationInstagramId: z.string().optional(),
    since: z.coerce.date(),
    until: z.coerce.date(),
    adAccountId: z.string().trim().min(1),
    audienceName: z.string().trim().min(1).optional(),
    customAudienceId: z.string().trim().min(1).optional(),
  })

  return {
    adsRetargetService: {
      startAudienceSync: startAudienceSyncMock,
    },
    startRetargetAudienceSyncShape,
  }
})

vi.mock("@chatbotx.io/business/errors", () => ({
  ChatbotXException: class ChatbotXException extends Error {},
}))

vi.mock("next-intl/server", () => ({
  getTranslations: vi.fn(async () => (key: string) => key),
}))

const callRetargetAdAction =
  retargetAdAction as unknown as RetargetAdActionHandler

const mockStartAudienceSync = startAudienceSyncMock

describe("retarget ad action", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test("rejects non-super-admin members before queueing a retarget sync", async () => {
    getCurrentUserAndTargetWorkspaceMock.mockResolvedValue({
      targetWorkspaceMember: {
        permissions: {
          superAdmin: false,
          analytics: true,
          flows: true,
          contacts: true,
          onlyAssignedContacts: false,
          emailAndPhone: true,
          broadcast: true,
          ecommerce: true,
          triggers: true,
          webhooks: true,
          conversions: true,
        },
      },
    })

    await expect(
      callRetargetAdAction({
        bindArgsParsedInputs: ["ws-1"],
        ctx: {
          workspace: { id: "ws-1", ownerId: "owner-1" },
          user: { id: "user-1" },
        },
        parsedInput: {
          segment: "conversations",
          since: "2026-08-01",
          until: "2026-08-10",
          adAccountId: "act_1",
          audienceName: "CTWA conversations",
        },
      }),
    ).rejects.toThrow("errors.superAdminRequired")

    expect(mockStartAudienceSync).not.toHaveBeenCalled()
  })
})
