import { beforeEach, describe, expect, test, vi } from "vitest"

const state = {
  auth: {
    authType: "custom",
    accessToken: "secret-token",
    version: "v23.0",
  },
  contact: {
    email: "person@example.com",
    phoneNumber: "0912345678",
    firstName: "An",
    lastName: "Nguyen",
    country: "VN",
  } as Record<string, string | null>,
}

const runAction = vi.fn(async () => undefined)
const withTokenInvalidation = vi.fn(
  async (_ctx: unknown, run: () => Promise<unknown>) => await run(),
)
const buildFacebookAdsContext = vi.fn(async () => ({ auth: state.auth }))
const findByInboxId = vi.fn(async () => ({
  pageId: "page-99",
}))
const errorLog = vi.fn()

vi.mock("@chatbotx.io/business", () => ({
  buildFacebookAdsContext,
  withTokenInvalidation,
  contactService: {
    findByIdOrFail: vi.fn(async () => state.contact),
  },
  messengerIntegrationService: { findByInboxId },
  workspaceService: {
    findById: vi.fn(async () => ({ targetCountry: "VN" })),
  },
}))

vi.mock("@chatbotx.io/integration-facebook-ads", () => ({
  integration: { runAction },
}))

vi.mock("../src/lib/logger", () => ({
  logger: { error: errorLog },
}))

const { handleFacebookCustomAudience } = await import(
  "../src/integration/handlers/facebook-custom-audience-handler"
)

const createProps = (channel = "messenger") =>
  ({
    conversation: {
      id: "conversation-1",
      workspaceId: "workspace-1",
      contactId: "contact-1",
    },
    contactInbox: {
      channel,
      sourceId: "psid-1",
      inboxId: "inbox-1",
    },
    step: {
      id: "step-1",
      stepType: "facebookCustomAudience",
      operation: "add",
      adAccountId: "act_1",
      customAudienceId: "aud-1",
    },
  }) as unknown as Parameters<typeof handleFacebookCustomAudience>[0]

beforeEach(() => {
  vi.clearAllMocks()
  runAction.mockResolvedValue(undefined)
  findByInboxId.mockResolvedValue({ pageId: "page-99" })
})

describe("handleFacebookCustomAudience", () => {
  test("passes messenger identity and contact PII to the integration action", async () => {
    await expect(
      handleFacebookCustomAudience(createProps()),
    ).resolves.toBeUndefined()

    expect(runAction).toHaveBeenCalledWith("syncAudienceUser", {
      ctx: expect.any(Object),
      props: {
        customAudienceId: "aud-1",
        operation: "add",
        psid: "psid-1",
        pageId: "page-99",
        fallbackCountry: "VN",
        contact: {
          email: "person@example.com",
          phoneNumber: "0912345678",
          firstName: "An",
          lastName: "Nguyen",
          country: "VN",
        },
      },
    })
  })

  test("omits messenger identity for non-messenger conversations", async () => {
    await handleFacebookCustomAudience(createProps("whatsapp"))

    expect(findByInboxId).not.toHaveBeenCalled()
    expect(runAction).toHaveBeenCalledWith(
      "syncAudienceUser",
      expect.objectContaining({
        props: expect.objectContaining({ psid: null, pageId: null }),
      }),
    )
  })

  test("logs and continues without throwing when the action fails", async () => {
    runAction.mockRejectedValueOnce(new Error("provider failed"))

    await expect(
      handleFacebookCustomAudience(createProps()),
    ).resolves.toBeUndefined()
    expect(errorLog).toHaveBeenCalled()

    const logs = JSON.stringify(errorLog.mock.calls)
    expect(logs).not.toContain("secret-token")
  })

  test("runs the Graph call under token invalidation with the context it built", async () => {
    await handleFacebookCustomAudience(createProps())

    expect(buildFacebookAdsContext).toHaveBeenCalledWith("workspace-1")
    expect(withTokenInvalidation).toHaveBeenCalledWith(
      await buildFacebookAdsContext.mock.results[0]?.value,
      expect.any(Function),
    )
  })

  test("logs and continues when the context cannot be built (e.g. undecryptable auth)", async () => {
    buildFacebookAdsContext.mockRejectedValueOnce(new Error("bad auth tag"))

    await expect(
      handleFacebookCustomAudience(createProps()),
    ).resolves.toBeUndefined()
    expect(runAction).not.toHaveBeenCalled()
    expect(errorLog).toHaveBeenCalled()
  })
})
