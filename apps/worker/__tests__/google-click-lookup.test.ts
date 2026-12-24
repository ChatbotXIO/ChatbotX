import type { ContactInboxModel, InboxModel } from "@chatbotx.io/database/types"
import type { IncomingMessage } from "@chatbotx.io/sdk"
import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  isGoogleClickLookupCandidate: vi.fn(),
  hasIntegration: vi.fn(),
  hasLinkOnInbox: vi.fn(),
  recordLookedUpClick: vi.fn(),
  claimGoogleClickLookup: vi.fn(),
  markGoogleClickLookupDone: vi.fn(),
  updateTrackingAtomic: vi.fn(),
  enqueueRecount: vi.fn(),
  runChannelHandler: vi.fn(),
  resolveContext: vi.fn(),
  warn: vi.fn(),
}))

vi.mock("@chatbotx.io/business", () => ({
  GOOGLE_CLICK_LOOKUP_TIMEOUT_MS: 5000,
  enqueueAdsAttributionRecountForTouches: mocks.enqueueRecount,
  isGoogleClickLookupCandidate: mocks.isGoogleClickLookupCandidate,
  claimGoogleClickLookup: mocks.claimGoogleClickLookup,
  markGoogleClickLookupDone: mocks.markGoogleClickLookupDone,
  integrationGoogleAdsService: { hasIntegration: mocks.hasIntegration },
  contactInboxService: { updateTrackingAtomic: mocks.updateTrackingAtomic },
}))
vi.mock("@chatbotx.io/business/ads-tracking-link", () => ({
  adsTrackingLinkService: {
    hasLinkOnInbox: mocks.hasLinkOnInbox,
    recordLookedUpClick: mocks.recordLookedUpClick,
  },
}))
vi.mock("../src/services/integrations", () => ({
  resolveIntegrationContextFromContactInbox: mocks.resolveContext,
}))
vi.mock("../src/lib/logger", () => ({
  logger: { warn: mocks.warn, info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))

const { lookupAndPersistGoogleClick, persistNewContactGoogleClick } =
  await import("../src/integration/handlers/google-click-lookup")

const GCLID = "EAIaIQobChMI7P_9z568iAMV1234567890"
const lookedUp = {
  gclid: GCLID,
  gbraid: null,
  googleCampaignId: null,
  googleAdGroupId: null,
  googleAdId: null,
  googleClickReceivedAt: "2026-10-25T00:00:00.000Z",
}

const inbox = {
  id: "inbox-1",
  workspaceId: "ws-1",
  channel: "zalo",
} as InboxModel
const incomingMessage = { sourceId: "m-1" } as IncomingMessage
const contactInbox = (referral: ContactInboxModel["referral"] = null) =>
  ({
    id: "ci-1",
    contactId: "contact-1",
    sourceId: "zalo-user-1",
    referral,
  }) as ContactInboxModel

const run = (referral: ContactInboxModel["referral"] = null) =>
  lookupAndPersistGoogleClick({
    inbox,
    contactInbox: contactInbox(referral),
    incomingMessage,
  })

const expectedTracking = {
  contactInboxId: "ci-1",
  contactId: "contact-1",
  workspaceId: "ws-1",
  data: { referral: lookedUp },
  // The click id keys the touch; a profile lookup has no carrying event.
  referralOccurrence: { occurredAt: expect.any(Date) },
  onAdActivity: expect.any(Function),
}

describe("lookupAndPersistGoogleClick", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.updateTrackingAtomic.mockReset()
    mocks.isGoogleClickLookupCandidate.mockReturnValue(true)
    mocks.hasIntegration.mockResolvedValue(true)
    mocks.hasLinkOnInbox.mockResolvedValue(false)
    mocks.claimGoogleClickLookup.mockResolvedValue(true)
    mocks.resolveContext.mockResolvedValue({
      integration: { runChannelHandler: mocks.runChannelHandler },
      ctx: { workspaceId: "ws-1" },
    })
    mocks.runChannelHandler.mockResolvedValue({
      sourceId: "zalo-user-1",
      referral: lookedUp,
      trackingLinkRef: null,
    })
  })

  test("reads the profile without avatar under the lookup deadline and persists the click", async () => {
    await run()

    expect(mocks.runChannelHandler).toHaveBeenCalledWith(
      "contact",
      "getProfile",
      {
        ctx: { workspaceId: "ws-1" },
        data: {
          sourceId: "zalo-user-1",
          includeAvatar: false,
          includeProfileSnapshot: false,
          requestTimeoutMs: 5000,
        },
      },
    )
    expect(mocks.updateTrackingAtomic).toHaveBeenCalledWith(expectedTracking)
    expect(mocks.markGoogleClickLookupDone).toHaveBeenCalledWith("ci-1")
  })

  test("asks for a recount from the stored touch time once the click is committed", async () => {
    const clickedAt = new Date("2026-10-25T00:00:00.000Z")
    mocks.updateTrackingAtomic.mockImplementationOnce(
      (props: { onAdActivity: (entries: unknown[]) => void }) => {
        props.onAdActivity([{ occurredAt: clickedAt }])
        return Promise.resolve(null)
      },
    )

    await run()

    expect(mocks.enqueueRecount).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      contactId: "contact-1",
      contactInboxId: "ci-1",
      touches: [{ occurredAt: clickedAt }],
    })
  })

  test("asks for no recount when the click could not be saved", async () => {
    mocks.updateTrackingAtomic.mockRejectedValueOnce(new Error("down"))

    await run()

    expect(mocks.enqueueRecount).not.toHaveBeenCalled()
  })

  test.each([
    [
      "the message is not a candidate",
      () => mocks.isGoogleClickLookupCandidate.mockReturnValue(false),
    ],
    [
      "the claim is denied",
      () => mocks.claimGoogleClickLookup.mockResolvedValue(false),
    ],
    [
      "the workspace has no Google Ads",
      () => mocks.hasIntegration.mockResolvedValue(false),
    ],
  ])("does nothing when %s", async (_name, arrange) => {
    arrange()

    await run()

    expect(mocks.runChannelHandler).not.toHaveBeenCalled()
    expect(mocks.updateTrackingAtomic).not.toHaveBeenCalled()
    expect(mocks.markGoogleClickLookupDone).not.toHaveBeenCalled()
  })

  test("a workspace with a tracking link on the inbox but no Google Ads reads the profile once and records the link click, without a Google click", async () => {
    mocks.hasIntegration.mockResolvedValue(false)
    mocks.hasLinkOnInbox.mockResolvedValue(true)
    mocks.runChannelHandler.mockResolvedValue({
      sourceId: "zalo-user-1",
      referral: lookedUp,
      trackingLinkRef: "at_15",
    })

    await run()

    expect(mocks.hasLinkOnInbox).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      inboxId: "inbox-1",
    })
    expect(mocks.runChannelHandler).toHaveBeenCalledTimes(1)
    expect(mocks.updateTrackingAtomic).not.toHaveBeenCalled()
    expect(mocks.recordLookedUpClick).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      contactId: "contact-1",
      contactInboxId: "ci-1",
      inboxId: "inbox-1",
      channel: "zalo",
      ref: "at_15",
    })
    expect(mocks.markGoogleClickLookupDone).toHaveBeenCalledWith("ci-1")
  })

  test("with both readers, one profile call feeds the Google click and the link click", async () => {
    mocks.hasLinkOnInbox.mockResolvedValue(true)
    mocks.runChannelHandler.mockResolvedValue({
      sourceId: "zalo-user-1",
      referral: lookedUp,
      trackingLinkRef: "at_15",
    })

    await run()

    expect(mocks.runChannelHandler).toHaveBeenCalledTimes(1)
    expect(mocks.updateTrackingAtomic).toHaveBeenCalledTimes(1)
    expect(mocks.recordLookedUpClick).toHaveBeenCalledTimes(1)
  })

  test("no tracking ref on the profile records nothing and still closes the session", async () => {
    mocks.hasLinkOnInbox.mockResolvedValue(true)

    await run()

    expect(mocks.recordLookedUpClick).not.toHaveBeenCalled()
    expect(mocks.markGoogleClickLookupDone).toHaveBeenCalledWith("ci-1")
  })

  test("a link click that could not be recorded leaves the session open for a retry", async () => {
    mocks.hasLinkOnInbox.mockResolvedValue(true)
    mocks.runChannelHandler.mockResolvedValue({
      sourceId: "zalo-user-1",
      trackingLinkRef: "at_15",
    })
    mocks.recordLookedUpClick.mockRejectedValue(
      new Error(
        `Failed query: insert ... params: ["ci-1","at_15","Secret ad"]`,
      ),
    )

    await expect(run()).resolves.toBeUndefined()

    expect(mocks.markGoogleClickLookupDone).not.toHaveBeenCalled()
    expect(mocks.warn).toHaveBeenCalledTimes(1)
    // Only the error type and approved ids: never the message or its SQL.
    expect(mocks.warn).toHaveBeenCalledWith(
      { errName: "Error", contactInboxId: "ci-1", channel: "zalo" },
      expect.any(String),
    )
    expect(JSON.stringify(mocks.warn.mock.calls)).not.toContain("Secret ad")
  })

  test("reads the workspace only after winning the claim (one read per attempt window)", async () => {
    mocks.claimGoogleClickLookup.mockResolvedValue(false)

    await run()

    expect(mocks.hasIntegration).not.toHaveBeenCalled()
    expect(mocks.hasLinkOnInbox).not.toHaveBeenCalled()
  })

  test("does not re-store the click already on the contact inbox, and marks the session done", async () => {
    await run({ gclid: GCLID })

    expect(mocks.updateTrackingAtomic).not.toHaveBeenCalled()
    expect(mocks.markGoogleClickLookupDone).toHaveBeenCalledWith("ci-1")
  })

  test("stores a different click than the one on file", async () => {
    await run({ gclid: "OTHEROTHER1234567890" })

    expect(mocks.updateTrackingAtomic).toHaveBeenCalledTimes(1)
  })

  test("marks the session done when the channel knows no click", async () => {
    mocks.runChannelHandler.mockResolvedValue({ sourceId: "zalo-user-1" })

    await run()

    expect(mocks.updateTrackingAtomic).not.toHaveBeenCalled()
    expect(mocks.markGoogleClickLookupDone).toHaveBeenCalledWith("ci-1")
  })

  test("only the claim winner reads the profile", async () => {
    mocks.claimGoogleClickLookup
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false)

    await Promise.all([run(), run()])

    expect(mocks.runChannelHandler).toHaveBeenCalledTimes(1)
  })

  test.each([
    [
      "the channel call",
      () => mocks.runChannelHandler.mockRejectedValue(new Error("timeout")),
    ],
    [
      "the context resolution",
      () => mocks.resolveContext.mockRejectedValue(new Error("no integration")),
    ],
    [
      "the workspace check",
      () => mocks.hasIntegration.mockRejectedValue(new Error("db down")),
    ],
  ])("does not throw and logs when %s fails, leaving the session open for a retry", async (_name, arrange) => {
    arrange()

    await expect(run()).resolves.toBeUndefined()

    expect(mocks.markGoogleClickLookupDone).not.toHaveBeenCalled()
    expect(mocks.warn).toHaveBeenCalledWith(
      expect.objectContaining({
        err: expect.anything(),
        contactInboxId: "ci-1",
      }),
      expect.any(String),
    )
  })

  test("a failed save leaves the session open and logs only the error type, never its text", async () => {
    mocks.updateTrackingAtomic.mockRejectedValue(
      new Error(`Failed query: update ... params: {"gclid":"${GCLID}"}`),
    )

    await run()

    expect(mocks.markGoogleClickLookupDone).not.toHaveBeenCalled()
    expect(mocks.warn).toHaveBeenCalledWith(
      { errName: "Error", contactInboxId: "ci-1", channel: "zalo" },
      expect.any(String),
    )
    expect(JSON.stringify(mocks.warn.mock.calls)).not.toContain(GCLID)
  })
})

