// @vitest-environment node

/**
 * Lead status signals on the production service functions, against real PostgreSQL: the signal
 * made by a status change (frozen, once per stage, undone during the hold), the sender (hand-off
 * to the Google Ads conversion table, admission, expiry, refusals), the mirror of the network's
 * record, the retry and the erasure. Needs a database of its own; skipped without DATABASE_URL.
 */

import {
  contactInboxModel,
  contactModel,
  facebookLeadAdsLeadModel,
  inboxModel,
  integrationGoogleAdsModel,
  integrationModel,
  userModel,
  workspaceModel,
} from "@chatbotx.io/database/schema"
import { createId } from "@chatbotx.io/utils"
import { afterAll, beforeEach, describe, expect, test, vi } from "vitest"
import { createThrowawayDatabase } from "../helpers/throwaway-database"

const enqueueSend = vi.hoisted(() => vi.fn())
vi.mock("../../src/google-ads/send-queue", () => ({
  enqueueSend,
  isSendJobLive: vi.fn(),
  sendJobId: vi.fn(),
}))
const admitSignal = vi.hoisted(() => vi.fn())
vi.mock("../../src/ads-sync/admission", () => ({ admitSignal }))

const serverUrl = (() => {
  const url = process.env.DATABASE_URL
  try {
    return url && new URL(url).port !== "1" ? url : null
  } catch {
    return null
  }
})()
const throwaway = serverUrl
  ? await createThrowawayDatabase(serverUrl, "lead_signals")
  : null
if (throwaway) {
  process.env.DATABASE_URL = throwaway.url
}

const TRANSACTION_ID = /^gads-v2-111-/
const ACCOUNT = "1234567890"
const CONVERSION_ACCOUNT = "9876543210"
const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE
const CLICK_ID = "Cj0KCQiA-test-click-id-0001"

const action = (id: string, name: string) => ({
  id,
  resourceName: `customers/${CONVERSION_ACCOUNT}/conversionActions/${id}`,
  name,
  category: "QUALIFIED_LEAD",
  status: "ENABLED",
  countingType: "ONE_PER_CLICK",
  clickThroughLookbackWindowDays: 30,
})

describe.skipIf(!throwaway)("lead signals (production paths)", async () => {
  const { db, sql } = await import("@chatbotx.io/database/client")
  const { adsLeadService } = await import("../../src/ads-lead/leads")
  const { adsLeadSignalDestinationService } = await import(
    "../../src/ads-lead-signal/destinations"
  )
  const { adsLeadSignalService } = await import(
    "../../src/ads-lead-signal/service"
  )
  const { processSignal, runLeadSignalSweep, settleHandedOffSignals } =
    await import("../../src/ads-lead-signal/sender")
  const { integrationGoogleAdsService } = await import(
    "../../src/integration-google-ads/service"
  )
  const { adsLeadSignalRepository } = await import(
    "@chatbotx.io/database/repositories/ads-lead"
  )
  const { adsLeadRetentionRepository } = await import(
    "@chatbotx.io/database/repositories/ads-lead"
  )

  const actor = { scope: "token:test", userId: null, via: "api" as const }
  let workspaceId: string
  let conversionCustomerId = CONVERSION_ACCOUNT

  const rows = async (text: ReturnType<typeof sql>) =>
    (await db.execute<Record<string, unknown>>(text)).rows

  const connectGoogle = async () => {
    const [integration] = await db
      .insert(integrationModel)
      .values({ workspaceId, integrationType: "google-ads" })
      .returning({ id: integrationModel.id })
    const [google] = await db
      .insert(integrationGoogleAdsModel)
      .values({
        workspaceId,
        integrationId: integration?.id as string,
        auth: {},
        customerId: ACCOUNT,
        descriptiveName: "Shop account",
        conversionCustomerId: CONVERSION_ACCOUNT,
        conversionActions: [action("111", "Qualified"), action("222", "Won")],
        conversionActionsSyncedAt: new Date(),
      })
      .returning()
    const row = google as NonNullable<typeof google>
    vi.spyOn(integrationGoogleAdsService, "getSetup").mockImplementation(
      async () =>
        ({
          integration: { ...row, conversionCustomerId },
          connection: undefined,
          readiness: "ready",
        }) as never,
    )
  }

  const chooseStages = (
    stages: Record<string, { conversionActionId: string } | null> = {
      qualified: { conversionActionId: "111" },
      converted: { conversionActionId: "222" },
    },
  ) =>
    adsLeadSignalDestinationService.set({
      workspaceId,
      userId: null,
      network: "google",
      adAccountId: ACCOUNT,
      stages,
    })

  const makeLead = async (
    overrides: Partial<typeof facebookLeadAdsLeadModel.$inferInsert> = {},
  ) => {
    const id = createId()
    await db.insert(facebookLeadAdsLeadModel).values({
      id,
      workspaceId,
      network: "google",
      leadgenId: `lead-${id}`,
      state: "ready",
      source: "form",
      status: "new",
      version: 0,
      engineProtocol: 6,
      isTest: false,
      clickId: CLICK_ID,
      submittedAt: new Date(Date.now() - 2 * DAY),
      receivedAt: new Date(),
      route: {
        integrationType: "google-ads",
        integrationIdentifier: ACCOUNT,
        pageId: ACCOUNT,
        formId: "555",
      },
      ...overrides,
    })
    return id
  }

  const setStatus = (
    leadId: string,
    status: "new" | "inProgress" | "qualified" | "converted" | "lost",
  ) => adsLeadService.setStatus({ workspaceId, actor, leadId, status })

  const signalsOf = (leadId: string) =>
    rows(sql`
      SELECT "id"::text AS "id", "stage", "state", "reason", "value"::text AS "value", "currency",
        "attempts", "nextAttemptAt", "eventTime", "destination", "clickId", "deliveryRef"::text AS "deliveryRef"
      FROM "AdsLeadSignal" WHERE "leadId" = ${leadId}::bigint ORDER BY "id"
    `)
  const eventsOf = (leadId: string) =>
    rows(sql`
      SELECT event."id"::text AS "id", event."status"::text AS "status", event."source"::text AS "source",
        event."transactionId", event."clickId", event."value"::text AS "value", event."channel"
      FROM "GoogleAdsConversionEvent" AS event
      JOIN "AdsLeadSignal" AS signal ON signal."deliveryRef" = event."id"
      WHERE signal."leadId" = ${leadId}::bigint
    `)
  const afterHold = () => new Date(Date.now() + 2 * MINUTE)

  beforeEach(async () => {
    vi.restoreAllMocks()
    enqueueSend.mockReset()
    admitSignal.mockReset()
    admitSignal.mockResolvedValue({ admitted: true })
    conversionCustomerId = CONVERSION_ACCOUNT
    const suffix = `${Date.now()}-${Math.random()}`
    const [user] = await db
      .insert(userModel)
      .values({ email: `lead-signals-${suffix}@example.test` })
      .returning({ id: userModel.id })
    const [workspace] = await db
      .insert(workspaceModel)
      .values({ name: `lead-signals-${suffix}`, ownerId: user?.id as string })
      .returning({ id: workspaceModel.id })
    workspaceId = workspace?.id as string
    await db.execute(sql`
      UPDATE "AdsLeadRollout" SET "mode" = 'receipts', "hold" = false, "quietUntil" = NULL,
        "backfillDoneAt" = now(),
        "capabilities" = '{"receiptAcceptance":1,"processing":2,"maintenance":1}'::jsonb
      WHERE "id" = 1
    `)
    await connectGoogle()
  })

  afterAll(async () => {
    await throwaway?.drop()
  })

  test("a status change writes one frozen signal that waits out the undo hold, and the first destination raises the floors", async () => {
    await chooseStages()
    const floors = await rows(
      sql`SELECT "capabilities" FROM "AdsLeadRollout" WHERE "id" = 1`,
    )
    expect(floors[0]?.capabilities).toMatchObject({
      processing: 6,
      maintenance: 6,
    })
    const leadId = await makeLead()
    await adsLeadService.setValue({
      workspaceId,
      actor,
      leadId,
      value: "1250000",
      currency: "VND",
    })
    const before = Date.now()
    await setStatus(leadId, "qualified")

    const [signal] = await signalsOf(leadId)
    expect(signal).toMatchObject({
      stage: "qualified",
      state: "pending",
      value: "1250000.000000",
      currency: "VND",
      clickId: CLICK_ID,
      destination: {
        conversionActionId: "111",
        customerId: ACCOUNT,
        conversionCustomerId: CONVERSION_ACCOUNT,
      },
    })
    const due = new Date(signal?.nextAttemptAt as string).getTime()
    expect(due - before).toBeGreaterThanOrEqual(59_000)
    expect(due - before).toBeLessThan(65_000)

    // Still inside the hold: nothing is handed over.
    await processSignal(signal?.id as string, new Date())
    expect(await eventsOf(leadId)).toHaveLength(0)
    expect((await signalsOf(leadId))[0]?.state).toBe("pending")
  })

  test("a later value edit never rewrites a signal, and a value-only change makes none", async () => {
    await chooseStages()
    const leadId = await makeLead()
    await setStatus(leadId, "qualified")
    await adsLeadService.setValue({
      workspaceId,
      actor,
      leadId,
      value: "999",
      currency: "VND",
    })
    const signals = await signalsOf(leadId)
    expect(signals).toHaveLength(1)
    expect(signals[0]?.value).toBeNull()
    const other = await makeLead()
    await adsLeadService.setValue({
      workspaceId,
      actor,
      leadId: other,
      value: "5",
      currency: "VND",
    })
    expect(await signalsOf(other)).toHaveLength(0)
  })

  test("going back during the hold takes the signal back, going forward keeps it, and a stage is made once per lead", async () => {
    await chooseStages()
    const leadId = await makeLead()
    await setStatus(leadId, "qualified")
    await setStatus(leadId, "inProgress")
    await setStatus(leadId, "qualified")
    expect((await signalsOf(leadId)).map(({ state }) => state)).toEqual([
      "cancelled",
      "pending",
    ])

    await setStatus(leadId, "converted")
    expect(
      (await signalsOf(leadId)).map(({ stage, state }) => `${stage}:${state}`),
    ).toEqual(["qualified:cancelled", "qualified:pending", "converted:pending"])

    // Both go out; flipping around afterwards writes no second signal of a used stage.
    const now = afterHold()
    for (const signal of await signalsOf(leadId)) {
      await processSignal(signal.id as string, now)
    }
    await setStatus(leadId, "qualified")
    await setStatus(leadId, "inProgress")
    await setStatus(leadId, "qualified")
    await setStatus(leadId, "converted")
    const live = (await signalsOf(leadId)).filter(
      ({ state }) => state !== "cancelled",
    )
    expect(live.map(({ stage, state }) => `${stage}:${state}`)).toEqual([
      "qualified:handedOff",
      "converted:handedOff",
    ])
    expect(await eventsOf(leadId)).toHaveLength(2)
  })

  test("concurrent flaps still leave one signal per stage and one conversion", async () => {
    await chooseStages()
    const leadId = await makeLead()
    const flips = ["qualified", "inProgress"] as const
    await Promise.all(
      Array.from({ length: 12 }, (_, index) =>
        setStatus(leadId, flips[index % 2] as "qualified" | "inProgress"),
      ),
    )
    await setStatus(leadId, "qualified")
    const live = (await signalsOf(leadId)).filter(
      ({ state }) => state !== "cancelled",
    )
    expect(live).toHaveLength(1)
    await Promise.all(
      Array.from({ length: 4 }, () =>
        processSignal(live[0]?.id as string, afterHold()),
      ),
    )
    expect(await eventsOf(leadId)).toHaveLength(1)
  })

  test("the hand-off is one Google Ads conversion whose id comes from the signal, queued after commit and never made twice", async () => {
    await chooseStages()
    const leadId = await makeLead()
    await setStatus(leadId, "qualified")
    const [signal] = await signalsOf(leadId)
    await processSignal(signal?.id as string, afterHold())

    const [event] = await eventsOf(leadId)
    expect(event).toMatchObject({
      status: "pending",
      source: "lead",
      channel: "api",
      clickId: CLICK_ID,
    })
    expect(String(event?.transactionId)).toMatch(TRANSACTION_ID)
    const handedOff = (await signalsOf(leadId))[0]
    expect(handedOff).toMatchObject({
      state: "handedOff",
      deliveryRef: event?.id,
    })
    expect(enqueueSend).toHaveBeenCalledTimes(1)

    // A second pass over the same signal finds nothing due.
    await processSignal(signal?.id as string, afterHold())
    expect(await eventsOf(leadId)).toHaveLength(1)
    expect(enqueueSend).toHaveBeenCalledTimes(1)
  })

  test("a signal older than seven days expires, it never fails", async () => {
    await chooseStages()
    const leadId = await makeLead()
    await setStatus(leadId, "qualified")
    const [signal] = await signalsOf(leadId)
    const eventTime = new Date(signal?.eventTime as string).getTime()

    await processSignal(
      signal?.id as string,
      new Date(eventTime + 7 * DAY + 1000),
    )

    expect((await signalsOf(leadId))[0]).toMatchObject({
      state: "expired",
      reason: "tooOld",
    })
    expect(await eventsOf(leadId)).toHaveLength(0)
    expect(admitSignal).not.toHaveBeenCalled()
  })

  test("a closed admission makes the signal wait, not fail", async () => {
    await chooseStages()
    const leadId = await makeLead()
    await setStatus(leadId, "qualified")
    const [signal] = await signalsOf(leadId)
    admitSignal.mockResolvedValue({
      admitted: false,
      reason: "storeUnavailable",
      retryAfterSeconds: 60,
    })
    const now = afterHold()

    await processSignal(signal?.id as string, now)

    const waiting = (await signalsOf(leadId))[0]
    expect(waiting).toMatchObject({
      state: "pending",
      attempts: 0,
      reason: "temporaryError",
    })
    expect(new Date(waiting?.nextAttemptAt as string).getTime()).toBe(
      now.getTime() + 60_000,
    )
    expect(await eventsOf(leadId)).toHaveLength(0)

    // The budget opens: the same signal goes out.
    admitSignal.mockResolvedValue({ admitted: true })
    await processSignal(signal?.id as string, new Date(now.getTime() + 61_000))
    expect((await signalsOf(leadId))[0]?.state).toBe("handedOff")
  })

  test("a lead without a click id is skipped, and a changed Google Ads account fails with a fix, then retries after it is saved again", async () => {
    await chooseStages()
    const noClick = await makeLead({ clickId: null })
    await setStatus(noClick, "qualified")
    await processSignal(
      (await signalsOf(noClick))[0]?.id as string,
      afterHold(),
    )
    expect((await signalsOf(noClick))[0]).toMatchObject({
      state: "skipped",
      reason: "noClickId",
    })

    const leadId = await makeLead()
    await setStatus(leadId, "qualified")
    conversionCustomerId = "5555555555"
    const [signal] = await signalsOf(leadId)
    await processSignal(signal?.id as string, afterHold())
    expect((await signalsOf(leadId))[0]).toMatchObject({
      state: "failed",
      reason: "accountChanged",
    })
    expect(await eventsOf(leadId)).toHaveLength(0)

    // Back to the account it was judged against: the retry hands it over.
    conversionCustomerId = CONVERSION_ACCOUNT
    await adsLeadSignalService.retry({
      workspaceId,
      signalId: signal?.id as string,
    })
    await processSignal(signal?.id as string, afterHold())
    expect((await signalsOf(leadId))[0]?.state).toBe("handedOff")
  })

  test("a test lead, a conversation lead and a network that cannot send make no signal", async () => {
    await chooseStages()
    const test = await makeLead({ isTest: true })
    await setStatus(test, "qualified")
    expect(await signalsOf(test)).toHaveLength(0)

    const conversation = await makeLead({
      source: "conversation",
      network: "none",
      conversationRef: "none",
      touchKey: "none",
      occurrence: 1,
    })
    await setStatus(conversation, "qualified")
    expect(await signalsOf(conversation)).toHaveLength(0)

    const meta = await makeLead({ network: "meta" })
    await setStatus(meta, "qualified")
    expect(await signalsOf(meta)).toHaveLength(0)
  })

  test("the network's own record settles the signal, and a failed one is redriven under the same conversion", async () => {
    await chooseStages()
    const leadId = await makeLead()
    await setStatus(leadId, "qualified")
    const [signal] = await signalsOf(leadId)
    await processSignal(signal?.id as string, afterHold())
    const [event] = await eventsOf(leadId)
    const later = new Date(Date.now() + 11 * MINUTE)

    // Still being sent: the signal keeps waiting on it.
    await settleHandedOffSignals(later)
    expect((await signalsOf(leadId))[0]?.state).toBe("handedOff")

    await db.execute(sql`
      UPDATE "GoogleAdsConversionEvent" SET "status" = 'failed', "failureStage" = 'delivery', "error" = 'Google refused'
      WHERE "id" = ${event?.id as string}::bigint
    `)
    await settleHandedOffSignals(new Date(later.getTime() + 11 * MINUTE))
    expect((await signalsOf(leadId))[0]).toMatchObject({
      state: "failed",
      reason: "rejected",
    })

    await adsLeadSignalService.retry({
      workspaceId,
      signalId: signal?.id as string,
    })
    expect((await signalsOf(leadId))[0]?.state).toBe("handedOff")
    expect(await eventsOf(leadId)).toHaveLength(1)
    expect((await eventsOf(leadId))[0]?.status).toBe("pending")

    await db.execute(sql`
      UPDATE "GoogleAdsConversionEvent" SET "status" = 'processed', "requestId" = 'r1', "sentAt" = now()
      WHERE "id" = ${event?.id as string}::bigint
    `)
    await settleHandedOffSignals(new Date(Date.now() + 30 * MINUTE))
    expect((await signalsOf(leadId))[0]).toMatchObject({ state: "sent" })
    await expect(
      adsLeadSignalService.retry({
        workspaceId,
        signalId: signal?.id as string,
      }),
    ).rejects.toMatchObject({ code: "adsLeadSignalNotRetryable" })
  })

  test("erasing a lead takes back what waits, scrubs the click everywhere and fails what Google was not given yet", async () => {
    await chooseStages()
    const waiting = await makeLead()
    await setStatus(waiting, "qualified")
    const handed = await makeLead()
    await setStatus(handed, "qualified")
    await processSignal((await signalsOf(handed))[0]?.id as string, afterHold())

    await adsLeadService.erase({ workspaceId, leadId: waiting })
    await adsLeadService.erase({ workspaceId, leadId: handed })

    expect((await signalsOf(waiting))[0]).toMatchObject({
      state: "cancelled",
      clickId: null,
    })
    const [event] = await eventsOf(handed)
    expect(event).toMatchObject({ status: "failed", clickId: "erased-lead" })
    const [leadRow] = await rows(
      sql`SELECT "clickId" FROM "FacebookLeadAdsLead" WHERE "id" = ${handed}::bigint`,
    )
    expect(leadRow?.clickId).toBeNull()
    await settleHandedOffSignals(new Date(Date.now() + 30 * MINUTE))
    expect((await signalsOf(handed))[0]).toMatchObject({
      state: "failed",
      reason: "erased",
      clickId: null,
    })
    await expect(
      adsLeadSignalService.retry({
        workspaceId,
        signalId: (await signalsOf(handed))[0]?.id as string,
      }),
    ).rejects.toMatchObject({ code: "adsLeadSignalLeadErased" })
  })

  test("the destination refuses a network that cannot send, another account, an action that cannot receive and one action for two stages, and dropping a stage takes its waiting signals back", async () => {
    await expect(
      adsLeadSignalDestinationService.set({
        workspaceId,
        userId: null,
        network: "meta",
        adAccountId: "act_1",
        stages: { qualified: { conversionActionId: "1" } },
      }),
    ).rejects.toMatchObject({ code: "adsLeadSignalNetworkNotAvailable" })
    await expect(
      adsLeadSignalDestinationService.set({
        workspaceId,
        userId: null,
        network: "google",
        adAccountId: "42",
        stages: { qualified: { conversionActionId: "111" } },
      }),
    ).rejects.toMatchObject({ code: "adsLeadSignalAccountNotConnected" })
    await expect(
      chooseStages({ qualified: { conversionActionId: "999" } }),
    ).rejects.toMatchObject({ code: "adsLeadSignalActionNotUsable" })
    await expect(
      chooseStages({
        qualified: { conversionActionId: "111" },
        converted: { conversionActionId: "111" },
      }),
    ).rejects.toMatchObject({ code: "adsLeadSignalSameActionForStages" })
    await expect(
      chooseStages({ new: { conversionActionId: "111" } }),
    ).rejects.toMatchObject({ code: "adsLeadSignalStageNotSupported" })

    await chooseStages()
    const leadId = await makeLead()
    await setStatus(leadId, "qualified")
    await chooseStages({ converted: { conversionActionId: "222" } })
    expect((await signalsOf(leadId))[0]?.state).toBe("cancelled")

    const listed = await adsLeadSignalDestinationService.list({ workspaceId })
    expect(
      listed.destinations.map(({ network, availability }) => [
        network,
        availability.available,
      ]),
    ).toEqual([
      ["google", true],
      ["meta", false],
      ["tiktok", false],
    ])
    expect(listed.destinations[0]?.stages.converted?.conversionActionName).toBe(
      "Won",
    )
  })

  test("the sweep settles and sends in one run, and the signals list says how the lead's account is set up", async () => {
    await chooseStages()
    const leadId = await makeLead()
    await setStatus(leadId, "converted")
    const listed = await adsLeadSignalService.list({
      workspaceId,
      leadId,
      limit: 20,
    })
    expect(listed.items).toHaveLength(1)
    expect(listed.setup).toMatchObject({
      network: "google",
      configuredStages: ["qualified", "converted"],
    })

    // The clock of the sweep is past the hold.
    const result = await runLeadSignalSweep(() => Date.now() + 2 * MINUTE)
    // The sweep serves every workspace of the database, so other tests' signals count too.
    expect(result.processed).toBeGreaterThanOrEqual(1)
    expect((await signalsOf(leadId))[0]?.state).toBe("handedOff")
  })

  describe("the consent the conversion is uploaded with", () => {
    const setConsent = async (consent: Record<string, unknown>) => {
      await db.execute(sql`
        INSERT INTO "GoogleAdsSettings" ("id", "workspaceId", "settings")
        VALUES (${createId()}::bigint, ${workspaceId}::bigint, ${JSON.stringify({ version: 1, consent })}::jsonb)
        ON CONFLICT ("workspaceId") DO UPDATE SET "settings" = EXCLUDED."settings"
      `)
    }
    const variable = (template: string) => ({ type: "variable", template })
    const makeContact = async () => {
      const [contact] = await db
        .insert(contactModel)
        .values({ workspaceId, name: "A lead" })
        .returning({ id: contactModel.id })
      return contact?.id as string
    }
    const qualified = async (contactId?: string) => {
      await chooseStages()
      const leadId = await makeLead(contactId ? { contactId } : {})
      await setStatus(leadId, "qualified")
      return { leadId, signalId: (await signalsOf(leadId))[0]?.id as string }
    }
    const sentConsent = async (leadId: string) => {
      const [row] = await rows(sql`
        SELECT event."options"->'consent' AS "consent" FROM "GoogleAdsConversionEvent" AS event
        JOIN "AdsLeadSignal" AS signal ON signal."deliveryRef" = event."id"
        WHERE signal."leadId" = ${leadId}::bigint
      `)
      return row?.consent
    }

    test("a fixed granted setting is handed off with it", async () => {
      await setConsent({
        adUserData: { type: "granted" },
        adPersonalization: { type: "denied" },
      })
      const { leadId, signalId } = await qualified()

      await processSignal(signalId, afterHold())

      expect((await signalsOf(leadId))[0]?.state).toBe("handedOff")
      expect(await sentConsent(leadId)).toMatchObject({
        adUserData: { status: "granted", source: "fixed" },
        adPersonalization: { status: "denied", source: "fixed" },
      })
    })

    test("a variable source is read from the lead's contact and the value it gives is uploaded", async () => {
      await setConsent({
        adUserData: variable("{{ads_consent}}"),
        adPersonalization: { type: "notProvided" },
      })
      const { leadId, signalId } = await qualified(await makeContact())
      const resolveConsentTemplates = vi.fn(async () => ({
        adUserData: "Denied",
      }))

      await processSignal(signalId, afterHold(), { resolveConsentTemplates })

      expect(resolveConsentTemplates).toHaveBeenCalledWith(
        expect.objectContaining({
          templates: { adUserData: "{{ads_consent}}" },
        }),
      )
      expect(await sentConsent(leadId)).toMatchObject({
        adUserData: { status: "denied", source: "variable" },
      })
    })

    test("a variable source with no contact on the lead is never uploaded without it", async () => {
      await setConsent({
        adUserData: variable("{{ads_consent}}"),
        adPersonalization: { type: "granted" },
      })
      const { leadId, signalId } = await qualified()
      const resolveConsentTemplates = vi.fn()

      await processSignal(signalId, afterHold(), { resolveConsentTemplates })

      expect(resolveConsentTemplates).not.toHaveBeenCalled()
      expect((await signalsOf(leadId))[0]).toMatchObject({
        state: "failed",
        reason: "consentInvalid",
      })
      expect(await eventsOf(leadId)).toHaveLength(0)
    })

    test.each([
      ["no resolver", undefined],
      ["a contact with nothing to read it from", async () => null],
      ["an empty field", async () => ({ adUserData: "  " })],
      ["a field that was not filled in", async () => ({ adUserData: "{{x}}" })],
      [
        "a value that is neither granted nor denied",
        async () => ({ adUserData: "maybe" }),
      ],
    ])("a variable source that cannot be read for the lead (%s) is not handed off", async (_label, resolver) => {
      await setConsent({
        adUserData: variable("{{ads_consent}}"),
        adPersonalization: { type: "granted" },
      })
      const { leadId, signalId } = await qualified(await makeContact())

      await processSignal(
        signalId,
        afterHold(),
        resolver ? { resolveConsentTemplates: resolver } : {},
      )

      expect((await signalsOf(leadId))[0]).toMatchObject({
        state: "failed",
        reason: "consentInvalid",
      })
      expect(await eventsOf(leadId)).toHaveLength(0)
    })

    test("settings that cannot be read are not handed off, and a retry after fixing them is", async () => {
      await db.execute(sql`
        INSERT INTO "GoogleAdsSettings" ("id", "workspaceId", "settings")
        VALUES (${createId()}::bigint, ${workspaceId}::bigint, '{"version": 99}'::jsonb)
      `)
      const { leadId, signalId } = await qualified()

      await processSignal(signalId, afterHold())
      expect((await signalsOf(leadId))[0]).toMatchObject({
        state: "failed",
        reason: "consentInvalid",
      })
      expect(await eventsOf(leadId)).toHaveLength(0)

      await setConsent({
        adUserData: { type: "granted" },
        adPersonalization: { type: "granted" },
      })
      await adsLeadSignalService.retry({ workspaceId, signalId })
      await processSignal(signalId, afterHold())

      expect((await signalsOf(leadId))[0]?.state).toBe("handedOff")
    })
  })

  test("the conversation a lead's consent is read from is the one with the latest message, read fresh", async () => {
    const { contactInboxService } = await import(
      "../../src/contact-inbox/service"
    )
    const [contact] = await db
      .insert(contactModel)
      .values({ workspaceId, name: "Reader" })
      .returning({ id: contactModel.id })
    const contactId = contact?.id as string
    const makeInbox = async (label: string, lastMessageAt: Date | null) => {
      const [inbox] = await db
        .insert(inboxModel)
        .values({
          workspaceId,
          name: label,
          channel: "webchat",
          sourceId: `${label}-${workspaceId}`,
        })
        .returning({ id: inboxModel.id })
      const [row] = await db
        .insert(contactInboxModel)
        .values({
          contactId,
          originalContactId: contactId,
          inboxId: inbox?.id as string,
          channel: "webchat",
          source: "webchat",
          sourceId: `${label}-${contactId}`,
          lastMessageAt,
        })
        .returning({ id: contactInboxModel.id })
      return { inboxId: inbox?.id as string, id: row?.id as string }
    }
    await expect(
      contactInboxService.findRecentByContactIdFresh({
        workspaceId,
        contactId,
      }),
    ).resolves.toBeUndefined()
    // The older id is the one that spoke last.
    const quiet = await makeInbox("quiet", new Date("2026-12-01T00:00:00Z"))
    const active = await makeInbox("active", new Date("2026-12-20T00:00:00Z"))
    const newest = await makeInbox("newest", null)
    expect(active.id < newest.id && quiet.id < active.id).toBe(true)
    const latest = await contactInboxService.findRecentByContactIdFresh({
      workspaceId,
      contactId,
    })
    expect(latest?.id).toBe(active.id)

    // A conversation that is gone does not count, even where a cache would still list it.
    await db.execute(
      sql`DELETE FROM "ContactInbox" WHERE "id" = ${active.id}::bigint`,
    )
    expect(
      (
        await contactInboxService.findRecentByContactIdFresh({
          workspaceId,
          contactId,
        })
      )?.id,
    ).toBe(quiet.id)
    // Another workspace's contact is never read.
    await expect(
      contactInboxService.findRecentByContactIdFresh({
        workspaceId: "1",
        contactId,
      }),
    ).resolves.toBeUndefined()
  })

  test("a retry that rolled back never brings back a signal that was undone or finished", async () => {
    await chooseStages()
    const leadId = await makeLead()
    await setStatus(leadId, "qualified")
    const [signal] = await signalsOf(leadId)
    await setStatus(leadId, "inProgress")
    expect((await signalsOf(leadId))[0]?.state).toBe("cancelled")

    // The error path of a sender that lost the race to an undo.
    await db.transaction((tx) =>
      adsLeadSignalRepository.backoffAfterError(
        { id: signal?.id as string, now: new Date(), reason: "temporaryError" },
        tx,
      ),
    )

    expect((await signalsOf(leadId))[0]?.state).toBe("cancelled")
  })

  test("a retry past seven days expires the signal instead of sending it", async () => {
    await chooseStages()
    const leadId = await makeLead()
    await setStatus(leadId, "qualified")
    const [signal] = await signalsOf(leadId)
    await processSignal(signal?.id as string, afterHold())
    const [event] = await eventsOf(leadId)
    await db.execute(sql`
      UPDATE "GoogleAdsConversionEvent" SET "status" = 'failed', "failureStage" = 'delivery', "error" = 'Google refused'
      WHERE "id" = ${event?.id as string}::bigint
    `)
    await settleHandedOffSignals(new Date(Date.now() + 30 * MINUTE))
    expect((await signalsOf(leadId))[0]?.state).toBe("failed")
    await db.execute(sql`
      UPDATE "AdsLeadSignal" SET "eventTime" = now() - interval '8 days' WHERE "id" = ${signal?.id as string}::bigint
    `)

    await expect(
      adsLeadSignalService.retry({
        workspaceId,
        signalId: signal?.id as string,
      }),
    ).rejects.toMatchObject({ code: "adsLeadSignalTooOld" })

    expect((await signalsOf(leadId))[0]).toMatchObject({
      state: "expired",
      reason: "tooOld",
    })
    expect((await eventsOf(leadId))[0]?.status).toBe("failed")
  })

  test("a retry made from the Conversions screen is followed by the signal", async () => {
    await chooseStages()
    const leadId = await makeLead()
    await setStatus(leadId, "qualified")
    const [signal] = await signalsOf(leadId)
    await processSignal(signal?.id as string, afterHold())
    const [event] = await eventsOf(leadId)
    await db.execute(sql`
      UPDATE "GoogleAdsConversionEvent" SET "status" = 'failed', "failureStage" = 'delivery', "error" = 'Google refused'
      WHERE "id" = ${event?.id as string}::bigint
    `)
    await settleHandedOffSignals(new Date(Date.now() + 30 * MINUTE))
    expect((await signalsOf(leadId))[0]?.state).toBe("failed")

    // Retry on the event list: the event is pending again, the signal still says failed.
    await db.execute(sql`
      UPDATE "GoogleAdsConversionEvent" SET "status" = 'pending', "failureStage" = NULL, "error" = NULL
      WHERE "id" = ${event?.id as string}::bigint
    `)
    await settleHandedOffSignals(new Date(Date.now() + 31 * MINUTE))

    expect((await signalsOf(leadId))[0]?.state).toBe("handedOff")
  })

  test("an account that is gone can still be cleared, and what waited for it is taken back", async () => {
    await chooseStages()
    const leadId = await makeLead()
    await setStatus(leadId, "qualified")
    vi.spyOn(integrationGoogleAdsService, "getSetup").mockResolvedValue(null)

    await adsLeadSignalDestinationService.set({
      workspaceId,
      userId: null,
      network: "google",
      adAccountId: ACCOUNT,
      stages: {},
    })

    expect((await signalsOf(leadId))[0]?.state).toBe("cancelled")
    const left = await rows(
      sql`SELECT count(*)::int AS "count" FROM "AdsLeadSignalDestination" WHERE "workspaceId" = ${workspaceId}::bigint`,
    )
    expect(left[0]?.count).toBe(0)
  })

  test("dropping a stage while its lead is being qualified never leaves a signal that still goes out", async () => {
    await chooseStages()
    for (let round = 0; round < 8; round += 1) {
      const leadId = await makeLead()
      await Promise.all([
        setStatus(leadId, "qualified"),
        adsLeadSignalDestinationService.set({
          workspaceId,
          userId: null,
          network: "google",
          adAccountId: ACCOUNT,
          stages: { converted: { conversionActionId: "222" } },
        }),
      ])
      const live = (await signalsOf(leadId)).filter(
        ({ state }) => state !== "cancelled",
      )
      expect(live).toEqual([])
      await chooseStages()
    }
  })

  test("a frozen workspace's signals wait and do not crowd out the others", async () => {
    await chooseStages()
    const leadId = await makeLead()
    await setStatus(leadId, "qualified")
    await db.execute(
      sql`UPDATE "Workspace" SET "scheduledDeletionAt" = now() WHERE "id" = ${workspaceId}::bigint`,
    )
    const clock = Date.now() + 2 * MINUTE

    await runLeadSignalSweep(() => clock)

    const [signal] = await signalsOf(leadId)
    expect(signal?.state).toBe("pending")
    expect(new Date(signal?.nextAttemptAt as string).getTime()).toBeGreaterThan(
      clock + 5 * MINUTE,
    )
    expect(await eventsOf(leadId)).toHaveLength(0)
  })

  test("the conversion of an erased lead cannot be redriven by any entry point", async () => {
    const { googleAdsConversionEventRepository } = await import(
      "@chatbotx.io/database/repositories"
    )
    const { googleAdsConversionService } = await import(
      "../../src/google-ads/service"
    )
    const { retryConversionEvent } = await import(
      "../../src/conversions/retry-event"
    )
    await chooseStages()
    const leadId = await makeLead()
    await setStatus(leadId, "qualified")
    await processSignal((await signalsOf(leadId))[0]?.id as string, afterHold())
    await adsLeadService.erase({ workspaceId, leadId })
    const [event] = await eventsOf(leadId)
    expect(event).toMatchObject({ status: "failed", clickId: "erased-lead" })
    const [row] = await rows(
      sql`SELECT "attempt" FROM "GoogleAdsConversionEvent" WHERE "id" = ${event?.id as string}::bigint`,
    )
    enqueueSend.mockClear()

    // The repository's own redrive (what the sweeper and every retry end in).
    await expect(
      googleAdsConversionEventRepository.redrive({
        id: event?.id as string,
        workspaceId,
        fromStatuses: ["failed"],
        expectedAttempt: Number(row?.attempt),
      }),
    ).resolves.toBeNull()
    // The service retry, and the Conversions screen's retry.
    await expect(
      googleAdsConversionService.retry({
        id: event?.id as string,
        workspaceId,
      }),
    ).resolves.toEqual({ status: "notRetryable" })
    await expect(
      retryConversionEvent({ workspaceId, id: `ga_${event?.id}` }),
    ).rejects.toMatchObject({ data: { reason: "notFailed" } })

    expect((await eventsOf(leadId))[0]?.status).toBe("failed")
    expect(enqueueSend).not.toHaveBeenCalled()
  })

  test("an erased lead's claim is not released back to pending, and the sweep ends a stale one instead of looping on it", async () => {
    const { googleAdsConversionEventRepository } = await import(
      "@chatbotx.io/database/repositories"
    )
    await chooseStages()
    const leadId = await makeLead()
    await setStatus(leadId, "qualified")
    await processSignal((await signalsOf(leadId))[0]?.id as string, afterHold())
    const [event] = await eventsOf(leadId)
    await db.execute(sql`
      UPDATE "GoogleAdsConversionEvent"
      SET "status" = 'sending', "claimToken" = 't1', "claimedAt" = now() - interval '1 hour'
      WHERE "id" = ${event?.id as string}::bigint
    `)
    await adsLeadService.erase({ workspaceId, leadId })

    await expect(
      googleAdsConversionEventRepository.releaseClaim({
        id: event?.id as string,
        workspaceId,
        claimToken: "t1",
        nextAttempt: 1,
      }),
    ).resolves.toBeNull()
    expect((await eventsOf(leadId))[0]?.status).toBe("sending")

    await googleAdsConversionEventRepository.failErasedLeadEvents({
      staleClaimBefore: new Date(Date.now() - 15 * MINUTE),
    })

    expect((await eventsOf(leadId))[0]?.status).toBe("failed")
  })

  test("erasing a lead also replaces the click of a conversion that is being sent", async () => {
    await chooseStages()
    const leadId = await makeLead()
    await setStatus(leadId, "qualified")
    await processSignal((await signalsOf(leadId))[0]?.id as string, afterHold())
    const [event] = await eventsOf(leadId)
    await db.execute(sql`
      UPDATE "GoogleAdsConversionEvent" SET "status" = 'sending', "claimToken" = 't', "claimedAt" = now()
      WHERE "id" = ${event?.id as string}::bigint
    `)

    await adsLeadService.erase({ workspaceId, leadId })

    expect((await eventsOf(leadId))[0]).toMatchObject({
      status: "sending",
      clickId: "erased-lead",
    })
  })

  test("retention replaces the click everywhere it was copied, in the signal and in Google's record", async () => {
    await chooseStages()
    const leadId = await makeLead()
    await setStatus(leadId, "qualified")
    await processSignal((await signalsOf(leadId))[0]?.id as string, afterHold())

    await adsLeadRetentionRepository.redactBatch({
      cursor: null,
      batchSize: 1000,
      months: 0,
    })

    const [lead] = await rows(
      sql`SELECT "clickId" FROM "FacebookLeadAdsLead" WHERE "id" = ${leadId}::bigint`,
    )
    expect(lead?.clickId).toBeNull()
    expect((await signalsOf(leadId))[0]?.clickId).toBeNull()
    expect((await eventsOf(leadId))[0]?.clickId).toBe("erased-lead")
  })

  test("a lead's signals leave with the lead", async () => {
    await chooseStages()
    const leadId = await makeLead()
    await setStatus(leadId, "qualified")
    await db.execute(
      sql`DELETE FROM "FacebookLeadAdsLead" WHERE "id" = ${leadId}::bigint`,
    )
    expect(await signalsOf(leadId)).toHaveLength(0)
  })
})