describe("persistNewContactGoogleClick", () => {
  const created = contactInbox()

  beforeEach(() => {
    vi.clearAllMocks()
    mocks.updateTrackingAtomic.mockReset()
    mocks.hasIntegration.mockResolvedValue(true)
    mocks.hasLinkOnInbox.mockResolvedValue(false)
    // An earlier describe makes it reject; do not leak that here.
    mocks.recordLookedUpClick.mockReset()
  })

  test("saves the click read at creation, then closes the session", async () => {
    await persistNewContactGoogleClick({
      inbox,
      contactInbox: created,
      referral: lookedUp,
      trackingLinkRef: null,
    })

    expect(mocks.updateTrackingAtomic).toHaveBeenCalledWith(expectedTracking)
    expect(mocks.markGoogleClickLookupDone).toHaveBeenCalledWith("ci-1")
  })

  test("closes the session of a contact that had no click", async () => {
    await persistNewContactGoogleClick({
      inbox,
      contactInbox: created,
      referral: null,
      trackingLinkRef: null,
    })

    expect(mocks.updateTrackingAtomic).not.toHaveBeenCalled()
    expect(mocks.markGoogleClickLookupDone).toHaveBeenCalledWith("ci-1")
  })

  test("a failed save leaves the session open and never logs the click id", async () => {
    mocks.updateTrackingAtomic.mockRejectedValue(
      new Error(`Failed query: params: {"gclid":"${GCLID}"}`),
    )

    await persistNewContactGoogleClick({
      inbox,
      contactInbox: created,
      referral: lookedUp,
      trackingLinkRef: null,
    })

    expect(mocks.markGoogleClickLookupDone).not.toHaveBeenCalled()
    expect(JSON.stringify(mocks.warn.mock.calls)).not.toContain(GCLID)
  })

  test("writes no marker for a workspace without Google Ads", async () => {
    mocks.hasIntegration.mockResolvedValue(false)

    await persistNewContactGoogleClick({
      inbox,
      contactInbox: created,
      referral: lookedUp,
      trackingLinkRef: null,
    })

    expect(mocks.updateTrackingAtomic).toHaveBeenCalledTimes(1)
    expect(mocks.markGoogleClickLookupDone).not.toHaveBeenCalled()
  })

  test("records the link click read at creation and closes the session, even without Google Ads", async () => {
    mocks.hasIntegration.mockResolvedValue(false)
    mocks.hasLinkOnInbox.mockResolvedValue(true)

    await persistNewContactGoogleClick({
      inbox,
      contactInbox: created,
      referral: null,
      trackingLinkRef: "at_15",
    })

    expect(mocks.recordLookedUpClick).toHaveBeenCalledWith(
      expect.objectContaining({ contactInboxId: "ci-1", ref: "at_15" }),
    )
    expect(mocks.markGoogleClickLookupDone).toHaveBeenCalledWith("ci-1")
  })

  test("a failed link click save logs only the error type and leaves the session open", async () => {
    mocks.hasLinkOnInbox.mockResolvedValue(true)
    mocks.recordLookedUpClick.mockRejectedValue(
      new Error(`Failed query: insert ... params: ["Secret ad"]`),
    )

    await persistNewContactGoogleClick({
      inbox,
      contactInbox: created,
      referral: null,
      trackingLinkRef: "at_15",
    })

    expect(mocks.markGoogleClickLookupDone).not.toHaveBeenCalled()
    expect(mocks.warn).toHaveBeenCalledWith(
      { errName: "Error", contactInboxId: "ci-1", channel: "zalo" },
      expect.any(String),
    )
    expect(JSON.stringify(mocks.warn.mock.calls)).not.toContain("Secret ad")
  })

  test("a tracking ref on an inbox without a link records nothing", async () => {
    await persistNewContactGoogleClick({
      inbox,
      contactInbox: created,
      referral: null,
      trackingLinkRef: "at_15",
    })

    expect(mocks.recordLookedUpClick).not.toHaveBeenCalled()
  })

  test("does nothing for a channel whose click is not a profile lookup", async () => {
    await persistNewContactGoogleClick({
      inbox: { ...inbox, channel: "messenger" } as InboxModel,
      contactInbox: created,
      referral: lookedUp,
      trackingLinkRef: null,
    })

    expect(mocks.updateTrackingAtomic).not.toHaveBeenCalled()
    expect(mocks.hasIntegration).not.toHaveBeenCalled()
  })

  test("never throws when the workspace check fails", async () => {
    mocks.hasIntegration.mockRejectedValue(new Error("db down"))

    await expect(
      persistNewContactGoogleClick({
        inbox,
        contactInbox: created,
        referral: null,
        trackingLinkRef: null,
      }),
    ).resolves.toBeUndefined()
    expect(mocks.warn).toHaveBeenCalledTimes(1)
  })
})
